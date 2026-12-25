import { afterEach, describe, expect, it, vi } from 'vitest';
import { addTicketDeliveries, ticketsAboutOf, ticketsOfPullRequestOf, ticketsSeenOf } from '../../src/module-host/ticket-deliveries.js';

// What the deploy timeline asks of the modules that keep tickets and
// previews: none registered is none; one that can't answer now is a logged
// failure, not none (ADR 0123 E) — the asker shows what it can and asks
// again next time, rather than take the tickets for not there.

const undo: Array<() => void> = [];
afterEach(() => { undo.splice(0).forEach((done) => done()); });

describe('ticket deliveries', () => {
  it('none registered: none; every answer together, each once', async () => {
    expect(await ticketsOfPullRequestOf({ number: 1, branch: 'b' })).toEqual([]);
    undo.push(addTicketDeliveries({ ticketsAbout: async (ids) => ids.map((id) => ({ id, title: id }) as never) }));
    undo.push(addTicketDeliveries({ ticketsAbout: async () => [{ id: 't-1', title: 't-1' } as never] }));
    expect((await ticketsAboutOf(['t-1', 't-2'])).map((one) => one.id)).toEqual(['t-1', 't-2']);
  });

  it('one that throws fails the answer, logged with its code', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    undo.push(addTicketDeliveries({ ticketsSeen: async () => [] }));
    undo.push(addTicketDeliveries({ ticketsSeen: async () => { throw new Error('unreadable'); } }));
    await expect(ticketsSeenOf()).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    expect(errors.mock.calls.some((call) => String(call[0]).includes('module_host_ticket_unanswered'))).toBe(true);
    errors.mockRestore();
  });
});
