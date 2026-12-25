import { describe, expect, it } from 'vitest';
import type { NoticeEvent } from '../../../src/contract/noticeLog.js';
import type { JournalLine } from '../../../src/extensions/notice-log/journal.js';
import { disputedNotices, falseCancelled, falseUnconfirmed, noticeFlicker, noticeIdsSeen, normalizedSample, respondMissing, runRules, unknownNoticeIds, unrecognizedScreens } from '../../../src/extensions/notice-log/rules.js';
import type { ModuleSignal } from '../../../src/module-host/types.js';

// The reconcile rules, one fixed id each,
// over journal lines made by hand.

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

let line = 0;
function sig(signal: ModuleSignal): JournalLine {
  line += 1;
  return { ref: `2026-12-14.ndjson:${line}`, entry: { kind: 'signal', signal } };
}
function notice(event: NoticeEvent): JournalLine {
  line += 1;
  return { ref: `2026-12-14.ndjson:${line}`, entry: { kind: 'notice', receivedAt: event.at, event } };
}

const base = { sessionId: 's1', conversationId: 'c1', runtimeId: 'codex' };
const send = (seconds: number, stage: Extract<ModuleSignal, { type: 'send' }>['stage'], text = '!ls'): JournalLine =>
  sig({ ...base, type: 'send', stage, at: at(seconds), sentAt: at(0), text, bang: text.startsWith('!'), slash: false });
const interaction = (seconds: number, kind: 'question' | 'tool_permission' | null, extra: { sample?: string; promptId?: string } = {}): JournalLine =>
  sig({ ...base, type: 'interaction', at: at(seconds), kind, promptId: kind ? extra.promptId ?? 'p1' : null, unrecognized: !!extra.sample, ...(extra.sample ? { sample: extra.sample } : {}) });
const shown = (seconds: number, noticeId: string, group?: NoticeEvent['group'], kind: NoticeEvent['kind'] = 'shown'): JournalLine =>
  notice({ at: at(seconds), noticeId, kind, sessionId: 's1', ...(group ? { group } : {}) });
const now = new Date(T0 + 3600_000);

describe('delivery.false-unconfirmed', () => {
  it('finds a send flagged and then found in the transcript', () => {
    const found = falseUnconfirmed({ lines: [send(0, 'sent'), send(25, 'flagged'), send(40, 'confirmed')], now });
    expect(found).toEqual([expect.objectContaining({
      rule: 'delivery.false-unconfirmed', key: `s1|${at(0)}`, sessionId: 's1',
      facts: expect.objectContaining({ bang: true, proof: 'confirmed', flaggedAfterMs: 25_000, shownForMs: 15_000, runtimeId: 'codex' }),
    })]);
    expect(found[0]!.evidence.map((evidence) => evidence.ref)).toHaveLength(2);
  });

  it('finds one whose box was seen emptied after the paste, whenever', () => {
    expect(falseUnconfirmed({ lines: [send(0, 'sent'), send(2, 'pane_submitted'), send(25, 'flagged')], now })).toHaveLength(1);
  });

  it('leaves alone a flagged send nothing proves, and one confirmed in time', () => {
    expect(falseUnconfirmed({ lines: [send(0, 'sent'), send(25, 'flagged'), send(30, 'pane_held')], now })).toEqual([]);
    expect(falseUnconfirmed({ lines: [send(0, 'sent'), send(5, 'confirmed')], now })).toEqual([]);
  });
});

describe('delivery.false-cancelled', () => {
  // The 2026-12-14 16:52 「好」: Enter pressed for it, its user record written
  // (read as typed in the terminal), then taken as cancelled all the same.
  const sentAt = '2026-12-14T08:52:15.935Z';
  const good = { ...base, runtimeId: 'claude-code', text: '好', bang: false, slash: false };
  const lines = () => [
    sig({ ...good, type: 'send', stage: 'sent', at: sentAt, sentAt, tracked: true, midReply: true }),
    sig({ ...good, type: 'send', stage: 'resubmitted', at: '2026-12-14T08:52:27.909Z', sentAt }),
    sig({ ...good, type: 'send', stage: 'sent', at: '2026-12-14T08:52:32.000Z', sentAt: '2026-12-14T08:52:31.522Z', fromTerminal: true, tracked: true }),
    sig({ ...good, type: 'send', stage: 'cancelled', at: '2026-12-14T08:52:35.433Z', sentAt, cancel: { via: 'terminal', box: '好', recorded: true, resubmitted: true, cleared: false } }),
  ];

  it('finds a send taken as cancelled whose words the CLI recorded anyway', () => {
    expect(falseCancelled({ lines: lines(), now })).toEqual([expect.objectContaining({
      rule: 'delivery.false-cancelled', key: `s1|${sentAt}`, sessionId: 's1',
      facts: expect.objectContaining({ via: 'terminal', box: '好', resubmitted: true, cleared: false, chars: 1, recordedAfterMs: 15_587, recordedAfterResubmitMs: 3_613 }),
    })]);
    expect(falseCancelled({ lines: lines(), now })[0]!.evidence).toHaveLength(3);
  });

  it('leaves alone a cancel with no record of its words, or one of other words or long after', () => {
    expect(falseCancelled({ lines: lines().filter((one) => !(one.entry.kind === 'signal' && one.entry.signal.type === 'send' && one.entry.signal.fromTerminal)), now })).toEqual([]);
    const other = lines().map((one) => (one.entry.kind === 'signal' && one.entry.signal.type === 'send' && one.entry.signal.fromTerminal
      ? { ...one, entry: { kind: 'signal' as const, signal: { ...one.entry.signal, text: '不好' } } } : one));
    expect(falseCancelled({ lines: other, now })).toEqual([]);
    const late = lines().map((one) => (one.entry.kind === 'signal' && one.entry.signal.type === 'send' && one.entry.signal.fromTerminal
      ? { ...one, entry: { kind: 'signal' as const, signal: { ...one.entry.signal, at: '2026-12-14T09:00:00.000Z', sentAt: '2026-12-14T09:00:00.000Z' } } } : one));
    expect(falseCancelled({ lines: late, now })).toEqual([]);
  });
});

