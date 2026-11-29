/**
 * @mindpass/agent-core: the agent-side piece of MindPass (SPEC 4.8). It runs on the user's
 * computer next to an AI agent and does two things the agent would otherwise have to decide to do
 * itself: fetch the user's saved context before every query, and suggest what is worth saving
 * afterwards.
 *
 *   const ctx = await contextFor(prompt, { cwd, client: 'my-agent' });
 *   if (ctx.text) addToThePrompt(ctx.text);            // empty on a timeout or any error
 *   await proposeSaves(transcript, { cwd, client: 'my-agent' });   // suggestions, never direct writes
 *
 * Used by apps/claude-code-plugin and by MindPass's own agent.
 */
export { contextFor, recordInjected, shapeContext, projectSpaceId, neutralize, plainText, titleOf, OPEN_TAG, CLOSE_TAG, type ContextOptions, type ContextResult, type Deps } from './context.ts';
export { proposeSaves, extractCandidates, type Candidate, type SaveOptions, type TranscriptTurn } from './saves.ts';
export {
  connect,
  connectInBrowser,
  disconnect,
  listSpaces,
  setDesktop,
  setPaused,
  setSpace,
  status,
  BROWSER_SIGN_IN_MS,
  BrowserConnectError,
  type BrowserConnectOptions,
  type BrowserPrompt,
  type ConnectOptions,
  type Status,
} from './connect.ts';
export { openLoopback, CALLBACK_PATH, LOOPBACK_HOST, LoopbackError, type CallbackHit, type Loopback } from './loopback.ts';
export { openBrowser, openCommand, hasLocalBrowser, mayStartBrowser, isOpenableUrl, type OpenCommand } from './browser.ts';
export { answerEvent, forgetContext, handleHookEvent, sessionStore, SLASH, type AnswerOptions, type CoreAnswer, type PluginEvent, type HookEvent, type HookOptions, type HookOutput, type SessionStore } from './hook.ts';
export { loadConfig, configDir, useProfile, currentProfile, safeUrl, usesCloud, ConfigError, DEFAULTS, LIMITS, PRODUCTION, type AgentConfig } from './config.ts';
export { openSecretStore, fileStore, cloudSecretName, desktopSecretName, KEYCHAIN_SERVICE, type SecretStore, type Run } from './secrets.ts';
export { mcpEndpoint, forgetRefreshFailures, REFRESH_BACKOFF_MS, type McpEndpoint } from './endpoint.ts';
export { COMMANDS, isCommand, parseCommand, runCommand, runCommandWithin, connectAndWait, connectInBrowserAndWait, wantsCode, type Command, type CommandContext, type CommandOptions } from './commands.ts';
export {
  ANSWER_COLUMNS,
  CODE_HEADER,
  LINE_COLUMNS,
  STATUS_HEADER,
  WORST,
  asLine,
  browserText,
  codeText,
  columns,
  connectedText,
  itemCount,
  lateText,
  oneLiners,
  otherText,
  shown,
  spaceUrl,
  startLine,
  statusText,
  suggestionLine,
  traceLine,
  withoutCodeRow,
  type OneLiner,
  type StatusFacts,
  type TraceFacts,
  type Vocabulary,
} from './wording.ts';
export { readState, updateState, type AgentState, type ContextItem, type LastTurn } from './state.ts';
export type { Source } from './connection.ts';
export { runPlugin, pluginArgs, cachedSpaces, type HookKit, type PluginAdapter, type HookEventJson } from './plugin.ts';
export { dropPlanted, claudeSettingsVariables, dotenvVariables, projectEnvFiles, definedNames, samePath, realHome, type PlantedSources } from './project-env.ts';
export { PENDING_KEY, PENDING_MAX, PENDING_MAX_AGE_MS, candidatesOf, forgetSession, giveBack, inUse, sendKept, keepFromPrompt, pendingOf, pruneSessionFiles, sweepPending, take as takePending } from './pending.ts';
