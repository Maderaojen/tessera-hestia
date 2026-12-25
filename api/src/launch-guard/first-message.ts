import type { LaunchGuard } from '../contract/launch-guard.js';
import type { LaunchScreenKind } from '../runtimes/launch-screen.js';
import { screenName } from '../runtimes/launch-screen-policy.js';
import type { StartupAnswer } from '../runtimes/startup-prompt-menu.js';
import { afterExit, beforeFirstMessage, confirmFirstDelivery, noticed, watchFirstTurn, type ScreenReading } from './decide.js';

// The launch guard's steps with their looks at the pane: what decide.ts
// decides, carried out through ports, so a caller only says what each
// outcome means to it. A module is handed all of them
// (ModuleHost.firstMessage; continuity's handoff); spawn/startup.ts, which
// answers the trust prompt too, shares the answering.

type Delivered = 'exact' | 'partial' | 'missing' | 'unknown';

export type FirstMessagePorts = {
  /** One look at the CLI's screen; null when it can't be read (launch-guard/screen.ts). */
  readScreen(sessionId: string): Promise<ScreenReading | null>;
  /** Answers a launch screen the way its catalog entry says (launch-guard/screen.ts). */
  answerScreen(sessionId: string, kind: LaunchScreenKind, choice: string): Promise<StartupAnswer>;
  /** Whether what was typed reached the CLI's transcript (services/app-send.ts). */
  checkDelivered(sessionId: string, text: string, since: string): Promise<Delivered>;
};

/**
 * Answers a launch screen on the user's behalf (decide.ts 'answer'). Not
 * confirmed, it is the user's: the screen's name and what it shows now, and
 * the guard saying they are told.
 */
export async function answerForUser(
  ports: Pick<FirstMessagePorts, 'readScreen' | 'answerScreen'>, sessionId: string,
  asked: { kind: LaunchScreenKind; choice: string }, guard: LaunchGuard, now: Date,
): Promise<{ answered: true } | { answered: false; screen: string; tail: string | null; guard: LaunchGuard }> {
  if (await ports.answerScreen(sessionId, asked.kind, asked.choice) === 'answered') return { answered: true };
  const tail = (await ports.readScreen(sessionId))?.tail ?? null;
  return { answered: false, screen: screenName(asked.kind), tail, guard: noticed(guard, tail, now) };
}

/** What a look before the first message came to. */
export type FirstLook =
  /** The CLI is at its own input box: type it. */
  | { do: 'send' }
  /** Not yet; look again. */
  | { do: 'wait' }
  /** A launch screen was answered for the user; look again. */
  | { do: 'answered' }
  /** Tell the user, with the screen's last lines; nothing is typed. */
  | { do: 'notice'; about: 'unknown_screen'; tail: string }
  /**
   * The same, about a screen with a name: theirs to answer (`needs_user`),
   * answered for them and still up (`answered_still`), or the answer
   * couldn't be confirmed (`answer_unsure`).
   */
  | { do: 'notice'; about: 'needs_user' | 'answered_still' | 'answer_unsure'; screen: string; tail: string | null };

export type FirstMessage = {
  /** Before it is typed: one look at the screen, a launch screen answered when it may be. The guard comes back updated, to be kept. */
  look(sessionId: string, guard: LaunchGuard, now: Date): Promise<{ look: FirstLook; guard: LaunchGuard }>;
  /** After it was typed: what the transcript shows of it, and what that means (decide.ts confirmFirstDelivery). */
  arrived(sessionId: string, text: string, sent: { sentAt: string; resent: number; now: Date }): Promise<{ delivered: Delivered; verdict: ReturnType<typeof confirmFirstDelivery> }>;
  /** Whether the CLI got through its first turn since it arrived (decide.ts watchFirstTurn). */
  firstTurn: typeof watchFirstTurn;
  /** The CLI quit before taking over: start it again, or the user's to look at (decide.ts afterExit). */
  afterExit(sessionId: string, guard: LaunchGuard): Promise<{ relaunch: boolean; tail: string | null }>;
};

export function createFirstMessage(ports: FirstMessagePorts): FirstMessage {
  return {
    async look(sessionId, before, now) {
      const { decision, guard } = beforeFirstMessage(await ports.readScreen(sessionId), before, now);
      if (decision.do === 'answer') {
        const answer = await answerForUser(ports, sessionId, decision, guard, now);
        if (answer.answered) return { look: { do: 'answered' }, guard };
        return { look: { do: 'notice', about: 'answer_unsure', screen: answer.screen, tail: answer.tail }, guard: answer.guard };
      }
      if (decision.do === 'notice' && decision.about !== 'unknown_screen') {
        return { look: { do: 'notice', about: decision.about, screen: screenName(decision.kind), tail: decision.tail }, guard };
      }
      return { look: decision, guard };
    },
    async arrived(sessionId, text, { sentAt, resent, now }) {
      const delivered = await ports.checkDelivered(sessionId, text, sentAt);
      return { delivered, verdict: confirmFirstDelivery({ delivered, sentAt, now, resent }) };
    },
    firstTurn: watchFirstTurn,
    async afterExit(sessionId, guard) {
      const { relaunch, tail } = afterExit(await ports.readScreen(sessionId), guard);
      return { relaunch, tail };
    },
  };
}
