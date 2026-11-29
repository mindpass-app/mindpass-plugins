/**
 * Which prompts are Codex CLI's own command lines rather than questions.
 *
 * The prompt box handles most slash commands itself and refuses unknown ones, so few reach the
 * prompt hook. Some do: a command typed with words after it that takes none is sent as text
 * (`/status what now`), `/plan <text>` and `/goal <text>` can be sent with their prefix, and
 * `codex exec` passes any text through unchecked (codex-rs/tui/src/chatwidget/slash_dispatch.rs).
 * Those lines are not looked up and nothing in them is kept for a suggestion.
 */

/**
 * Codex CLI's built-in commands (codex-rs/tui/src/slash_command.rs at rust-v0.172.0, with their
 * aliases). The list need not be complete: a name missing from it only means that the line is
 * looked up like any prompt.
 */
const BUILT_IN = new Set(
  (
    'model presets daybreak ide permissions keymap vim setup-default-sandbox experimental approve auto-review memories skills import hooks review ' +
    'rename new archive delete resume fork worktree app init compact config recap plan voice goal agents side btw copy export raw tui diff mention ' +
    'status daemon rc remote warnings cd pwd cwd usage debug-config title statusline theme pets pet mcp apps plugins logout quit exit feedback ' +
    'rollout ps stop clean clear test-approval subagents multi-agents debug-m-drop debug-m-update prompts'
  ).split(' '),
);

const FIRST_WORD = /^\/(\S+)/;

/**
 * True when `prompt` starts with a Codex command: a built-in one, or a namespaced one
 * (`/prompts:name`, `/plugin:command`). A line whose first word is a path (`/usr/local/bin is
 * missing`, which Codex itself lets through because the name holds a "/") or an unknown word is
 * an ordinary prompt.
 */
export function isCodexCommand(prompt: string): boolean {
  const m = FIRST_WORD.exec(prompt.trimStart());
  if (!m) return false;
  const name = m[1]!;
  if (name.includes('/')) return false;
  if (/^[\w.-]+:[\w.:-]+$/.test(name)) return true;
  return BUILT_IN.has(name.toLowerCase());
}

/**
 * The prompts Codex writes itself for `/review` (codex-rs/prompts/src/review_request.rs at
 * rust-v0.172.0). A review runs as a thread of its own (core/src/tasks/review.rs,
 * SubAgentSource::Review) whose prompt reaches the prompt hook without `agent_id`, and that thread
 * gets no turn-end or session-end hook; no field of the event says it is a review. These texts are
 * Codex's, not typed, so they are not looked up and nothing in them is kept. A custom review
 * (`/review` with your own instructions) sends your text as it is: it cannot be told apart and is
 * treated as a prompt.
 */
const REVIEW_PROMPTS = [
  /^Review the current code changes \(staged, unstaged, and untracked files\) and provide prioritized findings\.$/,
  /^Review the code changes against the base branch '[^\n]*'\. (?:The merge base commit for this comparison is \S+\. Run `git diff \S+` to inspect the changes relative to [^\n]*\.|Start by finding the merge diff between the current branch and [^\n]*) Provide prioritized, actionable findings\.$/,
  /^Review the code changes introduced by commit \S+(?: \("[^\n]*"\))?\. Provide prioritized, actionable findings\.$/,
];

export const isReviewPrompt = (prompt: string): boolean => REVIEW_PROMPTS.some((re) => re.test(prompt.trim()));
