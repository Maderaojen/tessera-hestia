import path from 'node:path';
import os from 'node:os';
import { UUID_SHAPE } from '../records/ids.js';
import type { Turn } from '../records/types.js';
import { readAgyMessages, readAgyModel, readAgyOpenTurn, readAgyQuotaStop, readAgyCompactions, readAgyTurnStarts, verifyAgyDatabase } from './agy-sqlite.js';
import { assembleCompleteTurns, type Msg } from './msg.js';
import { agyPaneBusy, agyPaneIdle, readAgyInteraction } from './agy-pane.js';
import type { LocateOpts, TranscriptAdapter } from './types.js';
import { UNRECORDED_BANG_DELIVERY } from './delivery-rules.js';

/** Where Agy keeps its conversations, under ~/.gemini. */
export function agyConversationsRoot(override?: string): string {
  return path.resolve(override ?? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations'));
}

// Agy (Gemini product) keeps one SQLite database per conversation, named by
// its cascade ID.
export const agyAdapter: TranscriptAdapter = {
  name: 'gemini',
  async locateSessionFile({ providerSessionId, conversationRoot }: LocateOpts) {
    // No observed ID yet is the normal pre-binding state, not a conflict.
    if (!providerSessionId) return { status: 'pending' } as const;
    if (!UUID_SHAPE.test(providerSessionId)) return { status: 'ambiguous' } as const;
    const file = path.join(agyConversationsRoot(conversationRoot), `${providerSessionId}.db`);
    const verification = verifyAgyDatabase(file, providerSessionId);
    if (verification === 'not_found') return { status: 'not_found' } as const;
    if (verification !== 'verified') return { status: 'ambiguous' } as const;
    return { status: 'resolved', file, identity: 'verified_metadata' } as const;
  },
  async parseMessages(file: string): Promise<Msg[]> { return readAgyMessages(file); },
  // Agy writes a user step (step_type 14) as soon as a prompt starts a turn,
  // and writes nothing to SQLite for local `!` shell commands or `/` panels
  // (verified 1.5.23).
  async parseTurnStarts(file: string): Promise<string[]> { return readAgyTurnStarts(file); },
  async parseCompactions(file: string) { return readAgyCompactions(file); },
  // `!` commands run in the terminal, nothing of them recorded (1.5.23).
  delivery: UNRECORDED_BANG_DELIVERY,
  async parseTurns(file: string): Promise<Turn[]> { return assembleCompleteTurns(await this.parseMessages(file)); },
  // Quota stop ends the turn (no reply is written); an active step, tool-call
  // reply, or trailing tool step keeps it open until Agy writes a final reply
  // (or the pane-idle safety net settles it). Any other shape stays unknown
  // and falls back to quiescence.
  async isTurnComplete(file: string) {
    if (readAgyQuotaStop(file)) return { status: 'supported', value: true } as const;
    if (readAgyOpenTurn(file)) return { status: 'supported', value: false } as const;
    return { status: 'unknown' } as const;
  },
  async openTurnAtEnd(file: string) {
    return readAgyOpenTurn(file);
  },
  async readLimitHit(file: string) {
    const stop = readAgyQuotaStop(file);
    if (!stop) return null;
    return {
      at: stop.at ?? new Date().toISOString(),
      // Agy names no window; its quota resets within the day.
      scope: 'unknown', limitType: 'individual_quota', model: null,
      resetsAt: stop.resetsAt, message: stop.message, ruleId: 'agy/individual-quota',
    } as const;
  },
  async findPendingInteraction() { return { status: 'unknown' } as const; },
  // Its TUI (agy-pane.ts, 1.5.3): working says "esc to cancel" under its
  // box; a tool approval replaces the box. Agy writes nothing of a pending
  // approval to its database, so the pane is where it is read.
  paneShowsBusy: agyPaneBusy,
  paneShowsIdle: agyPaneIdle,
  paneShowsPermissionPrompt: (paneText: string) => readAgyInteraction(paneText) !== null,
  readPaneInteraction: readAgyInteraction,
  // gen_metadata's latest model call (agy-sqlite.ts readAgyModel, 1.5.3).
  async readModel(file: string) { return readAgyModel(file); },
};
