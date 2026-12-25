import { TRANSCRIPT_CLOCK_SKEW_MS } from '../config.js';
import { openRereadRecord } from './reread-record.js';
import { dialogueFile, upsertTurn, upsertTurns } from '../dialogue/store.js';
import * as registry from '../registry/index.js';
import { segmentRuntime } from '../runtimes/resolve.js';
import type { LocalCommandEnd } from '../providers/types.js';
import type { ConversationSegment, ManagedSession, Turn } from '../records/types.js';
import { backUpArchives, backupDir, pruneBackups, restoreArchive } from '../dialogue/archive-backup.js';
import type { Binding } from './binding.js';
import { isBangCommand, sameText } from './delivery.js';

// Which parsed turns aren't stored yet. Anchored on the last stored turn's
// user timestamp whenever every timestamp involved is usable, not only on a
// count: a parser change that starts recognizing a turn it used to drop
// (an interrupted reply with no text — see claude.ts) shifts every later
// position by one, and a pure count would then re-import an already-stored
// turn as a duplicate. The count (with the runtime-recovery offset) stays
// the fallback, and the only option before anything is stored.
//
// A new turn's number comes after the last stored one (numberedAfter): the
// transcript's own positions can start lower again when the CLI drops its
// early turns from it (Agy 1.5.23 compacting a long conversation), and a
// repeated or lower number would pair two turns in the archive and the
// app's lists (docs/reference/cli-version-alignment.md, Agy).
export function selectNewTurns(parsed: Turn[], conversation: Pick<ConversationSegment, 'turns' | 'transcriptTurnOffset'>): Turn[] {
  const lastStoredAt = Date.parse(conversation.turns.at(-1)?.user.at ?? '');
  const parsedAt = parsed.map((turn) => Date.parse(turn.user.at ?? ''));
  const fresh = !Number.isNaN(lastStoredAt) && parsedAt.every((at) => !Number.isNaN(at))
    ? parsed.filter((_turn, i) => parsedAt[i]! > lastStoredAt)
    : parsed.slice((conversation.transcriptTurnOffset ?? 0) + conversation.turns.length);
  return numberedAfter(conversation.turns.at(-1)?.index ?? null, fresh);
}

// `turns` numbered so each comes after the one before (starting after
// `last`): a number that already does is kept, one that doesn't becomes the
// one before's plus one.
function numberedAfter(last: number | null, turns: readonly Turn[]): Turn[] {
  let previous = last;
  return turns.map((turn) => {
    const index = previous === null || turn.index > previous ? turn.index : previous + 1;
    previous = index;
    return index === turn.index ? turn : { ...turn, index };
  });
}

/**
 * Stored turns whose numbers went back or repeat (stored before
 * selectNewTurns numbered on from the last one), numbered on from the last
 * good one; null when they already go up.
 */
export function turnsInOrder(turns: readonly Turn[]): Turn[] | null {
  const renumbered = numberedAfter(null, turns);
  return renumbered.some((turn, i) => turn !== turns[i]) ? renumbered : null;
}

export type TurnChanges = { newTurns: Turn[]; grownLast: Turn | null };

// New turns (selectNewTurns) plus the one case where an already-stored turn
// has to change: the last stored turn, matched by its user message, whose
// reply has since grown. That happens when the CLI keeps replying without a
// new real user message in between — woken by something the parser skips
// (an isMeta injection such as a subagent's hand-back or a background-task
// notification), so the extra reply text lands on the previous turn — or
// when a turn was imported before its reply was fully written. Only growth
// that keeps every stored part counts (keepsEveryPart): usually the stored
// text as a prefix, but also parts the parser has since learned to read
// in between (2.1.304+ narration, see providers/claude.ts); anything else
// is left alone rather than rewriting history. A follow-up added to that
// turn (Turn.followUps) counts as growth too. The stored index is kept so
// the archive and the frontend's keys still line up.
export function diffTurns(parsed: Turn[], conversation: Pick<ConversationSegment, 'turns' | 'transcriptTurnOffset'>): TurnChanges {
  const newTurns = selectNewTurns(parsed, conversation);
  const last = conversation.turns.at(-1);
  const match = last?.user.at
    ? parsed.find((turn) => turn.user.at === last.user.at && turn.user.text === last.user.text)
    : undefined;
  const keepsReply = !!last && !!match && keepsEveryPart(last.assistant.text, match.assistant.text);
  const replyGrew = keepsReply && match.assistant.text.length > last.assistant.text.length;
  // The stop's marker can land after the partial reply was stored: the
  // text stays, the turn becomes interrupted. Conversely, if a transient
  // stop mark was stored before the CLI went on working, the transcript's
  // cleared flag takes it off again.
  const becameInterrupted = keepsReply && !!match.assistant.interrupted && !last.assistant.interrupted;
  const clearedInterrupted = keepsReply && !match.assistant.interrupted && !!last.assistant.interrupted;
  // A message sent mid-reply joins the turn as a follow-up, possibly after
  // the turn was first stored.
  const followUpsGrew = keepsReply && (match.followUps?.length ?? 0) > (last.followUps?.length ?? 0);
  return {
    newTurns,
    grownLast: replyGrew || followUpsGrew || becameInterrupted || clearedInterrupted
      ? {
        ...last,
        ...(match.followUps ? { followUps: match.followUps } : {}),
        assistant: {
          text: match.assistant.text,
          at: clearedInterrupted && !last.assistant.text ? match.assistant.at : (last.assistant.at ?? match.assistant.at),
          ...(match.assistant.endedAt ? { endedAt: match.assistant.endedAt } : {}),
          ...(match.assistant.interrupted ? { interrupted: true as const } : {}),
        },
      }
      : null,
  };
}

