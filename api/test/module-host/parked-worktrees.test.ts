import { afterEach, describe, expect, it, vi } from 'vitest';
import { addParkedWorktrees, parkedWorktreesOf } from '../../src/module-host/parked-worktrees.js';

// The folders of tickets' worktrees parked to free a place (ADR 0107), asked by app-previews.

const undo: Array<() => void> = [];
afterEach(() => { undo.splice(0).forEach((done) => done()); vi.restoreAllMocks(); });

describe('parkedWorktreesOf', () => {
  it('none registered: none; else every answer\'s folders together, each once', async () => {
    expect([...await parkedWorktreesOf()]).toEqual([]);
    undo.push(addParkedWorktrees(async () => ['/w/a']));
    undo.push(addParkedWorktrees(async () => ['/w/b', '/w/a']));
    expect([...await parkedWorktreesOf()].sort()).toEqual(['/w/a', '/w/b']);
  });

  it('one that can\'t answer now fails the whole with its code, logged (ADR 0123 E), not taken for none', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    undo.push(addParkedWorktrees(async () => ['/w/a']));
    undo.push(addParkedWorktrees(async () => { throw new Error('ledger busy'); }));
    await expect(parkedWorktreesOf()).rejects.toMatchObject({ code: 'module_host_ticket_unanswered' });
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('module_host_ticket_unanswered: parkedWorktrees'), expect.any(Error));
  });

  it('one taken out is no longer asked', async () => {
    const remove = addParkedWorktrees(async () => ['/w/a']);
    remove();
    expect([...await parkedWorktreesOf()]).toEqual([]);
  });
});
