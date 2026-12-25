import { describe, expect, it, vi } from 'vitest';
import { MAX_OPEN, MAX_PER_SOURCE, MAX_PER_WINDOW, RECORD_MS, REQUEST_TTL_MS, WINDOW_MS, cleanDevice, createRequestStore, platformOf, type PairingCodes } from '../../../src/extensions/device-approval/requests.js';

// The sign-in requests of docs/specs/desktop-connect.md §3, against fake
// pairing codes and a clock the test moves.

function setup() {
  let clock = 1_000_000;
  let issued = 0;
  const state = new Map<string, { status: 'pending' | 'used' | 'expired'; usedAt?: number; device?: string | null }>();
  const codes = {
    issue: vi.fn(() => { const code = `code-${++issued}`; state.set(code, { status: 'pending' }); return code; }),
    status: vi.fn((code: string) => {
      const each = state.get(code);
      if (!each || each.status === 'expired') return { status: 'expired' as const };
      if (each.status === 'used') return { status: 'used' as const, usedAt: each.usedAt!, device: each.device ?? null };
      return { status: 'pending' as const, expiresInMs: 180_000 };
    }),
    cancel: vi.fn((code: string) => { state.set(code, { status: 'expired' }); return true; }),
    revoke: vi.fn(() => true),
  } satisfies PairingCodes;
  const store = createRequestStore(codes, () => clock);
  return { store, codes, state, advance: (ms: number) => { clock += ms; } };
}

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

function make(store: ReturnType<typeof setup>['store'], source = '100.64.0.2', device: unknown = 'Mac · Hestia App') {
  const made = store.create({ device, userAgent: MAC, source });
  if (!made.ok) throw new Error('busy');
  return made;
}

