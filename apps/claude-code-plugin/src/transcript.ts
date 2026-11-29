/**
 * Reads what was said since the last call from Claude Code's session transcript (the JSONL file
 * named by `transcript_path` in every hook input). This file is the only Claude Code-specific
 * reading code: another agent brings its own reader.
 *
 * The layout of a transcript line is not a documented, stable format, so every line is read
 * defensively: a line that is not what is expected is skipped, and if the format changes
 * altogether nothing is found and nothing is suggested. Nothing read here is written anywhere;
 * only the byte position reached is kept (per session).
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { HookEvent, SessionStore, TranscriptTurn } from '@mindpass/agent-core';

/**
 * One call never reads more than this, and a first call for a session reads at most this much of
 * the end of the file. It is large because a transcript is mostly not conversation: one turn can
 * add hundreds of kilobytes of request records around a one-line prompt.
 */
const MAX_READ_BYTES = 4 * 1024 * 1024;

interface Line {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  message?: { role?: unknown; content?: unknown };
}

export function turnOf(line: Line): TranscriptTurn | null {
  if (!line || typeof line !== 'object' || line.isMeta === true || line.isSidechain === true) return null;
  const content = line.message?.content;
  if (line.type === 'user' && line.message?.role === 'user') {
    // What the person typed is a plain string. Tool results and harness messages are blocks, or
    // strings that begin with a tag; neither is the user's own statement.
    if (typeof content !== 'string' || content.trimStart().startsWith('<')) return null;
    return { role: 'user', text: content };
  }
  if (line.type === 'assistant' && line.message?.role === 'assistant' && Array.isArray(content)) {
    const text = content
      .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    return text ? { role: 'assistant', text } : null;
  }
  return null;
}

export function readTranscript(event: HookEvent, session: SessionStore): TranscriptTurn[] {
  const path = event.transcript_path;
  if (typeof path !== 'string' || !isAbsolute(path) || !path.endsWith('.jsonl')) return [];
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return [];
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return [];
    const saved = session.get().transcriptOffset;
    const fresh = typeof saved !== 'number' || saved < 0 || saved > stat.size;
    let start = fresh ? 0 : (saved as number);
    if (stat.size - start > MAX_READ_BYTES) start = stat.size - MAX_READ_BYTES;
    const buf = Buffer.alloc(stat.size - start);
    const got = readSync(fd, buf, 0, buf.length, start);
    // Only whole lines: the last one may still be being written. Counted in bytes, so the saved
    // position is exact whatever the text holds.
    const end = buf.subarray(0, got).lastIndexOf(0x0a);
    if (end < 0) return [];
    const lines = buf.subarray(0, end).toString('utf8').split('\n');
    // Started in the middle of the file: the first piece is the tail of a line.
    if (start > 0 && (fresh || start !== saved)) lines.shift();
    const turns: TranscriptTurn[] = [];
    for (const l of lines) {
      // Most lines are large records of other kinds; only the two kinds wanted are parsed.
      if (!l || !(l.includes('"type":"user"') || l.includes('"type":"assistant"'))) continue;
      try {
        const t = turnOf(JSON.parse(l) as Line);
        if (t) turns.push(t);
      } catch {
        /* not a JSON line */
      }
    }
    session.update((s) => {
      s.transcriptOffset = start + end + 1;
    });
    return turns;
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}
