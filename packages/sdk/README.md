# @mindpass/sdk

Add "Connect with MindPass" to your app. The SDK runs the OAuth flow (authorization code with PKCE in a browser, or a device code where there is no browser) and wraps the MindPass MCP calls: read a user's context, search it, and suggest memories they approve.

- No API keys. The user chooses which Spaces your app may read, and can disconnect it at any time.
- Anything your app writes arrives as a suggestion. It reaches a model only after the user approves it in MindPass.
- No dependencies. ESM, with TypeScript types. Runs in browsers and in Node.js 20 or later.

Full documentation: https://mindpass.app/developers

## Install

```sh
npm install @mindpass/sdk
```

## Quick start (browser)

```ts
import { MindPass } from '@mindpass/sdk';

const mp = new MindPass({
  clientId: 'https://your-app.example/oauth/client.json', // your client metadata document
  redirectUri: 'https://your-app.example/mindpass/callback',
});

// On your callback page:
await mp.handleRedirect();

// Anywhere after that:
if (!mp.connected) await mp.connect(); // opens the MindPass consent screen

const { spaces } = await mp.listSpaces();
const spaceId = spaces[0].id;

const { context, version } = await mp.getContext({ spaceId, query: 'launch plan' });
// Later, with the same arguments: nothing is sent again if nothing changed.
const next = await mp.getContext({ spaceId, query: 'launch plan', ifVersion: version });
if (!next.unchanged) console.log(next.context);

await mp.saveMemory({ spaceId, content: 'Launch moved to January 15' });
```

## Without a browser (scripts, remote machines, agents)

```ts
import { MindPass } from '@mindpass/sdk';

const mp = new MindPass({ clientId, storage }); // storage: where your agent keeps its tokens
const account = await mp.connectWithCode({
  onCode: ({ userCode, verificationUri }) => console.log(`Open ${verificationUri} and enter ${userCode}`),
});
console.log(`Connected to MindPass account ${account?.accountId}`);
```

The user must have turned on sign-in with a code in MindPass. Trust the connection only if they saw "Connected" on that page and the account ID shown there is the one printed.

## Calls

| Method | MCP tool | Sent again on 429, 5xx or a network failure |
| --- | --- | --- |
| `listSpaces()` | `mindpass_list_spaces` | yes |
| `getContext({ spaceId, query?, maxTokens?, sections?, ifVersion? })` | `mindpass_get_context` | yes |
| `search({ spaceId, query, in?, limit?, maxTokens? })` | `mindpass_search` | yes |
| `readArtifact({ artifactId, page? })` | `mindpass_read_artifact` | yes |
| `listSkills({ spaceId? })`, `getSkill({ shortcut \| skillId })` | `mindpass_list_skills`, `mindpass_get_skill` | yes |
| `getHandoff({ handoffId } \| { spaceId })` | `mindpass_get_handoff` | yes |
| `reviewCandidates({ spaceId, kinds?, maxTokens? })` | `mindpass_review_candidates` | yes |
| `saveMemory({ spaceId, content, replacesMemoryId? })` | `mindpass_save_memory` | no |
| `propose([{ spaceId, content, replacesMemoryId?, reason?, category?, confidence? }])` | `mindpass_propose` | no |
| `createHandoff({ spaceId, bullets })` | `mindpass_create_handoff` | no |

Writes are never sent again by the SDK: the server has no idempotency key for them, so a second send after an unclear failure could store the same thing twice. Their errors carry `status` and `retryAfterMs` so your code can decide.

### Keeping a Space tidy

```ts
const review = await mp.reviewCandidates({ spaceId });
// review.text lists each candidate (exact or near duplicate, possible conflict, past its review
// date) with the memories involved; review.candidates has the kinds and memory ids.
// Judge them with your own model, then suggest the fix. The user approves it in MindPass.
await mp.propose([{ spaceId, content: 'Launch is on January 15', replacesMemoryId: review.candidates[0].memory_ids[0], reason: 'Two memories said different dates', category: 'decision', confidence: 'medium' }]);
```

`reviewCandidates()` and `propose()` need a MindPass that offers these tools; one that does not answers "Unknown tool".

## Errors

Every failure is a `MindPassError` with a `code` (`not_connected`, `rate_limited`, `server_error`, `network_error`, `tool_error`, `access_denied`, `expired_token`, ...) and, where the server sent them, `status` and `retryAfterMs`.

## License

Apache-2.0 (`LICENSE`). It covers this package's code. It does not cover the MindPass name or logo, or the MindPass service the SDK connects to.
