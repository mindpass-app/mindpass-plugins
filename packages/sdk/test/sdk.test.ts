import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MindPass, MindPassError, pkcePair } from '../src/index.ts';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe('@mindpass/sdk', () => {
  it('PKCE challenge is base64url(SHA-256(verifier))', async () => {
    const { verifier, challenge } = await pkcePair();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('builds an authorize URL with S256, state and the MCP resource', async () => {
    const mp = new MindPass({ clientId: 'c1', redirectUri: 'https://app.example/cb', storage: mem() });
    const u = new URL(await mp.authorizeUrl());
    expect(u.origin + u.pathname).toBe('https://api.mindpass.app/authorize');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('resource')).toBe('https://mcp.mindpass.app/');
    expect(u.searchParams.get('scope')).toContain('read:context');
  });

  it('rejects a callback with the wrong state', async () => {
    const storage = mem();
    const mp = new MindPass({ clientId: 'c1', redirectUri: 'https://app.example/cb', storage });
    await mp.authorizeUrl();
    await expect(mp.handleRedirect('https://app.example/cb?code=x&state=forged')).rejects.toBeInstanceOf(MindPassError);
  });

  it('exchanges the code, then calls tools with the bearer token and sdk marker', async () => {
    const storage = mem();
    const calls: { url: string; init: RequestInit }[] = [];
    const counts = { rules: 0, skills: 0, files: 0, memories: 1 };
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600 });
      // What the gateway sends for a text tool: the text once, then its details as JSON; no structuredContent.
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: JSON.stringify({ version: 'v1', token_estimate: 1, included: counts, dropped: counts }) }], isError: false },
      });
    }) as unknown as typeof fetch;
    const mp = new MindPass({ clientId: 'c1', redirectUri: 'https://app.example/cb', storage, fetch: fakeFetch });
    const state = new URL(await mp.authorizeUrl()).searchParams.get('state')!;
    expect(await mp.handleRedirect(`https://app.example/cb?code=abc&state=${state}`)).toBe(true);
    expect(String(calls[0]!.init.body)).toContain('code_verifier=');
    const r = await mp.getContext({ spaceId: '01JSPACE000000000000000000', query: 'q' });
    expect(r).toEqual({ context: 'ctx', unchanged: false, version: 'v1', token_estimate: 1, included: counts, dropped: counts });
    const h = new Headers(calls[1]!.init.headers);
    expect(h.get('Authorization')).toBe('Bearer AT');
    expect(h.get('X-MindPass-Client')).toBe('sdk');
  });

  /** A connected client whose tools/call answers come from `answer`, with the arguments it was sent. */
  async function connected(answer: (name: string, args: Record<string, unknown>) => unknown) {
    const sent: { name: string; arguments: Record<string, unknown> }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600 });
      const params = (JSON.parse(String(init.body)) as { params: { name: string; arguments: Record<string, unknown> } }).params;
      sent.push(params);
      return Response.json({ jsonrpc: '2.0', id: 1, result: answer(params.name, params.arguments) });
    }) as unknown as typeof fetch;
    const mp = new MindPass({ clientId: 'c1', redirectUri: 'https://app.example/cb', storage: mem(), fetch: fakeFetch });
    const state = new URL(await mp.authorizeUrl()).searchParams.get('state')!;
    await mp.handleRedirect(`https://app.example/cb?code=abc&state=${state}`);
    return { mp, sent };
  }
  const textResult = (text: string, details: unknown) => ({ content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(details) }], isError: false });
  const dataResult = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });

  it('sends sections, maxTokens and ifVersion, and reports an unchanged context', async () => {
    const { mp, sent } = await connected(() => textResult('Context unchanged.', { unchanged: true, version: 'v1' }));
    const r = await mp.getContext({ spaceId: 'S', query: 'q', maxTokens: 500, sections: ['rules', 'memories'], ifVersion: 'v1' });
    expect(sent[0]).toEqual({ name: 'mindpass_get_context', arguments: { space_id: 'S', query: 'q', max_tokens: 500, sections: ['rules', 'memories'], if_version: 'v1' } });
    expect(r).toEqual({ context: '', unchanged: true, version: 'v1' });
  });

  it('asks for a collection with bundle_id instead of space_id', async () => {
    const { mp, sent } = await connected(() => textResult('<mindpass_context>…</mindpass_context>', { version: 'v3' }));
    await mp.getContext({ bundleId: 'B', query: 'q' });
    expect(sent[0]).toEqual({ name: 'mindpass_get_context', arguments: { bundle_id: 'B', query: 'q' } });
  });

  it('reads lists from structuredContent and a skill from its text and details', async () => {
    const skills = [{ id: 'K', name: 'Exec', shortcut: '/exec', space_id: null }];
    const { mp, sent } = await connected((name, args) =>
      name === 'mindpass_list_skills'
        ? dataResult({ skills })
        : name === 'mindpass_list_spaces'
          ? dataResult({ spaces: [{ id: 'S', name: 'Work' }] })
          : name === 'mindpass_save_memory'
            ? textResult('Saved as a suggestion.', { memory_id: 'M', status: 'suggested' })
            : args.if_version === 'v2'
              ? textResult('Skill unchanged.', { unchanged: true, id: 'K', version: 'v2' })
              : textResult('Write three sentences.', { id: 'K', name: 'Exec', shortcut: '/exec', version: 'v2' }),
    );
    expect(await mp.listSkills()).toEqual({ skills });
    expect(await mp.listSpaces()).toEqual({ spaces: [{ id: 'S', name: 'Work' }] });
    expect(await mp.saveMemory({ spaceId: 'S', content: 'x' })).toEqual({ memory_id: 'M', status: 'suggested' });
    expect(await mp.getSkill({ shortcut: '/exec' })).toEqual({ id: 'K', name: 'Exec', shortcut: '/exec', version: 'v2', unchanged: false, instructions: 'Write three sentences.' });
    expect(await mp.getSkill({ skillId: 'K', ifVersion: 'v2' })).toEqual({ id: 'K', version: 'v2', unchanged: true, instructions: '' });
    expect(sent[4]!.arguments).toEqual({ skill_id: 'K', if_version: 'v2' });
  });

  it('search: sends its inputs and reads hits from the text and counts from the details', async () => {
    const text = [
      'memory 01JMEM00000000000000000000: The vendor contract renews in June',
      'file 01JFILE0000000000000000000 page 7 contract: final.pdf: …renews on 1 June unless cancelled…',
      '(Not searched: 1 file of this Space. Read with mindpass_read_artifact: 01JLATE0000000000000000000)',
    ].join('\n');
    const { mp, sent } = await connected(() => textResult(text, { hits: 2, dropped: 1, more: true, unsearched_files: 1 }));
    const r = await mp.search({ spaceId: 'S', query: 'renews', in: 'files', limit: 3, maxTokens: 300 });
    expect(sent[0]).toEqual({ name: 'mindpass_search', arguments: { space_id: 'S', query: 'renews', in: 'files', limit: 3, max_tokens: 300 } });
    expect(r).toEqual({
      text,
      hits: [
        { kind: 'memory', id: '01JMEM00000000000000000000', text: 'The vendor contract renews in June' },
        { kind: 'file', id: '01JFILE0000000000000000000', page: 7, text: 'contract: final.pdf: …renews on 1 June unless cancelled…' },
      ],
      dropped: 1,
      more: true,
      unsearchedFiles: 1,
      unsearchedFileIds: ['01JLATE0000000000000000000'],
    });
    const none = await connected(() => textResult('No matches.', { hits: 0, dropped: 0 }));
    expect(await none.mp.search({ spaceId: 'S', query: 'absent' })).toEqual({ text: 'No matches.', hits: [], dropped: 0, more: false, unsearchedFiles: 0, unsearchedFileIds: [] });
    expect(none.sent[0]!.arguments).toEqual({ space_id: 'S', query: 'absent' });
  });

  it('propose: sends the items in the server\'s names and returns each item\'s outcome with the answer text', async () => {
    const items = [
      { index: 0, saved: true, memory_id: 'M1', status: 'suggested', error: null },
      { index: 1, saved: false, memory_id: null, status: null, error: 'NOT_FOUND' },
    ];
    const text = 'items[0]: saved as a suggestion; the user approves it in MindPass before it is used.\nitems[1]: not saved (NOT_FOUND). Space not found';
    const { mp, sent } = await connected(() => textResult(text, { saved: 1, not_saved: 1, items }));
    const r = await mp.propose([
      { spaceId: 'S', content: 'Prefers tea', reason: 'Said so', category: 'preference', confidence: 'high', replacesMemoryId: 'OLD' },
      { spaceId: 'T', content: 'Elsewhere' },
    ]);
    expect(sent[0]).toEqual({
      name: 'mindpass_propose',
      arguments: {
        items: [
          { space_id: 'S', content: 'Prefers tea', replaces_memory_id: 'OLD', reason: 'Said so', category: 'preference', confidence: 'high' },
          { space_id: 'T', content: 'Elsewhere' },
        ],
      },
    });
    expect(r).toEqual({ saved: 1, not_saved: 1, items, message: text });
  });

  it('readArtifact, createHandoff and getHandoff (by id or by Space)', async () => {
    const counts = { rules: 0, skills: 0, files: 0, memories: 0 };
    const { mp, sent } = await connected((name, args) =>
      name === 'mindpass_read_artifact'
        ? args.artifact_id === 'EMPTY'
          ? textResult('scan.pdf has no readable text.', { id: 'EMPTY', filename: 'scan.pdf', readable: false })
          : textResult('page seven text', { id: 'F', filename: 'a.pdf', page: 7, pages: 9 })
        : name === 'mindpass_create_handoff'
          ? textResult('Handoff saved with id H, but it is waiting for the owner\'s approval.', { handoff_id: 'H', status: 'held', waiting_for: 'approval', readable_by_other_apps: false })
          : args.space_id === 'EMPTY'
            ? textResult('No handoff is available in this Space.', { handoff_id: null, space_id: 'EMPTY' })
            : textResult('<mindpass_context>…</mindpass_context>', { handoff_id: 'H', space_id: 'S', written_by: 'user', written_by_client_id: null, token_estimate: 9, included: counts, dropped: counts }),
    );
    expect(await mp.readArtifact({ artifactId: 'F', page: 7 })).toEqual({ id: 'F', filename: 'a.pdf', page: 7, pages: 9, readable: true, text: 'page seven text' });
    expect(sent[0]).toEqual({ name: 'mindpass_read_artifact', arguments: { artifact_id: 'F', page: 7 } });
    expect(await mp.readArtifact({ artifactId: 'EMPTY' })).toEqual({ id: 'EMPTY', filename: 'scan.pdf', readable: false, text: 'scan.pdf has no readable text.' });
    expect(sent[1]!.arguments).toEqual({ artifact_id: 'EMPTY' });

    const saved = await mp.createHandoff({ spaceId: 'S', bullets: ['one', 'two'] });
    expect(saved).toMatchObject({ handoff_id: 'H', status: 'held', waiting_for: 'approval', readable_by_other_apps: false });
    expect(saved.message).toMatch(/waiting for the owner/);
    expect(sent[2]).toEqual({ name: 'mindpass_create_handoff', arguments: { space_id: 'S', bullets: ['one', 'two'] } });

    const byId = await mp.getHandoff({ handoffId: 'H' });
    expect(sent[3]).toEqual({ name: 'mindpass_get_handoff', arguments: { handoff_id: 'H' } });
    expect(byId).toMatchObject({ found: true, handoff_id: 'H', written_by: 'user', context: '<mindpass_context>…</mindpass_context>' });
    const bySpace = await mp.getHandoff({ spaceId: 'S' });
    expect(sent[4]).toEqual({ name: 'mindpass_get_handoff', arguments: { space_id: 'S' } });
    expect(bySpace.found).toBe(true);
    expect(await mp.getHandoff({ spaceId: 'EMPTY' })).toEqual({ found: false, context: '', handoff_id: null, space_id: 'EMPTY' });
  });

  it('turns a tool error into a MindPassError with its message', async () => {
    const { mp } = await connected(() => ({ content: [{ type: 'text', text: 'Space not found' }], isError: true }));
    await expect(mp.getContext({ spaceId: 'S' })).rejects.toMatchObject({ code: 'tool_error', message: 'Space not found' });
  });
});
