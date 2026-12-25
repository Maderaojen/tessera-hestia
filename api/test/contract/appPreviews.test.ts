import { describe, expect, it } from 'vitest';
import { previewIsOfTicket, previewTicketIds, previewTicketLooks, ticketsPreviews } from '../../src/contract/index.js';

// Which preview is a ticket's (contract appPreviews.ts): one rule for the
// app's 可以預覽 list, its ticket's ▶ and its strip's 預覽, so the three never
// show a different build of the same ticket.

const preview = (id: string, over: { ticket?: string; tickets?: string[]; branch?: string; builtAt?: string } = {}) => ({
  id, branch: over.branch ?? `branch-${id}`, builtAt: over.builtAt ?? '2026-11-20T10:00:00.000Z', ...(over.ticket ? { ticket: over.ticket } : {}), ...(over.tickets ? { tickets: over.tickets } : {}),
});

describe('previewIsOfTicket', () => {
  it('matches the ticket it names; one naming none by the ticket\'s branch', () => {
    expect(previewIsOfTicket(preview('a', { ticket: 't1' }), { id: 't1', branch: null })).toBe(true);
    expect(previewIsOfTicket(preview('a', { ticket: 't2', branch: 'ticket/t1' }), { id: 't1', branch: 'ticket/t1' })).toBe(false);
    expect(previewIsOfTicket(preview('a', { branch: 'ticket/t1' }), { id: 't1', branch: 'ticket/t1' })).toBe(true);
    expect(previewIsOfTicket(preview('a', { branch: 'ticket/t1' }), { id: 't1', branch: null })).toBe(false);
  });
});

describe('a preview of a group of tickets (ADR 0096)', () => {
  it('is each one\'s: every ticket it names, not another', () => {
    const shared = preview('group', { ticket: 't1', tickets: ['t1', 't2', 't3'], branch: 'ticket/t1-card' });
    for (const id of ['t1', 't2', 't3']) expect(previewIsOfTicket(shared, { id, branch: null })).toBe(true);
    expect(previewIsOfTicket(shared, { id: 't4', branch: null })).toBe(false);
  });

  it('a record from before (it names one ticket) is that one\'s only', () => {
    const older = preview('one', { ticket: 't1', branch: 'ticket/t1-card' });
    expect(previewIsOfTicket(older, { id: 't1', branch: null })).toBe(true);
    expect(previewIsOfTicket(older, { id: 't2', branch: 'ticket/t1-card' })).toBe(false);
  });

  it('each ticket of the group finds it, but a list of them shows it once', () => {
    const shared = preview('group', { ticket: 't1', tickets: ['t1', 't2'] });
    for (const id of ['t1', 't2']) expect(ticketsPreviews([shared], [{ id, branch: null }], (entry) => entry)).toHaveLength(1);
    expect(ticketsPreviews([shared], [{ id: 't1', branch: null }, { id: 't2', branch: null }], (entry) => entry)).toHaveLength(1);
  });
});

describe('ticketsPreviews', () => {
  it('keeps each ticket\'s newest build, whichever is listed first, in the listed order', () => {
    const listed = [
      preview('old', { ticket: 't1', builtAt: '2026-11-20T09:00:00.000Z' }),
      preview('other', { ticket: 't9' }),
      preview('unnamed', { branch: 'ticket/t2' }),
      preview('new', { ticket: 't1', builtAt: '2026-11-20T11:00:00.000Z' }),
    ];
    const found = ticketsPreviews(listed, [{ id: 't1', branch: null }, { id: 't2', branch: 'ticket/t2' }], (entry) => entry);
    expect(found.map(({ ticketId, entry }) => [ticketId, entry.id])).toEqual([['t2', 'unnamed'], ['t1', 'new']]);
  });

  it('the same moment: the first listed (the current host\'s)', () => {
    const listed = [preview('here', { ticket: 't1' }), preview('there', { ticket: 't1' })];
    expect(ticketsPreviews(listed, [{ id: 't1', branch: null }], (entry) => entry).map(({ entry }) => entry.id)).toEqual(['here']);
  });
});

describe('previewTicketLooks', () => {
  const at = (hour: number) => `2026-11-22T${String(hour).padStart(2, '0')}:00:00.000Z`;
  it('each preview\'s tickets whose build isn\'t seen yet, once, with the newer build\'s time; none without a ticket', () => {
    const seen = { at: at(10) };
    expect(previewTicketLooks([
      { ticket: 't1', builtAt: at(8) },
      { ticket: 't2', seen, builtAt: at(8) },
      { ticket: 't1', builtAt: at(9) },
      { builtAt: at(8) },
    ])).toEqual([{ id: 't1', since: at(9) }]);
  });

  it('a group\'s every ticket waits on the look, not only the one it was made for; seen, none of them', () => {
    const seen = { at: at(10) };
    expect(previewTicketLooks([{ ticket: 'review', tickets: ['review', 'copy'], builtAt: at(8) }]).map((look) => look.id)).toEqual(['review', 'copy']);
    expect(previewTicketLooks([{ ticket: 'review', tickets: ['review', 'copy'], seen, builtAt: at(8) }])).toEqual([]);
  });

  // 2026-12-16 (Q-T1417): the commits the build has go with each of its tickets' looks — the newer build's.
  it('carries the commits of the build it is, where the record has them', () => {
    expect(previewTicketLooks([
      { ticket: 't1', builtAt: at(8), commits: ['a'.repeat(40)] },
      { ticket: 't1', builtAt: at(9), commits: ['b'.repeat(40)] },
      { ticket: 't2', builtAt: at(9) },
    ])).toEqual([{ id: 't1', since: at(9), commits: ['b'.repeat(40)] }, { id: 't2', since: at(9) }]);
  });
});

describe('previewTicketIds', () => {
  it('is a group\'s tickets, else its one ticket, else none', () => {
    expect(previewTicketIds({ ticket: 'a', tickets: ['a', 'b', 'a'] })).toEqual(['a', 'b']);
    expect(previewTicketIds({ ticket: 'a' })).toEqual(['a']);
    expect(previewTicketIds({})).toEqual([]);
  });
});
