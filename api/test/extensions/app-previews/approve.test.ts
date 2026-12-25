import { describe, expect, it } from 'vitest';
import { approveBuild } from '../../../src/extensions/app-previews/approve.js';

// 沒問題 / 通過 also approves the build's commit for tessera-fleet's 等人確認
// (approve.ts, through the host's approvals port): in the build's worktree;
// skipped for a dirty build or a host without fleet; a failure only logged.

const record = { commit: 'a'.repeat(40), dirty: false, worktree: '/w/t1', branch: 'ticket/t1' };

describe('approveBuild', () => {
  it("asks the host to approve the build's commit, in its worktree", async () => {
    const calls: { commit: string; folder: string }[] = [];
    const got = await approveBuild(record, { approve: async (commit, folder) => { calls.push({ commit, folder }); return 'approved'; } });
    expect(got).toBe('approved');
    expect(calls).toEqual([{ commit: 'a'.repeat(40), folder: '/w/t1' }]);
  });

  it('is nothing when the project declares no approval a ticket system can give', async () => {
    expect(await approveBuild(record, { approve: async () => 'nothing' })).toBe('nothing');
  });

  it('skips a build of uncommitted changes and a host without fleet, and never throws', async () => {
    let asked = false;
    const approve = async () => { asked = true; return 'approved' as const; };
    expect(await approveBuild({ ...record, dirty: true }, { approve })).toBe('skipped');
    expect(asked).toBe(false);
    expect(await approveBuild(record, { approve: async () => 'unavailable' })).toBe('skipped');
    expect(await approveBuild(record, {})).toBe('skipped');
    expect(await approveBuild(record, { approve: async () => { throw new Error('gh: not logged in'); } })).toBe('failed');
  });
});
