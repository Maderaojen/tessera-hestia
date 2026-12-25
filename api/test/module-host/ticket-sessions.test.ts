import { afterEach, describe, expect, it, vi } from 'vitest';
import { addTicketSessions, ticketSessionOf } from '../../src/module-host/ticket-sessions.js';

// Which conversation a ticket belongs to, asked of the modules that keep
// tickets (the ledger's ticketSession), for a module that only knows its id.

const undo: Array<() => void> = [];
afterEach(() => { undo.splice(0).forEach((done) => done()); });

describe('ticketSessionOf', () => {
  it('none registered: null; else the first non-null answer; none found while one threw: a logged failure, not none (ADR 0123 E)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ticketSessionOf('t-1')).toBeNull();
    undo.push(addTicketSessions(async () => { throw new Error('busy'); }));
    undo.push(addTicketSessions(async (ticket) => (ticket === 't-1' ? 's-1' : null)));
    expect(await ticketSessionOf('t-1')).toBe('s-1');
    await expect(ticketSessionOf('t-2')).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    expect(errors.mock.calls.some((call) => String(call[0]).includes('module_host_ticket_unanswered'))).toBe(true);
    errors.mockRestore();
  });
});
