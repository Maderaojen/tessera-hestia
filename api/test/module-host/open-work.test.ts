import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Delegation } from '../../src/contract/delegation.js';
import type { Fork } from '../../src/contract/fork.js';
import { addOpenTickets, openTicketsOf } from '../../src/module-host/open-tickets.js';
import { spawnedWorkOf } from '../../src/module-host/spawned-work.js';

// What sessions still have unfinished, as the core answers a module: the
// tickets of the modules that keep them, delegations and branch lines.

const undo: Array<() => void> = [];
afterEach(() => { undo.splice(0).forEach((done) => done()); });

describe('openTicketsOf', () => {
  it('none registered: none; one that can\'t answer: a failure, not none', async () => {
    expect(await openTicketsOf()).toEqual([]);
    undo.push(addOpenTickets(async () => [{ id: 't', title: 't', ref: null, project: 'p', session: 's', waits: 'you' }]));
    expect((await openTicketsOf()).map((ticket) => ticket.id)).toEqual(['t']);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    undo.push(addOpenTickets(async () => { throw new Error('busy'); }));
    await expect(openTicketsOf()).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    errors.mockRestore();
  });
});

describe('spawnedWorkOf', () => {
  const delegation = (id: string, state: Delegation['state']) => ({ id, title: id, state, parentSessionId: 'main', childSessionId: `child-${id}` }) as Delegation;
  const fork = (id: string, over: { closedAt?: string; isolation?: string; removedAt?: string } = {}) => ({
    id, title: id, origin: { sessionId: 'main' }, childSessionId: `child-${id}`, closedAt: over.closedAt ?? null,
    workspace: { isolation: over.isolation ?? 'worktree', worktree: '/w', removedAt: over.removedAt ?? null },
  }) as unknown as Fork;

  it('lists the delegations not over, the person\'s to accept or look at as theirs', () => {
    const found = spawnedWorkOf([delegation('w', 'working'), delegation('d', 'delivered'), delegation('n', 'needs_attention'), delegation('a', 'accepted'), delegation('s', 'stopped')], [], []);
    expect(found.map((one) => [one.id, one.waits])).toEqual([['w', 'ai'], ['d', 'you'], ['n', 'you']]);
  });

  it('lists a branch line only while its own worktree has work not merged', () => {
    const forks = [fork('open'), fork('merged'), fork('closed', { closedAt: 'x' }), fork('shared', { isolation: 'shared' }), fork('removed', { removedAt: 'x' }), fork('gone')];
    const sessions = ['open', 'merged', 'closed', 'shared', 'removed'].map((id) => ({ id: `child-${id}`, closable: id === 'merged' ? { reason: 'merged' as const, into: 'main' } : null }));
    expect(spawnedWorkOf([], forks, sessions).map((one) => one.id)).toEqual(['open']);
  });
});
