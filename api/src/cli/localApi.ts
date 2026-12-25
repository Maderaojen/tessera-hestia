// The hestia command's one client for this install's API (main.ts): every
// call carries the local tool token (auth/index.ts's issueLocalToolToken) and the
// terminal's language, so the API answers in it.
//
//   call     — the answer, or the command ends with the API's words (its
//              code too, so an LLM running `hestia agent …` can tell why);
//   tryCall  — the answer, or null (no token, can't reach, refused): for
//              the commands that carry on without the API (connect,
//              ssh-authorize, web, the remote-control question);
//   post     — the status and the parsed body, whatever it is: for the
//              callers that read a refusal themselves (modules.ts).
//
// The token goes only to an API that proved first that it holds it
// (tool-token/proof.ts), once per command run: another program listening
// on the port while the API is down gets a challenge and nothing else.
//
// A write is counted once (ADR 0123, 工單 Q-T1366: 「傳話、送訊息、開 agent 重送只
// 算一次」): every non-GET carries an Idempotency-Key (contract/idempotency.ts),
// and one whose connection failed — the API restarting, a reset — goes once
// more with the same key, so the API answers it from the first instead of
// doing it twice. A second failure ends the command as before.

import { randomBytes } from 'node:crypto';
import { IDEMPOTENCY_HEADER } from '../contract/idempotency.js';
import { t } from '../i18n/index.js';
import { newToolChallenge, provesToolToken, TOOL_API_UNVERIFIED, TOOL_CHALLENGE_HEADER, TOOL_PROOF_HEADER } from '../tool-token/proof.js';

export type LocalApiInit = { method?: string; body?: unknown };

export type LocalApi = {
  call<T>(route: string, init?: LocalApiInit): Promise<T>;
  tryCall<T>(route: string, init?: LocalApiInit): Promise<T | null>;
  /** POST; the status and the parsed JSON (null when it isn't JSON). */
  post(route: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: unknown }>;
};

export type LocalApiDeps = {
  /** http://<HOST>:<PORT> of this install's API. */
  origin: string;
  /** The local tool token; null when the API hasn't written one (only tryCall works then). */
  token: string | null;
  /** The terminal's language, sent as Accept-Language. */
  locale(): string;
  /** Ends the command with this message. */
  fail(message: string): never;
  fetch?: typeof fetch;
  /** How long before a write whose connection failed goes once more (ms; default 1000). */
  retryAfterMs?: number;
};

/** Codes that say nothing beyond their words, left off the message. */
const SILENT_CODES: readonly string[] = ['internal_error'];

export function localApi(deps: LocalApiDeps): LocalApi {
  const doFetch = deps.fetch ?? fetch;
  const unreachable = () => deps.fail(`can't reach the API at ${deps.origin} — is it running?`);
  const retryAfterMs = deps.retryAfterMs ?? 1000;
  const send = async (token: string, route: string, init: LocalApiInit, headers: Record<string, string> = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    const keyed = method !== 'GET' && method !== 'HEAD';
    const request = {
      method,
      headers: {
        'Content-Type': 'application/json', 'X-Hestia-Token': token, 'Accept-Language': deps.locale(),
        ...(keyed ? { [IDEMPOTENCY_HEADER]: randomBytes(16).toString('base64url') } : {}), ...headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    };
    const url = `${deps.origin}/api${route}`;
    if (!keyed) return doFetch(url, request);
    try {
      return await doFetch(url, request);
    } catch {
      // Sent again with the same key: done once whichever arrived.
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
      return doFetch(url, request);
    }
  };
  const needToken = () => deps.token ?? deps.fail('no local tool token — is the API running?');

  // Whether the API at the origin holds `token`: 'unreachable' when nothing answers.
  let proven = false;
  const prove = async (token: string): Promise<'ok' | 'unverified' | 'unreachable'> => {
    if (proven) return 'ok';
    const challenge = newToolChallenge();
    const res = await doFetch(`${deps.origin}/api/health`, { method: 'GET', headers: { [TOOL_CHALLENGE_HEADER]: challenge } }).catch(() => null);
    if (!res) return 'unreachable';
    await res.body?.cancel().catch(() => {});
    proven = provesToolToken(token, challenge, res.headers.get(TOOL_PROOF_HEADER));
    return proven ? 'ok' : 'unverified';
  };
  const unverified = () => deps.fail(`${TOOL_API_UNVERIFIED}: ${t('cli.localApi.unverified', { origin: deps.origin })}`);
  // The token, once the API has proved it holds it; the command ends otherwise.
  const provenToken = async (): Promise<string> => {
    const token = needToken();
    const proof = await prove(token);
    if (proof === 'unreachable') unreachable();
    if (proof === 'unverified') unverified();
    return token;
  };

  // Plain functions, so a caller can hand one on (`post: api.post`).
  return {
    call: async <T>(route: string, init: LocalApiInit = {}): Promise<T> => {
      const res = await send(await provenToken(), route, init).catch(unreachable);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        const text = body.error ?? `${res.status} ${res.statusText}`;
        deps.fail(body.code && !SILENT_CODES.includes(body.code) ? `${body.code}: ${text}` : text);
      }
      return (await res.json()) as T;
    },
    tryCall: async <T>(route: string, init: LocalApiInit = {}): Promise<T | null> => {
      if (!deps.token || (await prove(deps.token)) !== 'ok') return null;
      const res = await send(deps.token, route, init).catch(() => null);
      return res?.ok ? ((await res.json()) as T) : null;
    },
    post: async (route: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await send(await provenToken(), route, { method: 'POST', body }, headers).catch(unreachable);
      return { status: res.status, body: await res.json().catch(() => null) };
    },
  };
}
