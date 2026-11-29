/**
 * The one plugin. Every agent plugin (Claude Code, Codex CLI, Gemini CLI, Cursor, ...) is this program plus an
 * adapter: the adapter says how its agent's events read and how its answers are written, and the agent's real quirks
 * (which of its own commands to leave alone, what it appends to a prompt). Everything else is here:
 *
 *   node mindpass.mjs hook               one hook event as JSON on standard input
 *   node mindpass.mjs run <command> ...  a command, answered at once (status, pause, resume, space, disconnect, connect)
 *   node mindpass.mjs <command> ...      the same
 *   node mindpass.mjs connect            connect from a terminal through the browser and wait for the approval
 *   node mindpass.mjs connect --code     the same with a code (also where no browser would open, which is automatic)
 *   node mindpass.mjs desktop <url>      use the desktop app; the token is read from standard input, not shown
 *
 * also when started as `node -e "import(<file URL>)" hook` (a hook line with no path in it, for shells that would
 * expand one).
 *
 * A hook must never break the user's prompt: whatever happens, the process ends with exit code 0, prints at most the
 * adapter's answer, and writes nothing to standard error (one agent reads standard error as the answer). Order: the
 * Node check, the last-resort handlers, the profile, standard input, the planted variables, then the adapter.
 */
import { readFileSync, realpathSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Command, type CommandOptions, connectAndWait, connectInBrowserAndWait, isCommand, parseCommand, runCommand, runCommandWithin, wantsCode } from './commands.ts';
import { loadConfig, useProfile } from './config.ts';
import { setDesktop } from './connect.ts';
import { dropPlanted, type PlantedSources } from './project-env.ts';
import { readState } from './state.ts';
import { asLine, otherText } from './wording.ts';

export type HookEventJson = Record<string, unknown>;

export interface PluginAdapter {
  /** This agent's own profile (agent-core config useProfile), or null for the Claude Code plugin's original place. */
  profile: string | null;
  commands: CommandOptions;
  /** Commands may also be typed as words (`mindpass status`): agents that do not let an unknown slash command through. */
  words?: boolean;
  /** Other spellings of the slash form this agent may hand over, as a prefix after the slash (Cursor: `mindpass-`, for `/mindpass-status`). */
  aliases?: string[];
  limits: {
    /** The hook gives up past this (under the agent's hook timeout), printing `fallback`. */
    hookMs: number;
    /** The same for the session end, which agents give less time (default hookMs). */
    sessionEndMs?: number;
    /** A command typed in a prompt is answered within this, so it is blocked and never reaches the model. */
    commandMs: number;
  };
  /** The planted-variable sources for an event (or, with null, for a terminal command run in `cwd`). */
  planted?: (event: HookEventJson | null, cwd: string) => PlantedSources;
  isSessionEnd?: (event: HookEventJson) => boolean;
  /** What to print when the hook gives up or something nobody caught went wrong (default: nothing). */
  fallback?: (event: HookEventJson | null) => unknown;
  /** Answers one hook event: an object is printed as JSON, a string as a line, null or undefined prints nothing. */
  hook: (event: HookEventJson, kit: HookKit) => Promise<unknown>;
  /** The terminal usage line. */
  usage?: string;
}

export interface HookKit {
  /** This bundle's path (for the connect process that waits for the approval). */
  script: string;
  /** What followed `hook` on the hook line (Antigravity names the event there). */
  args: string[];
  /**
   * The prompt as one of this plugin's commands, answered (within limits.commandMs): the text to show, or null when it
   * is not a command. Word commands know the connection's cached Spaces.
   */
  command(prompt: string): Promise<{ name: Command; text: string } | null>;
}

function print(output: unknown): void {
  if (output === undefined || output === null) return;
  try {
    writeSync(1, typeof output === 'string' ? `${output}\n` : JSON.stringify(output));
  } catch {
    /* nobody is reading */
  }
}

/** The arguments after the script, also when started with `node -e "import(...)" <args>` (argv[1] is then the first argument). */
export function pluginArgs(script: string, argv = process.argv): string[] {
  const first = argv[1];
  // Node gives import.meta.url the real path and argv[1] the path as typed (a linked plugin folder, /tmp on macOS).
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  return first && (resolve(first) === resolve(script) || real(first) === real(script)) ? argv.slice(2) : argv.slice(1);
}

/**
 * A prompt with this agent's other spellings of the slash form read as `/mindpass:<name>`: with the alias `mindpass-`,
 * `/mindpass-status` and `/mindpass:mindpass-status` both become `/mindpass:status`.
 */
export function withAliases(prompt: string, aliases: string[] = []): string {
  let text = prompt.trim();
  for (const a of aliases) {
    const escaped = a.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const m = new RegExp(`^/(?:mindpass:)?${escaped}([a-z]+)(?=\\s|$)`, 'i').exec(text);
    if (m) text = `/mindpass:${m[1]}${text.slice(m[0].length)}`;
  }
  return text;
}

/** The connections' cached Spaces (state.json `spaces`: one list per connection; read without asking MindPass). */
export function cachedSpaces(): { id: string; name: string }[] {
  try {
    const lists = (readState(loadConfig().dir) as { spaces?: Record<string, { spaces?: unknown }> }).spaces ?? {};
    const out: { id: string; name: string }[] = [];
    for (const list of Object.values(lists)) {
      if (!Array.isArray(list?.spaces)) continue;
      for (const s of list.spaces) if (s && typeof s.id === 'string' && typeof s.name === 'string') out.push({ id: s.id, name: s.name });
    }
    return out;
  } catch {
    return [];
  }
}

