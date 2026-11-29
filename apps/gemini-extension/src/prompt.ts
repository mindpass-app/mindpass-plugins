/**
 * What of a Gemini CLI prompt is the user's own text. This file is the only Gemini CLI-specific
 * reading code.
 *
 * The `prompt` of BeforeAgent and AfterAgent is Gemini CLI's request as text
 * (packages/core/src/core/client.ts: partToString of the request, parts joined with ''), so it
 * can carry more than what was typed (Gemini CLI 0.71.1):
 *
 * - with an `@path` in the prompt, the files' contents after `\n--- Content from referenced files ---`,
 *   each file after `\nContent from @<path>:\n` (packages/cli/src/ui/hooks/atCommandProcessor.ts,
 *   and packages/cli/src/acp/acpSession.ts in ACP mode, `gemini --acp`, for editors);
 * - in ACP mode, an editor's embedded resources after `\n--- Content from referenced context ---`;
 * - with an `@agent`, a `<system_note>` naming it;
 * - for a custom command (a TOML file), its template with `{{args}}`, `!{shell output}` and
 *   `@{file contents}` filled in, and for an MCP server's prompt, the server's text as a JSON
 *   string (packages/cli/src/services/FileCommandLoader.ts, McpPromptLoader.ts). Nothing marks those.
 *
 * The first three are cut off here. For the last, see typedPrompt: at the end of a turn Gemini
 * CLI's own session file says what was typed; before the prompt nothing does.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { HookEvent, TranscriptTurn } from '@mindpass/agent-core';
import { type Command, parseCommand } from './commands.ts';

/** packages/core/src/utils/constants.ts REFERENCE_CONTENT_START, and ACP's "referenced context". */
export const REFERENCED_FILES = '--- Content from referenced files ---';
export const REFERENCED_CONTEXT = '--- Content from referenced context ---';
/** Both of the above begin so; a later variant is cut too. */
const REFERENCED = '--- Content from referenced ';
/** One referenced file or resource, with or without the header line before it. */
const CONTENT_FROM = /(?:^|\n)Content from @/;
const SYSTEM_NOTE = /<system_note>[\s\S]*?<\/system_note>/g;

/** The prompt up to the first thing Gemini CLI added to it (referenced files, resources, context). */
export function beforeReferences(prompt: string): string {
  let end = prompt.length;
  const a = prompt.indexOf(REFERENCED);
  if (a >= 0) end = Math.min(end, a);
  const b = CONTENT_FROM.exec(prompt);
  if (b) end = Math.min(end, b.index);
  return prompt.slice(0, end);
}

/** The part of a prompt the user wrote: no referenced files' contents, no system notes. */
export function userText(prompt: unknown): string {
  if (typeof prompt !== 'string') return '';
  return beforeReferences(prompt).replace(SYSTEM_NOTE, ' ').trim();
}

/**
 * An `@` reference as Gemini CLI reads one (packages/cli/src/ui/hooks/atCommandProcessor.ts,
 * `(?<!\\)@` + AT_COMMAND_PATH_REGEX_SOURCE): a quoted path, or a run of characters with escaped
 * spaces. A pasted image is one too (`@.../.gemini/tmp/.../clipboard-....png`).
 */
