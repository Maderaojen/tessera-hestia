import type { NextFunction, Request, Response } from 'express';
import { loginSessionIdForRequest } from '../auth/index.js';
import {
  IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY, IDEMPOTENCY_MAX_KEYS, IDEMPOTENCY_REPLAYED_HEADER, IDEMPOTENCY_WAIT_MS, IDEMPOTENCY_WINDOW_MS,
} from '../contract/idempotency.js';
import { sendError } from './errors.js';

// Idempotency-Key (contract/idempotency.ts): a non-GET request sent again
// with the same key by the same login is answered from memory, not done
// twice. In memory only, bounded: a restart forgets the keys (the rare
// repeat across a restart is done again, as before keys existed).
//
// What is kept is only what can be given again as it was: a JSON answer
// under 500, or an empty one. A 5xx (the host's own trouble, which a device
// switching ways retries exactly for), an answer that isn't JSON, or a
// first request whose connection closed before it answered is forgotten,
// and the repeat — or one already waiting — is done again. A repeat that
// waits longer than waitMs for the first is answered 409
// idempotency_key_in_progress.

type Answer = { status: number; body: unknown; json: boolean };
/** null: nothing to give again, do it. */
type Outcome = Answer | null;
type Entry = { at: number; method: string; path: string; answer: Promise<Outcome> };

const keepable = (answer: Answer): boolean => answer.status < 500 && (answer.json || answer.body === undefined);

export function idempotency(options: { now?: () => number; windowMs?: number; maxKeys?: number; waitMs?: number } = {}) {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? IDEMPOTENCY_WINDOW_MS;
  const maxKeys = options.maxKeys ?? IDEMPOTENCY_MAX_KEYS;
  const waitMs = options.waitMs ?? IDEMPOTENCY_WAIT_MS;
  const entries = new Map<string, Entry>();

  function prune(at: number): void {
    for (const [key, entry] of entries) {
      if (at - entry.at < windowMs && entries.size <= maxKeys) break;
      entries.delete(key);
    }
  }

  function remember(scoped: string, req: Request, res: Response, at: number): void {
    let settled = false;
    let settle!: (outcome: Outcome) => void;
    const answer = new Promise<Outcome>((resolve) => { settle = resolve; });
    const entry: Entry = { at, method: req.method, path: req.originalUrl, answer };
    entries.set(scoped, entry);
    const finish = (outcome: Answer | null) => {
      if (settled) return;
      settled = true;
      const kept = outcome && keepable(outcome) ? outcome : null;
      if (!kept && entries.get(scoped) === entry) entries.delete(scoped);
      settle(kept);
    };
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      finish({ status: res.statusCode, body, json: true });
      return json(body);
    };
    const send = res.send.bind(res);
    res.send = (body?: unknown) => {
      // res.json sends through res.send: what it settled stays.
      if (body !== undefined && body !== '') finish({ status: res.statusCode, body, json: false });
      return send(body);
    };
    // A first request whose device went away still runs to its answer
    // (the route answers into a closed connection): the repeat gets it.
    res.on('finish', () => finish({ status: res.statusCode, body: undefined, json: false }));
    // Closed with no answer at all: nothing to give again.
    res.on('close', () => finish(null));
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.get(IDEMPOTENCY_HEADER);
    if (key === undefined || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (!IDEMPOTENCY_KEY.test(key)) {
      sendError(res, 400, 'invalid_request', `${IDEMPOTENCY_HEADER} must be 8–128 of A-Z a-z 0-9 _ -`);
      return;
    }
    const at = now();
    prune(at);
    const scoped = `${loginSessionIdForRequest(req) ?? 'local'} ${key}`;
    const seen = entries.get(scoped);
    if (!seen) {
      remember(scoped, req, res, at);
      next();
      return;
    }
    if (seen.method !== req.method || seen.path !== req.originalUrl) {
      sendError(res, 409, 'idempotency_key_reused', `${IDEMPOTENCY_HEADER} was used for another request`);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<'waited'>((resolve) => { timer = setTimeout(() => resolve('waited'), waitMs); });
    void Promise.race([seen.answer, waited]).then((outcome) => {
      clearTimeout(timer);
      if (outcome === 'waited') {
        sendError(res, 409, 'idempotency_key_in_progress', `the first request with this ${IDEMPOTENCY_HEADER} has not answered yet`);
        return;
      }
      if (!outcome) {
        // The first is forgotten: this one is done, and kept, in its place.
        if (!entries.has(scoped)) remember(scoped, req, res, now());
        next();
        return;
      }
      res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
      if (outcome.json) res.status(outcome.status).json(outcome.body);
      else res.status(outcome.status).end();
    });
  };
}