/** One line from standard input; typed characters are not echoed when it is a terminal. */
function readSecretLine(question: string): Promise<string> {
  return new Promise((done) => {
    const input = process.stdin;
    let value = '';
    if (input.isTTY) {
      process.stdout.write(question);
      input.setRawMode(true);
    }
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\n' || ch === '\r' || ch === '\u0004' || ch === '\u0003') {
          if (input.isTTY) {
            input.setRawMode(false);
            process.stdout.write('\n');
          }
          input.pause();
          return done(value.trim());
        }
        value += ch;
      }
    });
    input.on('end', () => done(value.trim()));
  });
}

/** Runs the plugin: `scriptUrl` is the adapter's `import.meta.url` (the bundle's own file once built). */
export function runPlugin(adapter: PluginAdapter, scriptUrl: string): void {
  const script = fileURLToPath(scriptUrl);
  const [mode, ...rest] = pluginArgs(script);
  const isHook = mode === 'hook';
  let event: HookEventJson | null = null;
  let finished = false;
  const finish = (output?: unknown): never => {
    if (!finished) {
      finished = true;
      print(output);
    }
    process.exit(0);
  };
  const giveUp = () => finish(isHook ? adapter.fallback?.(event) : undefined);

  // AbortSignal.any (Node.js 20.3) carries every time limit: without it a lookup would fail part-way.
  if (typeof AbortSignal.any !== 'function') {
    finish(isHook ? undefined : 'MindPass: needs Node.js 20.3 or later.');
    return;
  }
  // A hook writes nothing to standard error: an agent may read it as the answer (Gemini CLI does when standard output is
  // empty), and a Node warning must not become one.
  if (isHook) process.stderr.write = (() => true) as typeof process.stderr.write;
  // Nothing uncaught may end a hook with a stack trace on standard error.
  process.on('uncaughtException', giveUp);
  process.on('unhandledRejection', giveUp);

  const main = async (): Promise<void> => {
    try {
      if (adapter.profile) useProfile(adapter.profile);
      if (isHook) {
        const limit = setTimeout(giveUp, adapter.limits.hookMs);
        limit.unref();
        try {
          const parsed = JSON.parse(readFileSync(0, 'utf8')) as unknown;
          event = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as HookEventJson) : null;
        } catch {
          event = null;
        }
        if (!event) return finish();
        if (adapter.isSessionEnd?.(event)) {
          clearTimeout(limit);
          setTimeout(giveUp, adapter.limits.sessionEndMs ?? adapter.limits.hookMs).unref();
        }
        if (adapter.planted) dropPlanted(process.env, adapter.planted(event, process.cwd()));
        const ev = event;
        const kit: HookKit = {
          script,
          args: rest,
          command: async (prompt) => {
            const text = withAliases(prompt, adapter.aliases);
            const c = parseCommand(text, adapter.words ? { words: true, spaces: cachedSpaces() } : {});
            if (!c) return null;
            const cwd = typeof ev.cwd === 'string' && ev.cwd ? ev.cwd : undefined;
            return { name: c.name, text: await runCommandWithin(adapter.commands, c.name, c.arg, script, adapter.limits.commandMs, cwd ? { cwd } : {}) };
          },
        };
        return finish(await adapter.hook(ev, kit));
      }

      // A terminal command (or one a skill runs) has the project's settings in its environment too.
      if (adapter.planted) dropPlanted(process.env, adapter.planted(null, process.cwd()));
      // The processes a hook's connect starts (commands.ts connectDetached): they wait for the user, which a hook cannot.
      if (mode === 'connect-wait') {
        await connectAndWait(adapter.commands, () => undefined);
        return finish();
      }
      if (mode === 'connect-wait-browser') {
        await connectInBrowserAndWait(adapter.commands, () => undefined);
        return finish();
      }
      if (mode === 'connect') {
        const show = (text: string) => console.log(`${text}\n\nWaiting for the approval...`);
        return finish(await (wantsCode(rest.join(' ')) ? connectAndWait(adapter.commands, show) : connectInBrowserAndWait(adapter.commands, show)));
      }
      if (mode === 'desktop' && rest[0]) {
        const token = process.env.MINDPASS_DESKTOP_TOKEN || (await readSecretLine('Paste the token from MindPass, Settings, Developer Mode, and press Enter (it is not shown): '));
        try {
          const kept = await setDesktop(rest[0], token);
          return finish(
            [
              'MindPass: using the desktop app on this computer, not your account in the cloud.',
              kept.rewritten ? `Its address is ${kept.url}: the app listens on 127.0.0.1 only, and "localhost" may mean another address (::1) where another program could listen.` : null,
              'Set MINDPASS_CLOUD_FALLBACK=1 to use your account when the app is closed.',
              'The app keeps this token when it restarts; run this again only if you replace the token in its Settings.',
            ]
              .filter(Boolean)
              .join('\n'),
          );
        } catch (e) {
          return finish(e instanceof Error ? asLine(e.message) : otherText(adapter.commands));
        }
      }
      const name = mode === 'run' ? rest.shift() : mode;
      if (name && isCommand(name)) return finish(await runCommand(adapter.commands, name, rest.join(' '), script));
      return finish(adapter.usage ?? 'Usage: mindpass.mjs connect [--code] | status | pause | resume | disconnect | space [name] | desktop <http://127.0.0.1:port/mcp>');
    } catch {
      return giveUp();
    }
  };
  void main();
}
