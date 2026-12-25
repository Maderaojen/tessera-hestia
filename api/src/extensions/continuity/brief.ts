import type { ContinuityHandoff } from '../../contract/continuity.js';
import type { RepoBranchState, RepoCommitSummary, RepoFileChange } from '../../contract/repo.js';
import type { Turn } from '../../contract/sessions.js';
import { prompt, type PromptKey } from '../../i18n/index.js';
import { change, cut, formatUpstreamLocations, LAST_REQUEST_MAX, quoteLines } from '../../i18n/brief-words.js';
import type { ModuleConversationPlaces } from '../../module-host/types.js';

// The app's own part of a handoff brief: what it knows without asking any
// LLM. Where things stand and where to pick up, quoted short, and where
// the conversation can be read for anything the brief doesn't say — never
// a copy of it (ADR 0023: `hestia conversation show` prints it when
// asked). It is the whole brief when the CLI being left couldn't write
// one, and follows its own otherwise. Its words are in
// i18n/prompts/continuity.json (written for the LLM, so Chinese only).

// The last reply is quoted from its end (where it stopped), this much of it.
export const LAST_REPLY_MAX = 2000;
const MAX_FILES = 60;
const MAX_COMMITS = 20;

export type LastTurnState = 'complete' | 'interrupted' | 'limit_hit' | 'none';

export type BriefInput = {
  handoff: Pick<ContinuityHandoff, 'trigger' | 'toLabel' | 'briefSource' | 'briefNote'>;
  fromLabel: string | null;
  cwd: string;
  now: Date;
  turns: readonly Turn[];
  lastTurn: LastTurnState;
  // The conversation being left, and where it can be read.
  upstream: { sessionId: string; conversationId: string; view: ModuleConversationPlaces };
  git: null | {
    branch: RepoBranchState;
    files: readonly RepoFileChange[];
    unpushed: readonly RepoCommitSummary[];
  };
};

const TRIGGERS: Record<ContinuityHandoff['trigger'], PromptKey> = {
  soft: 'continuity.handoff.trigger.soft',
  hard: 'continuity.handoff.trigger.hard',
  limit_hit: 'continuity.handoff.trigger.limitHit',
  manual: 'continuity.handoff.trigger.manual',
};

const LAST_TURN: Record<LastTurnState, PromptKey> = {
  complete: 'continuity.handoff.lastTurn.complete',
  interrupted: 'continuity.handoff.lastTurn.interrupted',
  limit_hit: 'continuity.handoff.lastTurn.limitHit',
  none: 'continuity.handoff.lastTurn.none',
};

function selfBriefLine(handoff: BriefInput['handoff']): string {
  if (handoff.briefSource === 'self') return prompt('continuity.handoff.brief.selfBriefYes');
  if (handoff.briefSource === 'incoming') return prompt('continuity.handoff.brief.selfBriefIncoming');
  return handoff.briefNote ? prompt('continuity.handoff.brief.selfBriefNoBecause', { note: handoff.briefNote }) : prompt('continuity.handoff.brief.selfBriefNo');
}