describe('device approval requests', () => {
  it('a new request: an unguessable id and secret, pending, what the phone sees', () => {
    const { store } = setup();
    const made = make(store);
    expect(made.requestId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(made.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'pending', expiresInMs: REQUEST_TTL_MS });
    expect(store.lookup(made.requestId)).toEqual({ device: 'Mac · Hestia App', platform: 'mac', createdAt: 1_000_000, expiresInMs: REQUEST_TTL_MS, source: '100.64.0.2' });
  });

  it('the wrong secret or an unknown id gets nothing', () => {
    const { store } = setup();
    const made = make(store);
    expect(store.status(made.requestId, 'guess')).toBeNull();
    expect(store.status('unknown-request-id-xx', made.secret)).toBeNull();
    expect(store.cancel(made.requestId, 'guess')).toBe(false);
  });

  it('allowed: the code once, to the secret holder only, then done; the phone follows it to used', () => {
    const { store, state } = setup();
    const made = make(store);
    expect(store.decide(made.requestId, true)).toBe('ok');
    expect(store.decide(made.requestId, true)).toBe('decided');
    expect(store.outcome(made.requestId)).toEqual({ status: 'approved' });
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'approved', code: 'code-1', expiresInMs: 180_000 });
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'done' });
    state.set('code-1', { status: 'used', usedAt: 5, device: 'Mac · Hestia App' });
    expect(store.outcome(made.requestId)).toEqual({ status: 'used', usedAt: 5, device: 'Mac · Hestia App' });
    expect(store.revoke(made.requestId)).toBe(true);
    expect(store.lookup(made.requestId)).toBeNull();
  });

  it('declined: the device hears so; nothing to take back', () => {
    const { store, codes } = setup();
    const made = make(store);
    expect(store.decide(made.requestId, false)).toBe('ok');
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'denied' });
    expect(store.outcome(made.requestId)).toEqual({ status: 'denied' });
    expect(store.revoke(made.requestId)).toBe(false);
    expect(codes.issue).not.toHaveBeenCalled();
  });

  it('expires; an expired one can no longer be allowed, and is forgotten later', () => {
    const { store, advance } = setup();
    const made = make(store);
    advance(REQUEST_TTL_MS);
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'expired' });
    expect(store.decide(made.requestId, true)).toBe('unknown');
    expect(store.lookup(made.requestId)).toBeNull();
    advance(RECORD_MS);
    expect(store.status(made.requestId, made.secret)).toBeNull();
  });

  it('an allowed code nobody collected in time reads as expired', () => {
    const { store, state } = setup();
    const made = make(store);
    store.decide(made.requestId, true);
    state.set('code-1', { status: 'expired' });
    expect(store.status(made.requestId, made.secret)).toEqual({ status: 'expired' });
    expect(store.outcome(made.requestId)).toEqual({ status: 'expired' });
  });

  it('one open request per source: asking again replaces it', () => {
    const { store } = setup();
    const first = make(store, 'a');
    const second = make(store, 'a');
    expect(store.status(first.requestId, first.secret)).toEqual({ status: 'expired' });
    expect(store.status(second.requestId, second.secret)?.status).toBe('pending');
  });

  it('at most MAX_OPEN open at once, and MAX_PER_WINDOW made per window', () => {
    const { store } = setup();
    for (let index = 0; index < MAX_OPEN; index++) make(store, `source-${index}`);
    expect(store.create({ device: 'x', userAgent: MAC, source: 'one-more' })).toEqual({ ok: false, reason: 'busy' });
    const window = setup();
    for (let index = 0; index < MAX_PER_WINDOW; index++) {
      const made = make(window.store, `s${index}`);
      window.store.cancel(made.requestId, made.secret);
    }
    expect(window.store.create({ device: 'x', userAgent: MAC, source: 'late' })).toEqual({ ok: false, reason: 'busy' });
    window.advance(WINDOW_MS);
    expect(window.store.create({ device: 'x', userAgent: MAC, source: 'late' }).ok).toBe(true);
  });

  it('one source asking over and over uses up only its own share, never everyone\'s', () => {
    const { store, advance } = setup();
    for (let index = 0; index < MAX_PER_SOURCE; index++) make(store, 'noisy');
    expect(store.create({ device: 'x', userAgent: MAC, source: 'noisy' })).toEqual({ ok: false, reason: 'busy' });
    // Far past its share, and the window still has room for everyone else.
    for (let index = 0; index < MAX_PER_WINDOW * 2; index++) store.create({ device: 'x', userAgent: MAC, source: 'noisy' });
    // Its own last one is still open: room for the rest beside it.
    for (let index = 0; index < MAX_OPEN - 1; index++) make(store, `other-${index}`);
    advance(WINDOW_MS);
    expect(store.create({ device: 'x', userAgent: MAC, source: 'noisy' }).ok).toBe(true);
  });

  it('cancelling or turning off takes an allowed but uncollected code back', () => {
    const { store, codes } = setup();
    const made = make(store);
    store.decide(made.requestId, true);
    store.cancel(made.requestId, made.secret);
    expect(codes.cancel).toHaveBeenCalledWith('code-1');
    const other = setup();
    const pending = make(other.store, 'p');
    const allowed = make(other.store, 'q');
    other.store.decide(allowed.requestId, true);
    other.store.endAll();
    expect(other.store.status(pending.requestId, pending.secret)).toEqual({ status: 'expired' });
    expect(other.codes.cancel).toHaveBeenCalledWith('code-1');
  });

  it('what a device may call itself, and the platform its User-Agent names', () => {
    expect(cleanDevice('  Mac\u0000 ·\n Hestia   App ')).toBe('Mac · Hestia App');
    expect(cleanDevice('x'.repeat(200))).toHaveLength(80);
    expect(cleanDevice(42)).toBeNull();
    expect(cleanDevice('   ')).toBeNull();
    expect(platformOf(MAC)).toBe('mac');
    expect(platformOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(platformOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iphone');
    expect(platformOf(undefined)).toBe('unknown');
  });
});
