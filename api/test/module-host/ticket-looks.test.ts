import { afterEach, describe, expect, it, vi } from 'vitest';
import { addTicketLooks, addTicketPasses, ticketLookFactsOf, ticketsPassedTo } from '../../src/module-host/ticket-looks.js';

// Which tickets wait for the person's look at something a module shows
// (app-previews' ticketLooks), for the module that keeps the tickets.

const undo: Array<() => void> = [];
afterEach(() => { undo.splice(0).forEach((done) => done()); });

describe('ticketLookFactsOf', () => {
  it('none registered: none; else every answer together; one that throws fails the answer, logged — part of it would count too few (ADR 0123 E)', async () => {
    expect([...(await ticketLookFactsOf()).keys()]).toEqual([]);
    undo.push(addTicketLooks(async () => [{ id: 't-1', since: null }]));
    undo.push(addTicketLooks(async () => [{ id: 't-2', since: null }, { id: 't-1', since: null }]));
    expect([...(await ticketLookFactsOf()).keys()].sort()).toEqual(['t-1', 't-2']);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    undo.push(addTicketLooks(async () => { throw new Error('busy'); }));
    await expect(ticketLookFactsOf()).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    errors.mockRestore();
  });

  it('each ticket with when its look was built: the latest known; unknown from any answer stays unknown', async () => {
    undo.push(addTicketLooks(async () => [{ id: 't-1', since: '2026-12-05T09:00:00.000Z' }, { id: 't-2', since: '2026-12-05T09:00:00.000Z' }]));
    undo.push(addTicketLooks(async () => [{ id: 't-1', since: '2026-12-05T10:00:00.000Z' }, { id: 't-2', since: null }]));
    const looks = await ticketLookFactsOf();
    expect(looks.get('t-1')).toEqual({ since: '2026-12-05T10:00:00.000Z' });
    expect(looks.get('t-2')).toEqual({ since: null });
  });

  // Q-T1417: the commits of the look kept go with it.
  it('keeps the commits of the look it keeps', async () => {
    undo.push(addTicketLooks(async () => [{ id: 't-1', since: '2026-12-05T09:00:00.000Z', commits: ['old'] }]));
    undo.push(addTicketLooks(async () => [{ id: 't-1', since: '2026-12-05T10:00:00.000Z', commits: ['new'] }, { id: 't-2', since: null }]));
    const facts = await ticketLookFactsOf();
    expect(facts.get('t-1')).toEqual({ since: '2026-12-05T10:00:00.000Z', commits: ['new'] });
    expect(facts.get('t-2')).toEqual({ since: null });
  });
});

// 一個通過 (ADR 0099): the tickets passed with nothing sent, told to every module that sends them.
describe('ticketsPassedTo', () => {
  it('tells every listener; one that throws doesn\'t stop the others; nothing passed tells nobody', async () => {
    const heard: string[][] = [];
    undo.push(addTicketPasses(async () => { throw new Error('busy'); }));
    undo.push(addTicketPasses(async (ids) => { heard.push([...ids]); }));
    await ticketsPassedTo([]);
    expect(heard).toEqual([]);
    await ticketsPassedTo(['t-1', 't-2']);
    expect(heard).toEqual([['t-1', 't-2']]);
  });

  it('answers the tickets any listener sent on, each once', async () => {
    undo.push(addTicketPasses(async () => ['t-1']));
    undo.push(addTicketPasses(async () => ['t-1', 't-2']));
    undo.push(addTicketPasses(async () => undefined));
    expect((await ticketsPassedTo(['t-1', 't-2', 't-3'])).sort()).toEqual(['t-1', 't-2']);
  });
});
