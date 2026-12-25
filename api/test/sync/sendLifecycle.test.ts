import { describe, expect, it } from 'vitest';
import { SEND_STAGES } from '../../src/contract/send-stages.js';
import type { SendDeliveryState } from '../../src/contract/sessions.js';
import { nextDeliveryState, recordSend, reconcileSends, markCancelled } from '../../src/sync/delivery.js';
import { nextSendStage, sendMoveAllowed } from '../../src/sync/sendLifecycle.js';
import type { OutgoingSend } from '../../src/records/types.js';

// One message's life as a table.
describe('the send lifecycle table', () => {
  it('takes a message from the host to the CLI the one way', () => {
    expect(nextSendStage(null, 'queued')).toBe('starting');
    expect(nextSendStage('starting', 'screen_shown')).toBe('waiting_answer');
    expect(nextSendStage('waiting_answer', 'screen_gone')).toBe('starting');
    expect(nextSendStage('starting', 'typed')).toBe('awaiting');
    expect(nextSendStage('awaiting', 'evidence')).toBe('confirmed');
    expect(nextSendStage('starting', 'launch_failed')).toBe('start_failed');
    expect(nextSendStage('start_failed', 'relaunched')).toBe('starting');
    expect(nextSendStage('start_failed', 'withdrawn')).toBeNull();
  });

  it('has no move the table does not list', () => {
    expect(nextSendStage('confirmed', 'typed')).toBeUndefined();
    expect(nextSendStage('start_failed', 'typed')).toBeUndefined();
    expect(nextSendStage('awaiting', 'launch_failed')).toBeUndefined();
  });

  it('every stage is reachable', () => {
    for (const stage of SEND_STAGES) {
      expect(sendMoveAllowed(null, stage) || SEND_STAGES.some((from) => from !== stage && sendMoveAllowed(from, stage)), stage).toBe(true);
    }
  });

  // The delivery tracking after a send is typed (sync/delivery.ts) moves
  // only as the table says.
  it('every step the delivery tracking takes is on the table', () => {
    const at = '2026-12-15T00:00:00.000Z';
    const latest = { text: '修登入頁', at };
    let state: SendDeliveryState | null = null;
    const step = (sends: OutgoingSend[] | undefined, gone: 'confirmed' | null = null) => {
      const next = nextDeliveryState(state, latest, sends, new Date().toISOString(), gone);
      expect(sendMoveAllowed(state?.state ?? null, next?.state ?? null), `${state?.state} → ${next?.state}`).toBe(true);
      state = next;
    };
    const sends = recordSend([], latest.text, at);
    state = { state: 'starting', since: at, sentAt: at };
    step(sends); // typed → awaiting
    const flagged = reconcileSends(sends, [], Date.parse(at) + 10 * 60_000)!;
    step(flagged); // grace passed → unconfirmed
    step(flagged.map((send) => ({ ...send, flagged: false }))); // busy seen → awaiting
    step([], 'confirmed'); // evidence → confirmed
    step(markCancelled([], latest.text, at)); // taken back → cancelled
  });
});
