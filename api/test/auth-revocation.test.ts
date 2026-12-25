import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What ends with a login, on every way it ends (auth/index.ts onLoginSessionEnded):
// a code `hestia pair` showed taken back, the login list's 移除, a device
// signing out, a login lapsing, and the logins dropped at startup. And a
// login taken back takes the logins it let in with it, so a stolen device
// can't leave a second one behind.

const DAY = 24 * 60 * 60_000;
let auth: typeof import('../src/auth/index.js');
let pairing: typeof import('../src/auth/pairing.js');
let ended: { id: string; how: string }[];
let stop: () => void;

const asRequest = (token: string) => ({ socket: { remoteAddress: '127.0.0.1' }, headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '100.64.0.7' } });
const idOf = (token: string) => auth.loginSessionIdForRequest(asRequest(token))!;
const ALICE = { username: 'alice', localOnly: false };

beforeEach(async () => {
  vi.resetModules();
  auth = await import('../src/auth/index.js');
  pairing = await import('../src/auth/pairing.js');
  process.env.AUTH_USERNAME = 'alice';
  process.env.AUTH_PASSWORD_HASH = auth.hashPassword('correct-horse-battery-staple');
  ended = [];
  stop = auth.onLoginSessionEnded((id, how) => ended.push({ id, how }));
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  delete process.env.AUTH_USERNAME;
  delete process.env.AUTH_PASSWORD_HASH;
});

/** A device let in by a code another signed-in device gave out (device-invite, connect-push, device-approval). */
function letIn(by: string, device: string): string {
  const granter = auth.granterForRequest(asRequest(by))!;
  const code = pairing.issuePairingCode({ kind: 'invite', ...granter }, 'remote');
  return auth.redeemPairingCode(code, device)!;
}

describe('every way a login ends is told', () => {
  it('a used code taken back (hestia pair, the invite, push and approval codes)', () => {
    const code = pairing.issuePairingCode(undefined, 'remote');
    const phone = auth.redeemPairingCode(code, 'iPhone')!;
    const id = idOf(phone);
    expect(auth.revokePairing(code)).toBe(true);
    expect(auth.isValidToken(phone)).toBe(false);
    expect(ended).toEqual([{ id, how: 'revoked' }]);
  });

  it('移除 in the login list, and signing out', () => {
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    const tablet = auth.issueSessionToken(undefined, { scope: 'remote' });
    const [phoneId, tabletId] = [idOf(phone), idOf(tablet)];
    expect(auth.revokeLoginSession(phoneId, ALICE)).toBe(true);
    auth.revokeToken(tablet);
    expect(ended).toEqual([{ id: phoneId, how: 'revoked' }, { id: tabletId, how: 'revoked' }]);
  });

  it('a login that lapsed, found by the sweep even when nobody uses it again', () => {
    vi.useFakeTimers({ now: new Date('2026-11-01T00:00:00Z') });
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    const id = idOf(phone);
    expect(auth.isLoginSessionLive(id)).toBe(true);
    vi.setSystemTime(Date.now() + 31 * DAY);
    auth.sweepExpiredLogins();
    expect(ended).toEqual([{ id, how: 'expired' }]);
    expect(auth.isLoginSessionLive(id)).toBe(false);
  });

  describe('at startup', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(os.tmpdir(), 'hestia-auth-revocation-'));
      vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(async () => {
      await auth.__sessionTokensWrittenForTests();
      vi.restoreAllMocks();
      await rm(dir, { recursive: true, force: true });
    });

    it('a changed password takes every login back; one that lapsed while down has lapsed', async () => {
      const file = path.join(dir, 'session-tokens.json');
      vi.useFakeTimers({ now: new Date('2026-11-01T00:00:00Z') });
      await auth.loadSessionTokens(file);
      const old = auth.issueSessionToken(undefined, { scope: 'remote' });
      const oldId = idOf(old);
      vi.setSystemTime(Date.now() + 20 * DAY);
      const recent = auth.issueSessionToken(undefined, { scope: 'remote' });
      const recentId = idOf(recent);
      await auth.__sessionTokensWrittenForTests();
      // Down for 15 days: the first has lapsed (30 idle), the second still holds.
      vi.setSystemTime(Date.now() + 15 * DAY);
      vi.resetModules();
      auth = await import('../src/auth/index.js');
      pairing = await import('../src/auth/pairing.js');
      const seen: { id: string; how: string }[] = [];
      const off = auth.onLoginSessionEnded((id, how) => seen.push({ id, how }));
      await auth.loadSessionTokens(file);
      expect(seen).toEqual([{ id: oldId, how: 'expired' }]);
      expect(auth.isLoginSessionLive(recentId)).toBe(true);
      off();
      await auth.__sessionTokensWrittenForTests();

      // The password changed while it was down: what's left is taken back.
      process.env.AUTH_PASSWORD_HASH = auth.hashPassword('a-new-password');
      vi.resetModules();
      auth = await import('../src/auth/index.js');
      pairing = await import('../src/auth/pairing.js');
      const after: { id: string; how: string }[] = [];
      const off2 = auth.onLoginSessionEnded((id, how) => after.push({ id, how }));
      await auth.loadSessionTokens(file);
      expect(after).toEqual([{ id: recentId, how: 'revoked' }]);
      off2();
    });
  });
});

describe('a login taken back takes the ones it let in with it', () => {
  it('移除 in the list: the device it invited, and the one that device invited, go too', () => {
    const owner = auth.issueSessionToken(undefined, { scope: 'remote', device: 'Mac' });
    const thief = auth.issueSessionToken(undefined, { scope: 'remote', device: 'stolen iPhone' });
    const second = letIn(thief, 'second iPhone');
    const third = letIn(second, 'third iPad');
    const unrelated = letIn(owner, 'iPad');
    const ids = [idOf(thief), idOf(second), idOf(third)];
    expect(auth.revokeLoginSession(ids[0]!, ALICE)).toBe(true);
    for (const token of [thief, second, third]) expect(auth.isValidToken(token)).toBe(false);
    expect(auth.isValidToken(owner)).toBe(true);
    expect(auth.isValidToken(unrelated)).toBe(true);
    expect(ended.map((each) => each.id).sort()).toEqual([...ids].sort());
  });

  it('a code it gave out that nobody used yet stops working', () => {
    const thief = auth.issueSessionToken(undefined, { scope: 'remote' });
    const granter = auth.granterForRequest(asRequest(thief))!;
    const code = pairing.issuePairingCode({ kind: 'approval', ...granter }, 'remote');
    auth.revokeLoginSession(idOf(thief), ALICE);
    expect(auth.redeemPairingCode(code, 'later')).toBeNull();
  });

  it('a code `hestia pair` showed, taken back, takes the logins that device let in', () => {
    const code = pairing.issuePairingCode(undefined, 'remote');
    const phone = auth.redeemPairingCode(code, 'iPhone')!;
    const invited = letIn(phone, 'iPad');
    expect(auth.revokePairing(code)).toBe(true);
    expect(auth.isValidToken(invited)).toBe(false);
  });

  it('signing out on a device leaves the ones it let in alone', () => {
    const phone = auth.issueSessionToken(undefined, { scope: 'remote' });
    const invited = letIn(phone, 'iPad');
    auth.revokeToken(phone);
    expect(auth.isValidToken(invited)).toBe(true);
  });
});
