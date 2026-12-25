import { describe, expect, it, vi } from 'vitest';
import { localApi, type LocalApiDeps } from '../../src/cli/localApi.js';
import { TOOL_CHALLENGE_HEADER, TOOL_PROOF_HEADER, toolProof } from '../../src/tool-token/proof.js';

// The hestia command's one client for this install's API: the token and
// the terminal's language on every call; call ends the command with the
// API's words, tryCall answers null, post hands back what came.

class Failed extends Error {}

type Health = (challenge: string) => Response;
// The API holding `held`: it answers the command's challenge (tool-token/proof.ts).
const holding = (held: string): Health => (challenge) => new Response('{"ok":true}', { headers: { [TOOL_PROOF_HEADER]: toolProof(held, challenge) } });

function setup(answer: () => Promise<Response>, token: string | null = 'tok', health: Health = holding('tok')) {
  const all = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/health')) return health((init.headers as Record<string, string>)[TOOL_CHALLENGE_HEADER]!);
    return answer();
  });
  const deps: LocalApiDeps = {
    origin: 'http://127.0.0.1:4792', token, locale: () => 'zh-TW',
    fail: (message) => { throw new Failed(message); },
    fetch: all as unknown as typeof globalThis.fetch,
    retryAfterMs: 0,
  };
  // The calls past the proof, as `fetch.mock.calls` reads them.
  const fetch = { get mock() { return { calls: all.mock.calls.filter(([url]) => !url.endsWith('/api/health')) }; } };
  return { api: localApi(deps), fetch, all };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, statusText: status === 200 ? 'OK' : 'Conflict' });

describe('localApi', () => {
  it('sends the token and the language, and the body as JSON', async () => {
    const { api, fetch } = setup(json(200, { ok: true }));
    expect(await api.call('/projects', { method: 'POST', body: { a: 1 } })).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:4792/api/projects');
    expect(init).toMatchObject({ method: 'POST', body: '{"a":1}', headers: { 'X-Hestia-Token': 'tok', 'Accept-Language': 'zh-TW', 'Content-Type': 'application/json' } });
    await api.call('/projects');
    expect(fetch.mock.calls[1]![1]).toMatchObject({ method: 'GET', body: undefined });
  });

  it('call ends the command with the code and words, but not internal_error\'s code', async () => {
    await expect(setup(json(409, { code: 'limit_reached', error: 'too many' })).api.call('/x')).rejects.toThrow('limit_reached: too many');
    await expect(setup(json(500, { code: 'internal_error', error: 'boom' })).api.call('/x')).rejects.toThrow(/^boom$/);
    await expect(setup(async () => new Response('nope', { status: 409, statusText: 'Conflict' })).api.call('/x')).rejects.toThrow('409 Conflict');
    await expect(setup(async () => { throw new TypeError('refused'); }).api.call('/x')).rejects.toThrow("can't reach the API at http://127.0.0.1:4792 — is it running?");
  });

  // 重送只算一次 (ADR 0123, 工單 Q-T1366): a write sent again after the connection failed is counted once by the API.
  it('a write carries an Idempotency-Key, and goes once more with the same key when the connection failed; a read carries none', async () => {
    let failures = 1;
    const { api, fetch } = setup(async () => {
      if (failures-- > 0) throw new TypeError('socket hang up');
      return new Response('{"delegation":{"id":"d1"}}', { status: 201 });
    });
    expect(await api.call('/delegations', { method: 'POST', body: { task: 'x' } })).toEqual({ delegation: { id: 'd1' } });
    const keys = fetch.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(keys[1]).toBe(keys[0]);
    await api.post('/ledger/cli', { argv: [] });
    const third = (fetch.mock.calls[2]![1].headers as Record<string, string>)['Idempotency-Key'];
    expect(third).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(third).not.toBe(keys[0]);
    await api.call('/projects');
    expect(fetch.mock.calls[3]![1].headers).not.toHaveProperty('Idempotency-Key');
  });

  it('a connection that fails twice ends the command as before', async () => {
    const { api, fetch } = setup(async () => { throw new TypeError('refused'); });
    await expect(api.call('/x', { method: 'POST', body: {} })).rejects.toThrow("can't reach the API");
    expect(fetch.mock.calls).toHaveLength(2);
  });

  it('tryCall answers null with no token, when it can\'t reach, and on a refusal', async () => {
    const none = setup(json(200, { code: 'c' }), null);
    expect(await none.api.tryCall('/x')).toBeNull();
    expect(none.all).not.toHaveBeenCalled();
    expect(await setup(async () => { throw new TypeError('refused'); }).api.tryCall('/x')).toBeNull();
    expect(await setup(json(409, { code: 'c' })).api.tryCall('/x')).toBeNull();
    expect(await setup(json(200, { code: 'c' })).api.tryCall('/x', { method: 'POST', body: {} })).toEqual({ code: 'c' });
  });

  it('post hands back the status and the body, null when it isn\'t JSON, with the extra headers', async () => {
    const { api, fetch } = setup(json(404, { code: 'not_found' }));
    expect(await api.post('/ledger/cli', { argv: [] }, { 'X-Hestia-Tmux': 't' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { 'X-Hestia-Tmux': 't', 'X-Hestia-Token': 'tok' } });
    expect(await setup(async () => new Response('<html>', { status: 502 })).api.post('/x', {})).toEqual({ status: 502, body: null });
  });

  it('sends the token only to an API that proved it holds it: anything else on the port gets the challenge alone', async () => {
    const squatters: Health[] = [
      () => new Response('{"ok":true}'), // an API from before the proof, or anything answering
      holding('another'), // an API holding some other token
      () => new Response('{"ok":true}', { headers: { [TOOL_PROOF_HEADER]: 'x'.repeat(64) } }),
    ];
    for (const health of squatters) {
      const { api, all } = setup(json(200, { ok: true }), 'tok', health);
      await expect(api.call('/projects')).rejects.toThrow(/^tool_api_unverified: /);
      await expect(api.post('/x', {})).rejects.toThrow(/^tool_api_unverified: /);
      expect(await api.tryCall('/x')).toBeNull();
      for (const [url, init] of all.mock.calls) {
        expect(url).toBe('http://127.0.0.1:4792/api/health');
        expect(JSON.stringify(init)).not.toContain('tok');
      }
    }
  });

  it('asks once per run, a fresh challenge, without the token', async () => {
    const { api, all } = setup(json(200, { ok: true }));
    await api.call('/a');
    await api.call('/b');
    const health = all.mock.calls.filter(([url]) => url.endsWith('/api/health'));
    expect(health).toHaveLength(1);
    const headers = health[0]![1].headers as Record<string, string>;
    expect(headers[TOOL_CHALLENGE_HEADER]).toMatch(/^[0-9a-f]{32}$/);
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain('x-hestia-token');
  });
});