// Whether `parsed` holds every part of `stored` in order, only adding
// text. Parts are the paragraphs a reply is joined from; the last stored
// one may be cut short (stored while still being written).
export function keepsEveryPart(stored: string, parsed: string): boolean {
  if (parsed.startsWith(stored)) return true;
  let from = 0;
  for (const part of stored.split('\n\n')) {
    const at = parsed.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return true;
}

// Stored turns that a newer parse of the same transcript reads longer —
// text the parser used to skip (2.1.304+ narration), or a false interrupted
// flag cleared once the parser reads the turn as finished — kept only where
// every stored part is still there. Matched by the user message, so a shifted
// position never pairs two different turns; each keeps its stored index.
export function revisedTurns(parsed: Turn[], stored: Turn[]): Turn[] {
  return stored.flatMap((turn): Turn[] => {
    if (!turn.user.at) return [];
    const match = parsed.find((candidate) => candidate.user.at === turn.user.at && candidate.user.text === turn.user.text);
    if (!match) return [];
    const grew = match.assistant.text.length > turn.assistant.text.length;
    const clearedInterrupted = !!turn.assistant.interrupted && !match.assistant.interrupted;
    // A `!` command's output, which the parser used to skip.
    const shellOutput = !turn.user.shellOutput && match.user.shellOutput ? match.user.shellOutput : null;
    if (!grew && !clearedInterrupted) return shellOutput ? [{ ...turn, user: { ...turn.user, shellOutput } }] : [];
    if (!keepsEveryPart(turn.assistant.text, match.assistant.text)) return shellOutput ? [{ ...turn, user: { ...turn.user, shellOutput } }] : [];
    const endedAt = match.assistant.endedAt ?? turn.assistant.endedAt;
    return [{
      ...turn,
      ...(shellOutput ? { user: { ...turn.user, shellOutput } } : {}),
      assistant: {
        text: match.assistant.text,
        at: clearedInterrupted && !turn.assistant.text ? match.assistant.at : (turn.assistant.at ?? match.assistant.at),
        ...(endedAt ? { endedAt } : {}),
        ...(match.assistant.interrupted ? { interrupted: true as const } : {}),
      },
    }];
  });
}

// Whether the turn the latest send started (or joined, as a follow-up) is
// in the transcript, counting these changes: a new turn, or the last turn
// holding a message from at or after that send. A turn still being written
// is stored as it goes, so "something new arrived" can't tell an earlier
// turn growing from the awaited one.
export function awaitedTurnLanded(conversation: Pick<ConversationSegment, 'turns' | 'lastUserMessageAt'>, changes: TurnChanges): boolean {
  if (changes.newTurns.length > 0) return true;
  const sentAt = Date.parse(conversation.lastUserMessageAt ?? '');
  const last = changes.grownLast ?? conversation.turns.at(-1);
  if (!last) return false;
  const times = [last.user.at, ...(last.followUps ?? []).map((followUp) => followUp.at)]
    .map((at) => Date.parse(at ?? '')).filter((at) => !Number.isNaN(at));
  // Without a send time, or a transcript without usable times, there's no
  // telling it's an earlier turn; don't hold a finished reply open on that.
  if (Number.isNaN(sentAt) || times.length === 0) return true;
  return times.some((at) => at >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS);
}

// Whether the latest send is known to be still on its way, so a reply
// landing now is the one before it, not its own: the CLI holds it in its
// queue (TranscriptAdapter.parseQueuedPrompts; a message sent while a reply
// was being written), or its message is written with no reply yet. Only
// positive evidence counts — a send the transcript shows nothing of is left
// to the delivery check, so a lost one never keeps the turn open for good.
export async function awaitedSendStillComing(binding: Binding): Promise<boolean> {
  const { adapter, file, conversation } = binding;
  const sentAt = Date.parse(conversation.lastUserMessageAt ?? '');
  const text = conversation.lastUserMessageText;
  if (Number.isNaN(sentAt) || !text) return false;
  const since = (at: string | null) => at !== null && Date.parse(at) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS;
  const queued = await adapter.parseQueuedPrompts?.(file) ?? [];
  // A `!` command is queued as what followed the `!` (providers/claude-bash.ts).
  const queuedAs = isBangCommand(text) ? text.trim().slice(1) : text;
  if (queued.some((entry) => since(entry.at) && sameText(entry.text, queuedAs))) return true;
  const last = (await adapter.parseMessages(file)).at(-1);
  return last?.role === 'user' && since(last.ts);
}

// Whether the message the turn is waiting on was never anyone's: the CLI's
// own compaction summary (TranscriptAdapter.parseCompactionSummaryTimes),
// which a Hestia that read it as a message recorded as sent from the
// terminal, at its exact transcript time. No reply comes to it, so without
// this the turn would stay open (and later look stuck) for good; checked on
// every settle, so such a turn ends with no migration.
export function awaitedWasCompactionSummary(conversation: Pick<ConversationSegment, 'lastUserMessageAt'>, summaryTimes: readonly string[]): boolean {
  return !!conversation.lastUserMessageAt && summaryTimes.includes(conversation.lastUserMessageAt);
}

const SLASH_COMMAND = /^(\/[\w:.-]+)(?:\s|$)/;

/** "/x" when the message the turn is waiting on is a slash command, else null. */
export function awaitedSlashCommand(conversation: Pick<ConversationSegment, 'lastUserMessageText'>): string | null {
  return SLASH_COMMAND.exec(conversation.lastUserMessageText?.trim() ?? '')?.[1] ?? null;
}

// Whether the message the turn is waiting on was a slash command the CLI ran
// itself and has finished (TranscriptAdapter.parseLocalCommandEnds): no reply
// comes to one (/context, /compact …), so the turn is over with it rather
// than left open until the stuck hint shows. One the transcript doesn't name
// counts by its time alone. A command that prompts the model has no end
// here: its turn waits for the reply like any message.
export function awaitedLocalCommandEnded(
  conversation: Pick<ConversationSegment, 'lastUserMessageAt' | 'lastUserMessageText'>,
  ends: readonly LocalCommandEnd[],
): boolean {
  const command = awaitedSlashCommand(conversation);
  const sentAt = Date.parse(conversation.lastUserMessageAt ?? '');
  if (!command || Number.isNaN(sentAt)) return false;
  return ends.some((end) => (end.command === null || end.command === command)
    && Date.parse(end.at) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS);
}

/** Whether the CLI started a turn at or after the awaited send (TranscriptAdapter.parseTurnStarts). */
export function turnStartedSinceSend(conversation: Pick<ConversationSegment, 'lastUserMessageAt'>, turnStarts: readonly string[]): boolean {
  const sentAt = Date.parse(conversation.lastUserMessageAt ?? '');
  if (Number.isNaN(sentAt)) return true;
  return turnStarts.some((at) => Date.parse(at) >= sentAt - TRANSCRIPT_CLOCK_SKEW_MS);
}

export function hasTurnChanges(changes: TurnChanges): boolean {
  return changes.newTurns.length > 0 || changes.grownLast !== null;
}

// The one place turns get stored: the dialogue archive first, then the
// registry (which publishes the SSE update the chat view reloads on).
export async function commitTurns(
  session: ManagedSession,
  conversation: ConversationSegment,
  changes: TurnChanges,
  sessionPatch: Partial<Omit<ManagedSession, 'conversations'>> = {},
): Promise<ManagedSession | undefined> {
  const { newTurns, grownLast } = changes;
  if (grownLast) await upsertTurn(session, conversation, grownLast);
  for (const turn of newTurns) {
    await upsertTurn(session, conversation, turn);
  }
  const stored = grownLast ? [...conversation.turns.slice(0, -1), grownLast] : conversation.turns;
  return registry.updateConversation(session.id, conversation.id, {
    turns: [...stored, ...newTurns],
    transcriptError: null,
  }, sessionPatch);
}

// Parses the bound transcript and works out what changed against what's
// stored. Every import path (waiting, ready, after a stop) goes through
// this; they differ only in *when* they call it and what status they set
// afterwards.
export async function readTurnChanges(binding: Binding): Promise<TurnChanges> {
  return diffTurns(await binding.adapter.parseTurns(binding.file), binding.conversation);
}

// Once at startup, before polling (after migrateTurnNumbers, so every
// stored number is unique): every stored conversation re-read with the
// current parser (revisedTurns), archive first, then the registry. A
// transcript that is gone or unreadable is skipped.
//
// Not a one-time migration: it is needed again whenever the parser comes
// to read more. A transcript this very parser has read, unchanged since, is
// left alone (reread-record.ts): read again at every start, all of them
// (1.3 GB on dev) took 3 of the 3.5 s a restart kept the apps waiting and
// grew the heap for good (2026-12-25, docs/internal/watch-list.md W57). Before anything is rewritten, the archives about to change
// are copied to STATE_DIR/backups/turn-revisions-<time>/ (archive-backup.ts);
// nothing is rewritten unless the whole copy is in place, and with nothing
// to revise no backup is made. A conversation whose rewrite fails gets its
// archive back from the copy (the registry write is the last step, so it
// still holds the turns as they were) and is tried again at the next start.
// registry.json isn't copied: it is the live store, written all the time
// and replaced whole on each write, and only this conversation's turns
// change in it, from the same rows the archive holds.
export const TURN_REVISIONS_BACKUP_LABEL = 'turn-revisions';
// A backup is made only on a start where the parser reads some stored turn
// longer — after a parser change, not every start. Five spans the last few
// such changes, time to notice one that read wrong, while bounding the
// disk a start that keeps revising could fill.
export const TURN_REVISION_BACKUPS_KEPT = 5;

export type TurnRevisions = { turns: number; conversations: number; failed: number; backup: string | null };

export async function backfillRevisedTurns(now: () => Date = () => new Date()): Promise<TurnRevisions> {
  const work: { session: ManagedSession; conversation: ConversationSegment; changed: Turn[] }[] = [];
  const read = await openRereadRecord();
  for (const session of await registry.listAllSessions()) {
    for (const conversation of session.conversations ?? []) {
      const file = conversation.transcript.state === 'resolved' ? conversation.transcript.file : null;
      const adapter = file && conversation.turns.length > 0 ? segmentRuntime(conversation) : undefined;
      if (!file || !adapter) continue;
      if (await read.has(conversation.id, file)) continue;
      const parsed = await adapter.parseTurns(file).catch(() => null);
      if (!parsed) {
        read.forget(conversation.id);
        continue;
      }
      const changed = revisedTurns(parsed, conversation.turns);
      if (changed.length > 0) work.push({ session, conversation, changed });
    }
  }
  // Those to rewrite count as read only once they are: one that fails is read again at the next start.
  for (const { conversation } of work) read.forget(conversation.id);
  await read.save();
  if (work.length === 0) return { turns: 0, conversations: 0, failed: 0, backup: null };
  const backup = backupDir(TURN_REVISIONS_BACKUP_LABEL, now());
  try {
    await backUpArchives(backup, work.map(({ session, conversation }) => dialogueFile(session, conversation)));
  } catch (err) {
    console.error(`[turns] turn_revision_backup_failed: nothing rewritten, tried again at the next start backup=${backup}`, err);
    return { turns: 0, conversations: 0, failed: work.length, backup };
  }
  await pruneBackups(TURN_REVISIONS_BACKUP_LABEL, TURN_REVISION_BACKUPS_KEPT)
    .catch((err: unknown) => console.warn('[turns] turn_revision_prune_failed: older backups left in place', err));
  let turns = 0;
  let failed = 0;
  for (const { session, conversation, changed } of work) {
    try {
      await upsertTurns(session, conversation, changed);
      const byIndex = new Map(changed.map((turn) => [turn.index, turn]));
      await registry.updateConversation(session.id, conversation.id, {
        turns: conversation.turns.map((turn) => byIndex.get(turn.index) ?? turn),
      });
      turns += changed.length;
    } catch (err) {
      failed += 1;
      // The archive may already be rewritten when the registry write fails.
      const restored = await restoreArchive(backup, dialogueFile(session, conversation)).catch(() => false);
      console.error(`[turns] turn_revision_failed session=${session.id} conversation=${conversation.id} archive_restored=${restored} backup=${backup}`, err);
    }
  }
  return { turns, conversations: work.length - failed, failed, backup };
}
