import { createHash } from 'node:crypto';
import type { NoticeEvent, NoticeEvidence, NoticeFinding, NoticeRuleId } from '../../contract/noticeLog.js';
import type { ModuleSignal } from '../../module-host/types.js';
import type { JournalLine } from './journal.js';
import { NOTICE_LOG_TUNING, type NoticeLogTuning } from './tuning.js';

// The reconcile rules: each one deterministic
// and cheap, over a stretch of the journal, with its fixed id
// (contract/noticeLog.ts NOTICE_RULE_IDS). A finding's `key` names what it
// found, so a later pass over the same lines finds nothing new.

export type RuleInput = {
  lines: readonly JournalLine[];
  now: Date;
  tuning?: NoticeLogTuning;
};

type Found = Omit<NoticeFinding, 'foundAt'>;
type SignalLine = { ref: string; signal: ModuleSignal };
type NoticeLine = { ref: string; event: NoticeEvent };

const time = (iso: string): number => Date.parse(iso);

function excerpt(value: unknown, tuning: NoticeLogTuning): string {
  const text = JSON.stringify(value);
  return text.length > tuning.excerptChars ? `${text.slice(0, tuning.excerptChars - 1)}…` : text;
}

function evidence(ref: string, at: string, value: unknown, tuning: NoticeLogTuning): NoticeEvidence {
  return { ref, at, excerpt: excerpt(value, tuning) };
}

function signalsOf(lines: readonly JournalLine[]): SignalLine[] {
  return lines.flatMap((line) => (line.entry.kind === 'signal' ? [{ ref: line.ref, signal: line.entry.signal }] : []))
    .sort((a, b) => time(a.signal.at) - time(b.signal.at));
}

function noticesOf(lines: readonly JournalLine[]): NoticeLine[] {
  return lines.flatMap((line) => (line.entry.kind === 'notice' ? [{ ref: line.ref, event: line.entry.event }] : []))
    .filter((line) => Number.isFinite(time(line.event.at)))
    .sort((a, b) => time(a.event.at) - time(b.event.at));
}

/**
 * delivery.false-unconfirmed: a send shown as possibly undelivered that
 * the CLI had in fact: its text found in the transcript afterwards, its
 * turn seen starting, or (after a paste) the input box seen emptied.
 */
export function falseUnconfirmed(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const bySend = new Map<string, SignalLine[]>();
  for (const line of signalsOf(input.lines)) {
    if (line.signal.type !== 'send') continue;
    const key = `${line.signal.sessionId}|${line.signal.sentAt}`;
    bySend.set(key, [...(bySend.get(key) ?? []), line]);
  }
  const found: Found[] = [];
  for (const [key, lines] of bySend) {
    const flagged = lines.find((line) => line.signal.type === 'send' && line.signal.stage === 'flagged');
    if (!flagged) continue;
    const proof = lines.find((line) => line.signal.type === 'send' && (
      ((line.signal.stage === 'confirmed' || line.signal.stage === 'received') && time(line.signal.at) >= time(flagged.signal.at))
      || line.signal.stage === 'pane_submitted'));
    if (!proof || proof.signal.type !== 'send' || flagged.signal.type !== 'send') continue;
    const send = flagged.signal;
    found.push({
      rule: 'delivery.false-unconfirmed', key, sessionId: send.sessionId,
      facts: {
        runtimeId: send.runtimeId ?? lines.find((line) => line.signal.runtimeId)?.signal.runtimeId ?? null,
        bang: send.bang, slash: send.slash, midReply: !!send.midReply, unrecordedBang: !!send.unrecordedBang,
        proof: proof.signal.stage, flaggedAfterMs: time(send.at) - time(send.sentAt), shownForMs: Math.max(0, time(proof.signal.at) - time(send.at)),
      },
      evidence: [flagged, proof].map((line) => evidence(line.ref, line.signal.at, line.signal, tuning)),
    });
  }
  return found;
}

/**
 * delivery.false-cancelled: a send taken as cancelled (「回覆開始前就停止了」)
 * whose words the CLI recorded as a message of the conversation anyway —
 * the user record the core reads as typed in the terminal (`sent` with
 * `fromTerminal`), same session and text, from the send on to
 * cancelProofMs after the cancel. Facts: what the take-back check read
 * (its path, the box text, whether Enter had been pressed for it, whether
 * the box could be emptied).
 */
