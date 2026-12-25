import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropMediaTokensOf, issueMediaToken, mediaTokenEntry } from '../../src/auth/mediaTokens.js';
import { dropCodesGivenOutBy, issuePairingCode, loginOfPairingCode, markPairingCodeUsed, onDeviceAddedByAnother, pairingStatus, usablePairingCode } from '../../src/auth/pairing.js';
import { closeWithLogin, endStreamsOf, spendTicket, ticketFor, ticketIdentity } from '../../src/auth/streamTickets.js';
import { digest } from '../../src/auth/digest.js';

// The short-lived secrets on their own, without a login behind them; how they
// end with a login is in auth.test.ts and auth-revocation.test.ts.

const ALICE = { username: 'alice', localOnly: false };
const identity = (session: string) => ({ account: ALICE, session, localTool: false });

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-25T00:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('stream tickets', () => {
  it('open one stream; looking at one does not spend it', () => {
    const ticket = ticketFor(identity('phone'));
    expect(ticketIdentity(ticket)?.session).toBe('phone');
    expect(spendTicket(ticket)?.session).toBe('phone');
    expect(spendTicket(ticket)).toBeNull();
    expect(ticketIdentity(ticket)).toBeNull();
  });

  it('are refused, and spent, a minute after they were given out', () => {
    const ticket = ticketFor(identity('phone'));
    vi.advanceTimersByTime(60_000);
    expect(spendTicket(ticket)).toBeNull();
    expect(ticketIdentity(ticket)).toBeNull();
  });

  it('a login ending closes its open streams and drops its tickets, not another login\'s', () => {
    const closed: string[] = [];
    closeWithLogin('phone', () => closed.push('phone 1'));
    const left = closeWithLogin('phone', () => closed.push('phone 2'));
    closeWithLogin('tablet', () => closed.push('tablet'));
    left();
    const [phone, tablet] = [ticketFor(identity('phone')), ticketFor(identity('tablet'))];
    endStreamsOf('phone');
    expect(closed).toEqual(['phone 1']);
    expect(spendTicket(phone)).toBeNull();
    expect(spendTicket(tablet)?.session).toBe('tablet');
  });
});

describe('image tokens', () => {
  it('are read again and again, and end with the login they came from only', () => {
    const [phone, tablet] = [issueMediaToken('phone-token', ALICE), issueMediaToken('tablet-token', ALICE)];
    expect(mediaTokenEntry(phone)?.account).toEqual(ALICE);
    expect(mediaTokenEntry(phone)?.session).toBe(digest('phone-token'));
    dropMediaTokensOf(digest('phone-token'));
    expect(mediaTokenEntry(phone)).toBeNull();
    expect(mediaTokenEntry(tablet)?.session).toBe(digest('tablet-token'));
  });
});

describe('pairing codes', () => {
  it('a used code says who used it, works no second time and is remembered for an hour', () => {
    const added: unknown[] = [];
    const stop = onDeviceAddedByAnother((each) => added.push(each));
    const code = issuePairingCode({ kind: 'invite', session: 'mac', device: 'Mac' });
    expect(usablePairingCode(code, Date.now())?.scope).toBe('remote');
    markPairingCodeUsed(code, { at: Date.now(), device: 'iPhone', session: 'phone' });
    stop();
    expect(added).toEqual([{ device: 'iPhone', by: 'Mac' }]);
    expect(usablePairingCode(code, Date.now())).toBeNull();
    expect(pairingStatus(code)).toEqual({ status: 'used', usedAt: Date.parse('2026-12-25T00:00:00Z'), device: 'iPhone' });
    expect(loginOfPairingCode(code)).toBe('phone');
    vi.advanceTimersByTime(60 * 60_000);
    expect(pairingStatus(code)).toEqual({ status: 'expired' });
    expect(loginOfPairingCode(code)).toBeNull();
  });

  it('those a login gave out and nobody used stop working with it; a used one and others\' stay', () => {
    const give = (session: string) => issuePairingCode({ kind: 'invite', session, device: null });
    const [unused, used, other, own] = [give('thief'), give('thief'), give('mac'), issuePairingCode()];
    markPairingCodeUsed(used, { at: Date.now(), device: null, session: 'second' });
    dropCodesGivenOutBy(new Set(['thief']));
    expect(pairingStatus(unused)).toEqual({ status: 'expired' });
    expect(loginOfPairingCode(used)).toBe('second');
    expect(usablePairingCode(other, Date.now())).not.toBeNull();
    expect(usablePairingCode(own, Date.now())).not.toBeNull();
  });
});
