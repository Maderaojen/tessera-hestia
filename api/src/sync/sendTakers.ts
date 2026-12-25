import { answerRegistry } from '../answer-registry/index.js';
import type { RuntimeId } from '../contract/runtimes.js';

// Who may take a message sent from the app instead of having it typed into
// the CLI (routes/messages.ts, only for a client that says it can show
// that: `takeable`): the modules with a `takeSend` (module-host/types.ts) —
// today the shell-commands extension, which runs a `!` command itself for a
// CLI that runs those without recording them. The core offers every such
// send and knows none of them; none registered, or none taking it: the
// send is typed into the CLI as before.

/** A send offered to the modules, before anything is typed. */
export type OutgoingSendOffer = {
  sessionId: string;
  conversationId: string;
  /** As the person sent it, trimmed. */
  text: string;
  runtimeId: RuntimeId | null;
  /** The conversation's CLI runs `!` commands without recording them, so its transcript will never show this one (TranscriptAdapter.unrecordedBangCommands). */
  bangUnrecorded: boolean;
  /** Where and with what environment the conversation's CLI runs: its session's folder, its account's env (runtimes/launch.ts shellEnvironment). */
  environment(): Promise<{ cwd: string; env: NodeJS.ProcessEnv } | { error: 'account_unavailable' }>;
};

/** A module's taker: its own id for what it does with the send, or null to leave it. */
export type SendTaker = (send: OutgoingSendOffer) => Promise<{ id: string } | null>;

const takers = answerRegistry<{ module: string; take: SendTaker }>();

/** Adds `take`, of module `module`, until the returned function is called. */
export function addSendTaker(module: string, take: SendTaker): () => void {
  return takers.add({ module, take });
}

/** The first module taking `send`, and its id for it; null when none does. A taker that throws hasn't taken it. */
export async function offerSend(send: OutgoingSendOffer): Promise<{ module: string; id: string } | null> {
  for (const { module, take } of takers.all()) {
    try {
      const taken = await take(send);
      if (taken) return { module, id: taken.id };
    } catch (err) {
      console.error(`[send] ${module} failed while offered a send; typed into the CLI instead`, err);
    }
  }
  return null;
}