export function falseCancelled(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const signals = signalsOf(input.lines);
  const found: Found[] = [];
  for (const line of signals) {
    const cancel = line.signal;
    if (cancel.type !== 'send' || cancel.stage !== 'cancelled') continue;
    const from = time(cancel.sentAt);
    const to = time(cancel.at) + tuning.cancelProofMs;
    const proof = signals.find((other) => other.signal.type === 'send' && other.signal.stage === 'sent' && !!other.signal.fromTerminal
      && other.signal.sessionId === cancel.sessionId && other.signal.sentAt !== cancel.sentAt
      && other.signal.text.trim() === cancel.text.trim() && time(other.signal.at) >= from && time(other.signal.at) <= to);
    if (!proof || proof.signal.type !== 'send') continue;
    const resubmit = signals.find((other) => other.signal.type === 'send' && other.signal.stage === 'resubmitted'
      && other.signal.sessionId === cancel.sessionId && other.signal.sentAt === cancel.sentAt);
    found.push({
      rule: 'delivery.false-cancelled', key: `${cancel.sessionId}|${cancel.sentAt}`, sessionId: cancel.sessionId,
      facts: {
        runtimeId: cancel.runtimeId ?? null, chars: cancel.text.trim().length, bang: cancel.bang, slash: cancel.slash,
        via: cancel.cancel?.via ?? null, box: cancel.cancel?.box ?? null, recorded: cancel.cancel?.recorded ?? null,
        resubmitted: cancel.cancel?.resubmitted ?? !!resubmit, cleared: cancel.cancel?.cleared ?? null,
        recordedAfterMs: time(proof.signal.sentAt) - from,
        recordedAfterResubmitMs: resubmit ? time(proof.signal.sentAt) - time(resubmit.signal.at) : null,
      },
      evidence: [line, ...(resubmit ? [resubmit] : []), proof].map((one) => evidence(one.ref, one.signal.at, one.signal, tuning)),
    });
  }
  return found;
}

type Span = { kind: 'interaction' | 'launch'; what: string; start: SignalLine; end: SignalLine | null };

// When the CLI waited on something, per session: a turn's question or
// permission (the state the core keeps, not a pane's sample) and a launch
// screen the session's startup prompt shows.
function waitSpans(signals: readonly SignalLine[]): Map<string, Span[]> {
  const spans = new Map<string, Span[]>();
  const open = new Map<string, Span>();
  for (const line of signals) {
    const { signal } = line;
    let slot: string;
    let what: string | null;
    let kind: Span['kind'];
    if (signal.type === 'interaction' && signal.sample === undefined) {
      slot = `${signal.sessionId}|interaction`; kind = 'interaction';
      what = signal.kind === null ? null : `${signal.kind}${signal.unrecognized ? ':unrecognized' : ''}|${signal.promptId}`;
    } else if (signal.type === 'launch_screen' && signal.via === 'startup') {
      slot = `${signal.sessionId}|launch`; kind = 'launch';
      what = signal.kind === null ? null : `${signal.kind}|${signal.screenId}`;
    } else continue;
    const current = open.get(slot);
    if (current && current.what === what) continue;
    if (current) { current.end = line; open.delete(slot); }
    if (what !== null) {
      const span: Span = { kind, what, start: line, end: null };
      open.set(slot, span);
      spans.set(signal.sessionId, [...(spans.get(signal.sessionId) ?? []), span]);
    }
  }
  return spans;
}

/**
 * respond.missing: the CLI sat on a question, a permission or a launch
 * screen longer than respondAfterMs, the app was reporting that session's
 * notices meanwhile, and none of group `respond` was on screen. A session
 * no app reported for then is not judged; a wait still going is judged
 * once it is past the threshold and the reports' slack.
 */
export function respondMissing(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const notices = noticesOf(input.lines);
  const found: Found[] = [];
  for (const [sessionId, spans] of waitSpans(signalsOf(input.lines))) {
    const own = notices.filter((line) => line.event.sessionId === sessionId);
    for (const span of spans) {
      const start = time(span.start.signal.at);
      const end = span.end ? time(span.end.signal.at) : input.now.getTime() - tuning.clockSlackMs;
      if (end - start <= tuning.respondAfterMs) continue;
      const from = start - tuning.clockSlackMs;
      const to = end + tuning.clockSlackMs;
      const reported = own.filter((line) => time(line.event.at) >= from && time(line.event.at) <= to);
      if (!reported.length) continue;
      if (respondShown(own, from, to)) continue;
      found.push({
        rule: 'respond.missing', key: `${sessionId}|${span.kind}|${span.start.signal.at}`, sessionId,
        facts: {
          waitingOn: span.kind, what: span.what, waitedMs: end - start, stillWaiting: !span.end,
          runtimeId: span.start.signal.runtimeId ?? null, noticesReported: reported.length,
        },
        evidence: [
          evidence(span.start.ref, span.start.signal.at, span.start.signal, tuning),
          ...(span.end ? [evidence(span.end.ref, span.end.signal.at, span.end.signal, tuning)] : []),
          ...reported.slice(0, 3).map((line) => evidence(line.ref, line.event.at, line.event, tuning)),
        ],
      });
    }
  }
  return found;
}

