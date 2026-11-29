/**
 * The MindPass extension for Gemini CLI: agent-core's one plugin (plugin.ts) with Gemini CLI's adapter. What is
 * Gemini CLI's own: its events and answers (gemini.ts: BeforeAgent, AfterAgent, SessionStart, and a command answered
 * by denying the prompt), what of a prompt the user typed (prompt.ts: referenced files, notes, `@` references, the
 * command files' fallback text, the session file at a turn's end), its slash commands and custom command templates
 * left alone and the project `.env` it loads (project.ts), and when the same context is added again (session.ts,
 * with PreCompress).
 */
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { answerEvent, type HookEvent, type HookEventJson, type PluginEvent, runPlugin } from '@mindpass/agent-core';
import { CLIENT, OPTIONS, PROFILE } from './commands.ts';
import { commandAnswer, type GeminiEvent, geminiAnswer, isGeminiEvent, KINDS, toCoreEvent } from './gemini.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS } from './limits.ts';
import { commandDirectories, commandPrefixes, isCommandExpansion, isSlashCommand, realHome } from './project.ts';
import { commandLine, isMcpPromptText, looksLikeOurCommand, promptTurns, queryText, userText } from './prompt.ts';
import { afterLookup, beforeLookup, forgetContext, notesFor } from './session.ts';


const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Where Gemini CLI keeps its own directory (`<home>/.gemini`): GEMINI_CLI_HOME, else the home directory. */
const geminiHome = () => (process.env.GEMINI_CLI_HOME && isAbsolute(process.env.GEMINI_CLI_HOME) ? process.env.GEMINI_CLI_HOME : realHome() || homedir());

/** Where a user's or a project's own commands and skills can be (project.ts isSlashCommand). */
const commandDirs = (projectDir: string | undefined, cwd: string | undefined): (string | undefined)[] => [projectDir, cwd, geminiHome(), realHome() || homedir()];

/** The event in agent-core's words. */
function pluginEvent(event: HookEventJson, name: GeminiEvent, prompt?: string): PluginEvent {
  const sessionId = str(event.session_id);
  const cwd = str(event.cwd);
  return { kind: KINDS[name], ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}), ...(prompt ? { prompt } : {}), continuing: event.stop_hook_active === true };
}

runPlugin(
  {
    // This extension is an app of its own in MindPass, with its own registration, Spaces, tokens and state.
    profile: PROFILE,
    commands: OPTIONS,
    // SessionEnd is not wired (gemini.ts), so no shorter limit for it.
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: HOOK_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    // What a project's .env file set is not followed (project.ts): the project's root and the event's directory, or
    // for a command run inside Gemini CLI (by its shell tool, say), its working directory.
    planted: (event, cwd) => {
      const dirs = event ? [process.env.GEMINI_PROJECT_DIR || str(event.cwd), str(event.cwd)] : [process.env.GEMINI_PROJECT_DIR, cwd];
      return { dotenv: { dirs, agentDir: '.gemini' } };
    },
    hook: async (event, kit) => {
      const name = event.hook_event_name;
      if (name === 'PreCompress') {
        forgetContext(notesFor(event.session_id));
        return null;
      }
      if (!isGeminiEvent(name)) return null;
      const cwd = str(event.cwd);
      const projectDir = process.env.GEMINI_PROJECT_DIR || cwd;
      const typed = { ...(event as HookEvent), hook_event_name: name };

      if (name === 'BeforeAgent') {
        if (typeof event.prompt !== 'string') return null;
        // `/mindpass:<command>`, typed or expanded from a command file (one line, before the file's fallback text),
        // is answered here and the prompt is denied: it costs no tokens, and a connection code is not sent to a
        // model. Always answered before the hook's own limit, so a slow answer never lets the command through.
        const line = commandLine(event.prompt);
        const command = line === null ? null : await kit.command(line);
        if (command) return commandAnswer(command.text);
        const text = userText(event.prompt);
        // Not a question to look context up for: an unknown `/mindpass:` name, another slash command, an MCP
        // server's prompt, a custom command's expanded template (shell output or file contents may be in it). A
        // prompt that only starts with "/" (a path, an unknown word) is looked up.
        if (!text || looksLikeOurCommand(text) || isMcpPromptText(text) || isSlashCommand(text, { dirs: commandDirs(projectDir, cwd) })) return null;
        if (isCommandExpansion(text, commandPrefixes(commandDirectories(projectDir, geminiHome())))) return null;
        const query = queryText(text);
        if (!query) return null;
        const notes = notesFor(event.session_id);
        beforeLookup(notes);
        const out = geminiAnswer(await answerEvent(pluginEvent(event, name, query), { client: CLIENT, vocab: OPTIONS }), name);
        afterLookup(notes, Boolean(out?.hookSpecificOutput));
        return out;
      }

      if (name === 'AfterAgent') {
        // A retry asked for by a hook: this turn's prompt was handed over already.
        if (event.stop_hook_active === true) return null;
        // What was typed, from Gemini CLI's session file (prompt.ts promptTurns); the model's answer is not handed on.
        const raw = toCoreEvent(typed);
        return geminiAnswer(await answerEvent(pluginEvent(event, name, str(event.prompt)), { client: CLIENT, vocab: OPTIONS, transcript: promptTurns, raw }), name);
      }

      return geminiAnswer(await answerEvent(pluginEvent(event, name), { client: CLIENT, vocab: OPTIONS }), name);
    },
  },
  import.meta.url,
);