describe('respond.missing', () => {
  it('finds a question waited on past 60 s with the app reporting and no 要你回應 notice', () => {
    const lines = [interaction(0, 'question'), shown(10, 'chat.session.replying', 'session'), interaction(90, null)];
    expect(respondMissing({ lines, now })).toEqual([expect.objectContaining({
      rule: 'respond.missing', sessionId: 's1', key: `s1|interaction|${at(0)}`,
      facts: expect.objectContaining({ waitingOn: 'interaction', waitedMs: 90_000, stillWaiting: false, noticesReported: 1 }),
    })]);
  });

  it('is satisfied by a respond notice shown then, or shown before and still up', () => {
    expect(respondMissing({ lines: [interaction(0, 'question'), shown(5, 'chat.respond.question', 'respond'), interaction(90, null)], now })).toEqual([]);
    expect(respondMissing({ lines: [shown(-200, 'chat.respond.question', 'respond'), interaction(0, 'question'), shown(10, 'x.y', 'session'), interaction(90, null)], now })).toEqual([]);
    // Hidden before the wait began: not on screen.
    expect(respondMissing({ lines: [shown(-200, 'chat.respond.question', 'respond'), shown(-100, 'chat.respond.question', 'respond', 'hidden'), interaction(0, 'question'), shown(10, 'x.y', 'session'), interaction(90, null)], now })).toHaveLength(1);
  });

  it('judges nothing when no app reported for the session, nor a short wait', () => {
    expect(respondMissing({ lines: [interaction(0, 'question'), interaction(90, null)], now })).toEqual([]);
    expect(respondMissing({ lines: [interaction(0, 'question'), shown(10, 'x.y', 'session'), interaction(50, null)], now })).toEqual([]);
  });

  it('judges a launch screen too, and a wait still going once past the slack', () => {
    const launch = sig({ ...base, type: 'launch_screen', via: 'startup', at: at(0), kind: 'trust', screenId: 'trust-folder' });
    const found = respondMissing({ lines: [launch, shown(5, 'x.y', 'session')], now: new Date(T0 + 120_000) });
    expect(found).toEqual([expect.objectContaining({ facts: expect.objectContaining({ waitingOn: 'launch', stillWaiting: true, waitedMs: 90_000 }) })]);
    expect(respondMissing({ lines: [launch, shown(5, 'x.y', 'session')], now: new Date(T0 + 80_000) })).toEqual([]);
  });

  it('reads the turn state only, not a pane sample of the same screen', () => {
    const lines = [interaction(0, 'tool_permission', { sample: 'Allow?' }), shown(10, 'x.y', 'session')];
    expect(respondMissing({ lines, now })).toEqual([]);
  });
});

describe('screen.unrecognized', () => {
  it('finds each distinct screen once, digits and frame aside', () => {
    const lines = [
      interaction(0, 'tool_permission', { sample: '╭──╮\n│ Run 3 checks? │\n❯ 1. Yes' }),
      interaction(5, 'tool_permission', { sample: '╭──╮\n│ Run 12 checks? │\n  1. Yes' }),
      sig({ ...base, type: 'launch_screen', via: 'startup', at: at(9), kind: 'unlisted_menu', screenId: 'unlisted', sample: 'Pick a theme\n1. Dark' }),
    ];
    const found = unrecognizedScreens({ lines, now });
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ rule: 'screen.unrecognized', facts: { readAs: 'interaction', seen: 2, sessions: 1 } });
    expect(found[0]!.evidence[1]!.excerpt).toContain('Run 3 checks?');
    expect(found[1]).toMatchObject({ facts: { readAs: 'launch_screen:startup:unlisted_menu', seen: 1 } });
    expect(normalizedSample('❯ 1. Yes  (12s)')).toBe('0. yes (0s)');
  });
});

