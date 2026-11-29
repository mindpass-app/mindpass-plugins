/**
 * The answers, in Antigravity's words (https://antigravity.google/docs/hooks).
 *
 * A line for the user only goes in a system message's `renderInfo.markdown`, which Antigravity CLI 1.5.20's hook
 * schema has (exa.hooks_pb.HookSystemMessageRenderInfo: `markdown`, `titlePrefix`, `hidden`): tried headless, the step
 * is kept in the conversation and its markdown is not sent to the model; with an empty `systemMessage` the model gets
 * nothing at all. Not `metadata` (the documented `{"source": "policy"}` included, and the built-in reference's
 * `metadata.user_markdown`): with any entry in `metadata`, CLI 1.5.20 dropped the hook's whole answer.
 */

/** Markdown is rendered: a title from saved text must not become a link, an image or formatting. */
export const markdownText = (s: string): string => s.replace(/[\\`*_{}[\]()<>#+!|~^]/g, (c) => `\\${c}`);

/** A step the user sees and the model does not. */
export const forUser = (line: string) => ({ systemMessage: { systemMessage: '', renderInfo: { markdown: markdownText(line) } } });

/** The saved context for the model, shown to the user as the trace line. */
export const withContext = (context: string, line?: string) => ({ systemMessage: { systemMessage: context, ...(line ? { renderInfo: { markdown: markdownText(line) } } : {}) } });

/**
 * Shown to the user and not sent to the model (`errorMessage`), and the turn ends before the model is called
 * (`terminationBehavior: "terminate"`). In a headless run (`agy -p`) the answer goes to standard error after
 * `error: `, and the run exits with code 3.
 */
export const terminate = (text: string) => ({ injectSteps: [{ errorMessage: { userMessage: text } }], terminationBehavior: 'terminate' });