// Whether a notice of group `respond` was on screen at some time in [from, to]:
// shown then, or shown before and not hidden until then.
function respondShown(notices: readonly NoticeLine[], from: number, to: number): boolean {
  const shownSince = new Map<string, number>();
  for (const line of notices) {
    const at = time(line.event.at);
    if (at > to) break;
    if (line.event.group !== 'respond') continue;
    if (line.event.kind === 'shown') {
      if (at >= from) return true;
      shownSince.set(line.event.noticeId, at);
    } else if (line.event.kind === 'hidden') {
      shownSince.delete(line.event.noticeId);
    }
  }
  return shownSince.size > 0;
}

/** A screen's text as compared for being the same screen: no cursor, frame or digits, spaces folded. */
export function normalizedSample(sample: string): string {
  return sample.toLowerCase().replace(/[❯›>─━│┃╭╮╰╯┌┐└┘├┤┬┴┼]/g, ' ').replace(/\d+/g, '0').replace(/\s+/g, ' ').trim();
}

/**
 * screen.unrecognized: a screen no reading knew (a turn's unrecognized
 * prompt, a launch menu no catalog lists, a launch screen unknown for
 * long), one finding per distinct screen (its normalized text).
 */
export function unrecognizedScreens(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const byScreen = new Map<string, SignalLine[]>();
  for (const line of signalsOf(input.lines)) {
    const { signal } = line;
    if (signal.type !== 'interaction' && signal.type !== 'launch_screen') continue;
    if (signal.sample === undefined) continue;
    const key = createHash('sha256').update(normalizedSample(signal.sample)).digest('hex').slice(0, 16);
    byScreen.set(key, [...(byScreen.get(key) ?? []), line]);
  }
  return [...byScreen].map(([key, lines]) => {
    const first = lines[0]!.signal;
    const sample = first.type === 'interaction' || first.type === 'launch_screen' ? first.sample ?? '' : '';
    const sessions = new Set(lines.map((line) => line.signal.sessionId));
    return {
      rule: 'screen.unrecognized' as const, key, sessionId: first.sessionId,
      facts: {
        readAs: first.type === 'launch_screen' ? `launch_screen:${first.via}:${first.kind}` : 'interaction',
        runtimeId: first.runtimeId ?? null, seen: lines.length, sessions: sessions.size,
      },
      evidence: [evidence(lines[0]!.ref, first.at, { ...first, sample: undefined }, tuning), { ref: lines[0]!.ref, at: first.at, excerpt: sample }],
    };
  });
}

/**
 * notice.flicker: the same notice shown and hidden again within flickerMs,
 * flickerChanges times in a row or more; one finding per notice, session
 * and hour.
 */
export function noticeFlicker(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const byNotice = new Map<string, NoticeLine[]>();
  for (const line of noticesOf(input.lines)) {
    if (line.event.kind !== 'shown' && line.event.kind !== 'hidden') continue;
    const key = `${line.event.sessionId}|${line.event.noticeId}`;
    byNotice.set(key, [...(byNotice.get(key) ?? []), line]);
  }
  const found = new Map<string, Found>();
  for (const [key, lines] of byNotice) {
    let run: NoticeLine[] = [];
    const settle = () => {
      if (run.length - 1 >= tuning.flickerChanges) {
        const first = run[0]!;
        const findingKey = `${key}|${first.event.at.slice(0, 13)}`;
        const prior = found.get(findingKey);
        const changes = run.length - 1 + (prior ? Number(prior.facts.changes) : 0);
        found.set(findingKey, {
          rule: 'notice.flicker', key: findingKey, sessionId: first.event.sessionId,
          facts: { noticeId: first.event.noticeId, changes, withinMs: tuning.flickerMs },
          evidence: prior?.evidence ?? run.slice(0, 4).map((line) => evidence(line.ref, line.event.at, line.event, tuning)),
        });
      }
      run = [];
    };
    for (const line of lines) {
      const previous = run.at(-1);
      if (previous && previous.event.kind !== line.event.kind && time(line.event.at) - time(previous.event.at) <= tuning.flickerMs) {
        run.push(line);
        continue;
      }
      settle();
      run = [line];
    }
    settle();
  }
  return [...found.values()];
}

/**
 * notice.unknown-id: a notice event whose id the app's catalog doesn't
 * have — the catalogs the app sent in these lines (journal entries
 * `catalog`, NoticeEventsRequest.catalog), every id any of them has
 * counting as known. No catalog in the lines: nothing is judged (an app
 * from before the catalog was sent). One finding per id.
 */