/** The brief: where things stand, where to pick up, and where to look for more. */
export function formatMechanicalBrief(input: BriefInput): string {
  const { handoff, turns, upstream } = input;
  const show = `hestia agent read ${upstream.sessionId} --conversation ${upstream.conversationId}`;
  // What a cut quote says, pointing at the turn it came from.
  const omitted = (turn: Turn) => prompt('continuity.handoff.brief.omitted', { show, turn: turn.index });
  const request = (turn: Turn, text: string) => quoteLines(cut(text, LAST_REQUEST_MAX, omitted(turn)));
  const first = turns[0];
  const last = turns.at(-1);
  const lines: string[] = [
    prompt('continuity.handoff.brief.heading'),
    '',
    prompt('continuity.handoff.brief.intro'),
    '',
    prompt('continuity.handoff.brief.status'),
    '',
    prompt('continuity.handoff.brief.reason', { reason: prompt(TRIGGERS[handoff.trigger]) }),
    prompt('continuity.handoff.brief.fromTo', { from: input.fromLabel ?? prompt('continuity.handoff.brief.unknown'), to: handoff.toLabel }),
    prompt('continuity.handoff.brief.time', { time: input.now.toISOString() }),
    prompt('continuity.handoff.brief.cwd', { cwd: input.cwd }),
    prompt('continuity.handoff.brief.turns', { count: turns.length, lastTurn: prompt(LAST_TURN[input.lastTurn]) }),
    selfBriefLine(handoff),
    prompt('continuity.handoff.brief.fullRecord'),
  ];
  if (upstream.view.recapFile) lines.push(prompt('continuity.handoff.brief.recap', { file: upstream.view.recapFile }));
  lines.push('');
  if (first) lines.push(prompt('continuity.handoff.brief.taskSource'), '', request(first, first.user.text), '');
  if (last) {
    lines.push(prompt('continuity.handoff.brief.pickUp'), '', prompt('continuity.handoff.brief.lastRequest', { turn: last.index }), '', request(last, last.user.text), '');
    for (const followUp of last.followUps ?? []) lines.push(prompt('continuity.handoff.brief.followUp'), '', request(last, followUp.text), '');
    lines.push(prompt('continuity.handoff.brief.checkFirst'), '');
    const interrupted = last.assistant.interrupted || input.lastTurn === 'interrupted';
    lines.push(prompt(interrupted ? 'continuity.handoff.brief.lastReplyInterrupted' : 'continuity.handoff.brief.lastReply', { turn: last.index }), '');
    const reply = last.assistant.text.trim();
    if (!reply) {
      lines.push(prompt('continuity.handoff.brief.noText'));
    } else if (reply.length > LAST_REPLY_MAX) {
      // Where it stopped is at the end: keep that, and say what was left out.
      lines.push(prompt('continuity.handoff.brief.replyTail', { max: LAST_REPLY_MAX, show, turn: last.index }), '', quoteLines(`…${reply.slice(-LAST_REPLY_MAX)}`));
    } else {
      lines.push(quoteLines(reply));
    }
    lines.push('');
  }
  lines.push(prompt('continuity.handoff.git.heading'), '');
  if (!input.git) {
    lines.push(prompt('continuity.handoff.git.none'));
  } else {
    const { branch, files, unpushed } = input.git;
    const where = branch.detached ? `detached HEAD ${branch.oid?.slice(0, 8) ?? ''}` : branch.head ?? prompt('continuity.handoff.git.noCommit');
    lines.push(branch.upstream
      ? prompt('continuity.handoff.git.branchUpstream', { where, upstream: branch.upstream, ahead: branch.ahead ?? '?', behind: branch.behind ?? '?' })
      : prompt('continuity.handoff.git.branch', { where }));
    lines.push('', prompt('continuity.handoff.git.uncommitted', { count: files.length }), '');
    if (files.length === 0) lines.push(prompt('continuity.handoff.git.nothing'));
    for (const file of files.slice(0, MAX_FILES)) lines.push(change(file));
    if (files.length > MAX_FILES) lines.push(prompt('continuity.handoff.git.moreFiles', { count: files.length - MAX_FILES }));
    lines.push('', prompt('continuity.handoff.git.unpushed', { count: unpushed.length }), '');
    if (unpushed.length === 0) lines.push(prompt('continuity.handoff.git.nothing'));
    for (const commit of unpushed.slice(0, MAX_COMMITS)) lines.push(`- \`${commit.sha.slice(0, 8)}\` ${commit.subject}`);
  }
  lines.push(...formatUpstreamLocations({
    command: prompt('continuity.handoff.brief.showCommand', { show }),
    view: upstream.view,
  }));
  lines.push('');
  return lines.join('\n');
}
