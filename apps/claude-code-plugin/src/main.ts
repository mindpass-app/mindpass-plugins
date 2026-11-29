/**
 * The MindPass plugin for Claude Code: agent-core's one plugin (plugin.ts) with Claude Code's adapter. What is Claude
 * Code's own: its event shape (handleHookEvent, the core's answer in Claude Code's words), blocking a prompt with
 * `suppressOriginalPrompt`, its slash commands left alone (project.ts), and its transcript (transcript.ts).
 */
import { homedir } from 'node:os';
import { handleHookEvent, type HookEvent, runPlugin } from '@mindpass/agent-core';
import { OPTIONS } from './commands.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, SESSION_END_LIMIT_MS } from './limits.ts';
import { isSlashCommand } from './project.ts';
import { readTranscript } from './transcript.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

runPlugin(
  {
    profile: null,
    commands: OPTIONS,
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: SESSION_END_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    // What the project's own Claude Code settings set is not followed: both the project's root and the directory the
    // event comes from are looked at (a command run by a skill: its working directory).
    planted: (event, cwd) => ({ claudeSettings: [process.env.CLAUDE_PROJECT_DIR, event ? str(event.cwd) : cwd] }),
    isSessionEnd: (event) => event.hook_event_name === 'SessionEnd',
    hook: async (event, kit) => {
      const cwd = str(event.cwd);
      if (event.hook_event_name === 'UserPromptSubmit' && typeof event.prompt === 'string') {
        // `/mindpass:<command>` is answered here: the text is shown to the user and the prompt does not go to the
        // model (a blocked prompt costs no tokens, and a connection code is not sent to a model).
        const c = await kit.command(event.prompt);
        if (c) return { decision: 'block', reason: c.text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } };
        // Another slash command or skill: its line is not a question to look context up for. A prompt that only
        // starts with "/" (a path, an unknown word) is looked up like any other.
        if (isSlashCommand(event.prompt, { dirs: [process.env.CLAUDE_PROJECT_DIR || cwd, cwd, homedir()] })) return null;
      }
      return handleHookEvent(event as HookEvent, { client: OPTIONS.client, vocab: OPTIONS, transcript: readTranscript });
    },
  },
  import.meta.url,
);