export function unknownNoticeIds(input: RuleInput): Found[] {
  const catalogs = input.lines.flatMap((line) => (line.entry.kind === 'catalog' ? [{ ref: line.ref, at: line.entry.receivedAt, notices: line.entry.notices }] : []));
  if (!catalogs.length) return [];
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const known = new Set(catalogs.flatMap((catalog) => catalog.notices.map((notice) => notice.id)));
  const latest = catalogs.at(-1)!;
  const firsts = new Map<string, NoticeLine>();
  for (const line of noticesOf(input.lines)) if (!known.has(line.event.noticeId) && !firsts.has(line.event.noticeId)) firsts.set(line.event.noticeId, line);
  return [...firsts.values()].map((line) => ({
    rule: 'notice.unknown-id' as const, key: line.event.noticeId, sessionId: line.event.sessionId,
    facts: { noticeId: line.event.noticeId, group: line.event.group ?? null, catalogs: catalogs.length, catalogSize: latest.notices.length },
    evidence: [
      evidence(line.ref, line.event.at, line.event, tuning),
      evidence(latest.ref, latest.at, { catalog: latest.notices.length }, tuning),
    ],
  }));
}

/**
 * notice.disputed: the person pressed 「這則不對」 on a notice (event kind
 * `disputed`). What the journal had of that session from disputeWindowMs
 * before to clockSlackMs after — the core's signals and the app's notice
 * events, the latest disputeLines of them — is kept as the finding's
 * evidence (the dispute first), so the case is there without anyone
 * describing it. One finding per dispute: session, notice and time.
 */
export function disputedNotices(input: RuleInput): Found[] {
  const tuning = input.tuning ?? NOTICE_LOG_TUNING;
  const signals = signalsOf(input.lines);
  const notices = noticesOf(input.lines);
  return notices.filter((line) => line.event.kind === 'disputed').map((dispute) => {
    const { sessionId, noticeId } = dispute.event;
    const at = time(dispute.event.at);
    const from = at - tuning.disputeWindowMs;
    const to = at + tuning.clockSlackMs;
    const within = (iso: string) => time(iso) >= from && time(iso) <= to;
    const around = [
      ...signals.filter((line) => line.signal.sessionId === sessionId && within(line.signal.at)).map((line) => ({ ref: line.ref, at: line.signal.at, value: line.signal as unknown })),
      ...notices.filter((line) => line !== dispute && line.event.sessionId === sessionId && within(line.event.at)).map((line) => ({ ref: line.ref, at: line.event.at, value: line.event as unknown })),
    ].sort((a, b) => time(a.at) - time(b.at));
    const kept = around.slice(-tuning.disputeLines);
    const runtimeId = [...signals].reverse().find((line) => line.signal.sessionId === sessionId && line.signal.runtimeId && time(line.signal.at) <= to)?.signal.runtimeId ?? null;
    return {
      rule: 'notice.disputed' as const, key: `${sessionId}|${noticeId}|${dispute.event.at}`, sessionId,
      facts: {
        noticeId, group: dispute.event.group ?? null, conversationId: dispute.event.conversationId ?? null, runtimeId,
        lines: around.length, kept: kept.length, windowMs: tuning.disputeWindowMs,
      },
      evidence: [evidence(dispute.ref, dispute.event.at, dispute.event, tuning), ...kept.map((one) => evidence(one.ref, one.at, one.value, tuning))],
    };
  });
}

/** Every notice id the app reported in these lines, sorted. */
export function noticeIdsSeen(lines: readonly JournalLine[]): string[] {
  return [...new Set(noticesOf(lines).map((line) => line.event.noticeId))].sort();
}

export const NOTICE_RULES: Readonly<Record<NoticeRuleId, (input: RuleInput) => Found[]>> = {
  'delivery.false-unconfirmed': falseUnconfirmed,
  'respond.missing': respondMissing,
  'screen.unrecognized': unrecognizedScreens,
  'notice.flicker': noticeFlicker,
  'notice.unknown-id': unknownNoticeIds,
  'delivery.false-cancelled': falseCancelled,
  'notice.disputed': disputedNotices,
};

/** Every rule over the lines; what `seen` (rule|key) already holds left out. */
export function runRules(input: RuleInput, seen: ReadonlySet<string> = new Set()): NoticeFinding[] {
  const foundAt = input.now.toISOString();
  const findings: NoticeFinding[] = [];
  for (const rule of Object.values(NOTICE_RULES)) {
    for (const finding of rule(input)) {
      if (seen.has(`${finding.rule}|${finding.key}`)) continue;
      findings.push({ ...finding, foundAt });
    }
  }
  return findings;
}