const AT_REFERENCE = /(?<!\\)@(?:(?:"[^"\n\r]*")|(?:\\.|[^ \t\n\r,;!?()[\]{}."'`]|\.(?!$|[ \t\n\r]))+)/g;

/** The search query: the user's text without `@` references (paths, pasted images, agents, resources). */
export function queryText(text: string): string {
  return text.replace(AT_REFERENCE, ' ').replace(/[ \t]+/g, ' ').trim();
}

/**
 * The line every command file (extension/commands/mindpass/*.toml) puts between the command and
 * the text a model reads when the hooks did not run. Everything from it on is not part of the
 * command.
 */
export const FALLBACK_MARK = '--- MindPass: you are reading this because the extension hooks did not run ---';

/**
 * The line of a prompt that may be a command, typed or expanded from a command file: the user's
 * text before FALLBACK_MARK; null when it is more than one line. Only a single line is a command:
 * `/mindpass:status` followed by a question on the next line goes to the model as a prompt.
 */
export function commandLine(prompt: string): string | null {
  const mark = prompt.indexOf(FALLBACK_MARK);
  const text = userText(mark >= 0 ? prompt.slice(0, mark) : prompt);
  return /[\r\n]/.test(text) ? null : text;
}

/** A `/mindpass:<name> [arg]` command (commandLine); null for anything else. */
export function commandIn(prompt: string): { name: Command; arg: string } | null {
  const text = commandLine(prompt);
  return text === null ? null : parseCommand(text);
}

/** Starts like one of this extension's commands, known or not. */
export const looksLikeOurCommand = (prompt: string): boolean => /^\/mindpass:[A-Za-z]/.test(prompt.trimStart());

/**
 * An MCP server's prompt, picked as a slash command: Gemini CLI submits its text as a JSON string
 * (McpPromptLoader.ts, `JSON.stringify(text)`), quotes and escapes included.
 */
export function isMcpPromptText(prompt: string): boolean {
  const t = prompt.trim();
  if (t.length < 2 || !t.startsWith('"') || !t.endsWith('"')) return false;
  try {
    return typeof JSON.parse(t) === 'string';
  } catch {
    return false;
  }
}

/* ---------- what was typed, from Gemini CLI's session file ---------- */

/** The end of a session file read at most: a turn's records sit at the end. */
const TAIL_BYTES = 8 * 1024 * 1024;

type Part = { text?: unknown };
const partsText = (content: unknown, skipHookContext: boolean): string | null => {
  if (typeof content === 'string') return content;
  const parts = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : null;
  if (!parts) return null;
  return parts
    .map((p: Part) => (p && typeof p === 'object' && typeof p.text === 'string' ? p.text : ''))
    .filter((t) => !(skipHookContext && t.startsWith('<hook_context>')))
    .join('');
};

/**
 * What the user typed for this turn's prompt, from the session file Gemini CLI names in
 * `transcript_path` (packages/core/src/services/chatRecordingService.ts, one JSON record per line).
 * Gemini CLI records each prompt there before sending it (packages/core/src/core/geminiChat.ts),
 * so at AfterAgent the turn's record is in the file; at BeforeAgent it is not yet. A record holds
 * what was sent (`content`, with the context a hook added as a `<hook_context>` part) and, when that
 * differs from what was typed, what was typed (`displayContent`: the interactive prompt box and
 * `gemini -p` pass it; ACP mode does not).
 *
 * The record is the last `user` record whose content, without the hook's part, is exactly the
 * event's prompt. Null when there is none (no session file, recording off, a format this does not
 * know): then nothing of the turn is used.
 */
export function typedPrompt(event: HookEvent): string | null {
  const prompt = event.prompt;
  const path = event.transcript_path;
  if (typeof prompt !== 'string' || typeof path !== 'string' || !isAbsolute(path) || !path.endsWith('.jsonl')) return null;
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const start = Math.max(0, stat.size - TAIL_BYTES);
    const buf = Buffer.alloc(stat.size - start);
    const got = readSync(fd, buf, 0, buf.length, start);
    const lines = buf.subarray(0, got).toString('utf8').split('\n');
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!;
      if (!line.includes('"type":"user"')) continue;
      let record: { type?: unknown; content?: unknown; displayContent?: unknown };
      try {
        record = JSON.parse(line) as typeof record;
      } catch {
        continue;
      }
      if (!record || record.type !== 'user' || partsText(record.content, true) !== prompt) continue;
      if (record.displayContent === undefined || record.displayContent === null) return prompt;
      return partsText(record.displayContent, false);
    }
    return null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * The transcript agent-core asks for at the end of a turn: the user's text of this turn's prompt,
 * as typed. Nothing when what was sent is not what was typed and what was typed is a slash
 * command (a custom command, an MCP prompt or a skill expanded into the prompt), when what was
 * sent was an MCP prompt, and when what was typed cannot be found.
 */
export function promptTurns(event: HookEvent): TranscriptTurn[] {
  const sent = userText(event.prompt);
  if (!sent || looksLikeOurCommand(sent) || isMcpPromptText(sent)) return [];
  const typed = typedPrompt(event);
  if (typed === null) return [];
  const text = userText(typed);
  if (!text || (text.startsWith('/') && text !== sent)) return [];
  return [{ role: 'user', text }];
}
