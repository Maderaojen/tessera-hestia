import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerModuleTicketProjects } from '../../src/module-host/load.js';
import { addTicketProjects, ticketProjectOf } from '../../src/module-host/ticket-projects.js';
import type { HestiaModule } from '../../src/module-host/types.js';

// The project a ticket is in, asked of the modules that keep tickets (the
// ledger's ticketProject), for a module that only knows the ticket's id.

const removals: (() => void)[] = [];
afterEach(() => { while (removals.length) removals.pop()!(); });

describe('ticketProjectOf', () => {
  it('is null with no module answering', async () => {
    expect(await ticketProjectOf('t-1')).toBeNull();
  });

  it('takes the first answer, past one that throws or knows nothing; none while one threw is a failure, not none', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    removals.push(addTicketProjects(async () => null));
    removals.push(addTicketProjects(async (ticket) => (ticket === 't-1' ? 'p1' : null)));
    expect(await ticketProjectOf('t-2')).toBeNull();
    removals.push(addTicketProjects(async () => { throw new Error('unreadable'); }));
    expect(await ticketProjectOf('t-1')).toBe('p1');
    await expect(ticketProjectOf('t-2')).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    errors.mockRestore();
  });

  it('asks the modules registered with a ticketProject', async () => {
    const ledger = { id: 'ledger', capabilities: [], routes: [], ticketProject: async (ticket: string) => (ticket === 't-1' ? 'p1' : null) } as HestiaModule;
    const other = { id: 'other', capabilities: [], routes: [] } as HestiaModule;
    registerModuleTicketProjects([other, ledger]);
    expect(await ticketProjectOf('t-1')).toBe('p1');
  });
});
