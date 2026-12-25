import * as registry from '../registry/index.js';
import { recordedRuntime, startingRuntime } from '../runtimes/resolve.js';
import { sendRuntimeText } from '../sync/input.js';
import { answerInteraction, type AnswerOutcome } from '../sync/interaction.js';
import { captureAtBottom } from '../sync/paneScroll.js';
import { refreshPendingInteraction } from '../sync/pendingInteraction.js';
import { answerStartupPrompt, refreshStartupPrompt } from '../sync/startupPrompt.js';
import { noteControlKey } from '../sync/tracker.js';
import * as multiplexer from '../multiplexer/index.js';
import { screenChoices } from '../runtimes/launch-screen.js';
import { findActiveConversation, type ConversationSegment, type ManagedSession } from '../records/types.js';

// Answering what the running CLI asks on its screen (routes/messages.ts):
// a start-up prompt (a folder's trust), a confirmation or a question, and a
// plain key or text typed into the pane. The pane work, the one-at-a-time
// lock and the re-reads afterwards are here; the route only maps outcomes
// to HTTP.

export { CONTROL_KEYS } from '../contract/sessions.js';
export type ControlKey = Parameters<typeof multiplexer.sendKey>[1];

/** A session and its active conversation, or null when either is missing. */
export async function sessionWithActiveConversation(sessionId: string): Promise<{ session: ManagedSession; conversation: ConversationSegment } | null> {
  const session = await registry.getSession(sessionId);
  const conversation = session && findActiveConversation(session);
  return session && conversation ? { session, conversation } : null;
}

export type StartupPromptAnswer =
  | { kind: 'not_found' }
  | { kind: 'unavailable' }
  | { kind: 'unsure' }
  | { kind: 'answered'; session: ManagedSession };

/**
 * Answers a recognized start-up prompt (e.g. Agy's workspace trust). The
 * option is selected by re-reading the pane after every key, and confirmed
 * only once it is positively under the cursor (sync/startupPrompt.ts).
 */
export async function answerSessionStartupPrompt(sessionId: string, choice: string): Promise<StartupPromptAnswer> {
  const session = await registry.getSession(sessionId);
  // A CLI on its way up in this session (a continued conversation's) may be
  // the one asking; else the one running.
  const starting = session && startingRuntime(session);
  const conversation = session && findActiveConversation(session);
  if (!session || (!starting && !conversation)) return { kind: 'not_found' };
  const runtime = starting ?? recordedRuntime(session, conversation);
  if (!runtime || (!starting && session.status !== 'ready')) return { kind: 'unavailable' };
  // The screen on the pane now, and only an answer the app may give it
  // (an older app answering trust on a sign-in screen is turned away).
  const shown = await refreshStartupPrompt(session, runtime).catch(() => null);
  if (!shown || !screenChoices(runtime, shown).includes(choice)) return { kind: 'unavailable' };
  let answer;
  try {
    answer = await answerStartupPrompt(session.tmuxName, runtime, shown.kind, choice);
  } catch {
    answer = 'unsure' as const;
  }
  // Whatever happened, the next read decides whether the screen is gone.
  const refreshed = (await registry.getSession(session.id)) ?? session;
  if (answer !== 'unsure') await refreshStartupPrompt(refreshed, runtime).catch(() => null);
  const latest = (await registry.getSession(session.id)) ?? refreshed;
  return answer === 'unsure' ? { kind: 'unsure' } : { kind: 'answered', session: latest };
}

// Time for the CLI to move on after an answer, before it is read again.
const INTERACTION_REDRAW_MS = 400;
// One answer at a time per session: a second one while the first is still
// at the pane is refused (as "nothing to answer"), not queued.
const answering = new Set<string>();

export type InteractionAnswer =
  | { kind: 'not_found' }
  | { kind: 'unavailable' }
  | { kind: 'done'; outcome: AnswerOutcome; session: ManagedSession };

/**
 * Answers the prompt the CLI waits on — a permission or a question, as read
 * from its screen — with one of its options (sync/interaction.ts).
 * `promptId` names the prompt the user answered: a different one on screen
 * by now is left alone.
 */
export async function answerSessionInteraction(
  sessionId: string,
  input: Parameters<typeof answerInteraction>[2],
): Promise<InteractionAnswer> {
  const found = await sessionWithActiveConversation(sessionId);
  if (!found) return { kind: 'not_found' };
  const { session, conversation } = found;
  const runtime = recordedRuntime(session, conversation);
  const read = runtime?.readPaneInteraction;
  if (!read || session.status !== 'ready' || answering.has(session.id)) return { kind: 'unavailable' };
  answering.add(session.id);
  let outcome: AnswerOutcome;
  try {
    outcome = await answerInteraction({
      // The question is read off the screen: out of sight while scrolled back.
      capture: () => captureAtBottom(session.tmuxName, runtime),
      sendKey: (key) => multiplexer.sendKey(session.tmuxName, key),
      type: (text) => multiplexer.typeText(session.tmuxName, text),
    }, (pane) => read(pane), input);
  } catch {
    outcome = 'unsure';
  } finally {
    answering.delete(session.id);
  }
  if (outcome === 'answered') {
    noteControlKey(session.id);
    // Whatever comes next — the next question, or the reply — shows now.
    await new Promise((resolve) => setTimeout(resolve, INTERACTION_REDRAW_MS));
  }
  await refreshPendingInteraction(session.id).catch(() => {});
  const latest = (await registry.getSession(session.id)) ?? session;
  return { kind: 'done', outcome, session: latest };
}

/**
 * A pure keystroke or text forward into the running CLI's pane, nothing
 * more (routes/messages.ts /respond says why), then the stuck-hint clock
 * reset (sync/tracker.ts noteControlKey).
 */
export async function respondToPane(session: ManagedSession, input: { key: ControlKey } | { text: string; submit?: boolean }): Promise<void> {
  if ('key' in input) {
    await multiplexer.sendKey(session.tmuxName, input.key);
  } else if (input.submit === false) {
    // One line, as the CLI's own rows take it: a line break would confirm.
    await multiplexer.typeText(session.tmuxName, input.text.replace(/\s+/g, ' ').trim());
  } else {
    await sendRuntimeText(session.tmuxName, recordedRuntime(session, findActiveConversation(session)), input.text);
  }
  noteControlKey(session.id);
}