describe('notice.flicker', () => {
  it('finds a notice shown, hidden and shown again within 2 s each', () => {
    const lines = [shown(0, 'chat.delivery.unconfirmed'), shown(1, 'chat.delivery.unconfirmed', undefined, 'hidden'), shown(2.5, 'chat.delivery.unconfirmed')];
    expect(noticeFlicker({ lines, now })).toEqual([expect.objectContaining({
      rule: 'notice.flicker', sessionId: 's1', facts: { noticeId: 'chat.delivery.unconfirmed', changes: 2, withinMs: 2000 },
    })]);
  });

  it('leaves alone a notice that changes slower, or once', () => {
    expect(noticeFlicker({ lines: [shown(0, 'a.b'), shown(3, 'a.b', undefined, 'hidden'), shown(6, 'a.b')], now })).toEqual([]);
    expect(noticeFlicker({ lines: [shown(0, 'a.b'), shown(1, 'a.b', undefined, 'hidden')], now })).toEqual([]);
  });
});

describe('notice.unknown-id', () => {
  const catalog = (...ids: string[]): JournalLine => {
    line += 1;
    return { ref: `2026-12-14.ndjson:${line}`, entry: { kind: 'catalog', receivedAt: at(0), notices: ids.map((id) => ({ id, group: 'delivery' as const })) } };
  };

  it('judges nothing until the app sent its catalog', () => {
    expect(unknownNoticeIds({ lines: [shown(0, 'chat.nope')], now })).toEqual([]);
  });

  it('finds an id no catalog sent has, once, with the catalog as evidence', () => {
    const lines = [catalog('chat.known'), shown(0, 'chat.nope'), shown(1, 'chat.nope', undefined, 'hidden'), shown(2, 'chat.known')];
    const found = unknownNoticeIds({ lines, now });
    expect(found).toEqual([expect.objectContaining({ rule: 'notice.unknown-id', key: 'chat.nope', facts: { noticeId: 'chat.nope', group: null, catalogs: 1, catalogSize: 1 } })]);
    expect(found[0]!.evidence.map((one) => one.ref)).toEqual([lines[1]!.ref, lines[0]!.ref]);
    expect(noticeIdsSeen(lines)).toEqual(['chat.known', 'chat.nope']);
  });

  it('counts an id any catalog of the days has as known (two app versions at once)', () => {
    const lines = [catalog('chat.old'), catalog('chat.new'), shown(0, 'chat.old'), shown(1, 'chat.new')];
    expect(unknownNoticeIds({ lines, now })).toEqual([]);
  });
});

describe('notice.disputed', () => {
  it('keeps the session\'s last 10 minutes with a 「這則不對」, the dispute first', () => {
    const old = send(-700, 'sent', 'too old');
    const other = sig({ ...base, sessionId: 's2', type: 'send', stage: 'sent', at: at(-60), sentAt: at(-60), text: 'other session', bang: false, slash: false });
    const lines = [old, send(-300, 'sent', 'hello'), send(-275, 'flagged', 'hello'), other, shown(-270, 'chat.delivery.unconfirmed', 'delivery'),
      shown(0, 'chat.delivery.unconfirmed', 'delivery', 'disputed')];
    const found = disputedNotices({ lines, now });
    expect(found).toEqual([expect.objectContaining({
      rule: 'notice.disputed', key: `s1|chat.delivery.unconfirmed|${at(0)}`, sessionId: 's1',
      facts: { noticeId: 'chat.delivery.unconfirmed', group: 'delivery', conversationId: null, runtimeId: 'codex', lines: 3, kept: 3, windowMs: 600_000 },
    })]);
    expect(found[0]!.evidence.map((one) => one.ref)).toEqual([lines[5]!.ref, lines[1]!.ref, lines[2]!.ref, lines[4]!.ref]);
  });

  it('keeps at most 40 lines, the latest', () => {
    const many = Array.from({ length: 45 }, (_, n) => send(-450 + n * 10, 'sent', `m${n}`));
    const found = disputedNotices({ lines: [...many, shown(0, 'chat.x', undefined, 'disputed')], now });
    expect(found[0]!.facts).toMatchObject({ lines: 45, kept: 40 });
    expect(found[0]!.evidence[1]!.ref).toBe(many[5]!.ref);
  });
});

describe('runRules', () => {
  it('runs every rule and leaves out what was found before', () => {
    const lines = [send(0, 'sent'), send(25, 'flagged'), send(40, 'confirmed')];
    expect(runRules({ lines, now }).map((finding) => finding.rule)).toEqual(['delivery.false-unconfirmed']);
    expect(runRules({ lines, now }, new Set([`delivery.false-unconfirmed|s1|${at(0)}`]))).toEqual([]);
  });
});
