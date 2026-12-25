import { describe, expect, it } from 'vitest';
import { DELIVERY_ECHO_TIMEOUT_MS } from '../../src/config.js';
import { agyAdapter } from '../../src/providers/agy.js';
import { claudeAdapter } from '../../src/providers/claude.js';
import { codexAdapter } from '../../src/providers/codex.js';
import { deliveryRulesOf, runsLocally, tracksSend } from '../../src/providers/delivery-rules.js';
import { nextDeliveryState, reconcileSends, sendTracking, unconfirmedSendsUpdate } from '../../src/sync/delivery.js';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

describe('each CLI\'s delivery rules (TranscriptAdapter.delivery)', () => {
  it('tracks `!` commands where the transcript records them, never `/` ones', () => {
    for (const adapter of [claudeAdapter, codexAdapter]) {
      const rules = deliveryRulesOf(adapter);
      expect([tracksSend(rules, '!ls'), tracksSend(rules, '/status'), tracksSend(rules, 'hi'), tracksSend(rules, '  ')]).toEqual([true, false, true, false]);
      expect([runsLocally(rules, '!ls'), runsLocally(rules, '/status'), runsLocally(rules, 'hi')]).toEqual([false, true, false]);
    }
  });

  it('leaves Agy\'s `!` commands untracked, run locally', () => {
    const rules = deliveryRulesOf(agyAdapter);
    expect([tracksSend(rules, '!ls'), tracksSend(rules, ' !ls'), runsLocally(rules, '!ls')]).toEqual([false, true, true]);
  });

  it('gives every CLI today\'s grace, and the usual rules to one that has none', () => {
    for (const adapter of [claudeAdapter, codexAdapter, agyAdapter, null]) expect(deliveryRulesOf(adapter).graceMs).toBe(DELIVERY_ECHO_TIMEOUT_MS);
    expect(deliveryRulesOf(undefined).bangUnrecorded).toBe(false);
  });
});

describe('reconcileSends — grace and pane evidence', () => {
  const send = { text: 'hello', at: at(0), flagged: false };

  it('flags after the CLI\'s own grace', () => {
    expect(reconcileSends([send], [], T0 + 4_000, undefined, [], { graceMs: 5_000 })).toBeNull();
    expect(reconcileSends([send], [], T0 + 5_000, undefined, [], { graceMs: 5_000 })).toEqual([{ ...send, flagged: true }]);
  });

  it('is not unconfirmed while the pane was seen busy since the send, only a grace after it last was', () => {
    const options = { graceMs: 25_000, paneBusyAt: T0 + 20_000 };
    expect(reconcileSends([send], [], T0 + 40_000, undefined, [], options)).toBeNull();
    expect(reconcileSends([send], [], T0 + 45_000, undefined, [], options)).toEqual([{ ...send, flagged: true }]);
  });

  it('takes the flag back once the pane is seen busy after it', () => {
    const flagged = { ...send, flagged: true };
    expect(reconcileSends([flagged], [], T0 + 30_000, undefined, [], { graceMs: 25_000, paneBusyAt: T0 + 29_000 })).toEqual([send]);
  });

  it('counts no busy pane from before the send', () => {
    expect(reconcileSends([send], [], T0 + 25_000, undefined, [], { graceMs: 25_000, paneBusyAt: T0 - 5_000 })).toEqual([{ ...send, flagged: true }]);
  });

  it('builds the options from a CLI\'s rules', () => {
    expect(sendTracking(deliveryRulesOf(agyAdapter))).toEqual({ skipBang: true, graceMs: DELIVERY_ECHO_TIMEOUT_MS });
  });
});

describe('nextDeliveryState — the latest send\'s delivery as the chat shows it', () => {
  const latest = { text: 'hello', at: at(0) };
  const tracked = { text: 'hello', at: at(0), flagged: false };

  it('is awaiting from the send on, unconfirmed once flagged, since when it changed', () => {
    const awaiting = nextDeliveryState(null, latest, [tracked], at(0));
    expect(awaiting).toEqual({ state: 'awaiting', since: at(0), sentAt: at(0) });
    expect(nextDeliveryState(awaiting, latest, [tracked], at(5_000))).toBe(awaiting);
    expect(nextDeliveryState(awaiting, latest, [{ ...tracked, flagged: true }], at(25_000))).toEqual({ state: 'unconfirmed', since: at(25_000), sentAt: at(0) });
  });

  it('is confirmed when the CLI was seen taking it, or it left the list confirmed', () => {
    const awaiting = nextDeliveryState(null, latest, [tracked], at(0));
    expect(nextDeliveryState(awaiting, latest, [{ ...tracked, receivedAt: at(500) }], at(600))?.state).toBe('confirmed');
    expect(nextDeliveryState(awaiting, latest, [], at(900), 'confirmed')).toEqual({ state: 'confirmed', since: at(900), sentAt: at(0) });
  });

  it('is cancelled when the CLI took it back, and nothing once it was dismissed or never tracked', () => {
    const unconfirmed = { state: 'unconfirmed' as const, since: at(25_000), sentAt: at(0) };
    expect(nextDeliveryState(unconfirmed, latest, [{ ...tracked, flagged: true, cancelled: true }], at(30_000))?.state).toBe('cancelled');
    expect(nextDeliveryState(unconfirmed, latest, [], at(30_000))).toBeNull();
    expect(nextDeliveryState(null, { text: '/status', at: at(0) }, [], at(0))).toBeNull();
    expect(nextDeliveryState(null, { text: null, at: null }, [tracked], at(0))).toBeNull();
  });

  it('starts over with the next send', () => {
    const confirmed = { state: 'confirmed' as const, since: at(900), sentAt: at(0) };
    const next = { text: 'again', at: at(60_000) };
    expect(nextDeliveryState(confirmed, next, [{ text: 'again', at: at(60_000), flagged: false }], at(60_000))).toEqual({ state: 'awaiting', since: at(60_000), sentAt: at(60_000) });
  });
});

// The one write of a conversation's tracked sends (the poll's reconcile, a dismissed send).
describe('unconfirmedSendsUpdate', () => {
  const last = { lastUserMessageText: 'hi', lastUserMessageAt: at(0) };
  it('the latest send flagged and still the last message: the pending bubble shows it, its state unconfirmed', () => {
    const { patch, deliveryState } = unconfirmedSendsUpdate(last, [{ text: 'hi', at: at(0), flagged: true }], at(5_000));
    expect(patch).toEqual({ unconfirmedSends: [{ text: 'hi', at: at(0), flagged: true }], deliveryUnconfirmedText: 'hi', deliveryState: { state: 'unconfirmed', since: at(5_000), sentAt: at(0) } });
    expect(deliveryState).toEqual({ state: 'unconfirmed', since: at(5_000), sentAt: at(0) });
  });
  it('the send gone from the list: no bubble; its state what `gone` says, and nothing written when it is unchanged', () => {
    const before = { ...last, deliveryState: { state: 'unconfirmed' as const, since: at(5_000), sentAt: at(0) } };
    expect(unconfirmedSendsUpdate(before, [], at(9_000), 'confirmed').patch).toEqual({ unconfirmedSends: [], deliveryUnconfirmedText: null, deliveryState: { state: 'confirmed', since: at(9_000), sentAt: at(0) } });
    const flagged = [{ text: 'hi', at: at(0), flagged: true }];
    expect(unconfirmedSendsUpdate(before, flagged, at(9_000)).patch).toEqual({ unconfirmedSends: flagged, deliveryUnconfirmedText: 'hi' });
  });
});
