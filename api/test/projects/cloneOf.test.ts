import { describe, expect, it } from 'vitest';
import { projectOfClone, type RemotesOf } from '../../src/projects/cloneOf.js';

const project = (id: string, root: string | null, deletedAt: string | null = null, links: string[] = []) => ({ id, root, links: links.map((path) => ({ path })), deletedAt });
const remotes = (table: Record<string, string[]>): RemotesOf => async (folder) => (folder in table ? table[folder]!.map((url) => ({ url })) : null);

describe('the project a clone belongs to', () => {
  const clone = '/home/u/.cache/tessera-queue/schedules/app/nightly';

  it('is the project whose root has the same remote, in any of its forms', async () => {
    const remotesOf = remotes({ [clone]: ['github-work:Org/app.git'], '/work/app': ['https://github.com/Org/app'], '/work/other': ['github.com:Org/other.git'] });
    expect(await projectOfClone([project('p-other', '/work/other'), project('p-app', '/work/app')], clone, remotesOf)).toBe('p-app');
  });

  it('is none when no root, or more than one, has it — no guess', async () => {
    const remotesOf = remotes({ [clone]: ['github.com:Org/app.git'], '/a': ['github.com:Org/app.git'], '/b': ['https://github.com/Org/app.git'], '/c': ['github.com:Org/c.git'] });
    expect(await projectOfClone([project('a', '/a'), project('b', '/b')], clone, remotesOf)).toBeNull();
    expect(await projectOfClone([project('c', '/c')], clone, remotesOf)).toBeNull();
  });

  it('skips deleted projects and ones without a root, and a folder that is no checkout', async () => {
    const remotesOf = remotes({ [clone]: ['github.com:Org/app.git'], '/a': ['github.com:Org/app.git'] });
    expect(await projectOfClone([project('a', '/a', '2026-12-01T00:00:00Z'), project('none', null)], clone, remotesOf)).toBeNull();
    expect(await projectOfClone([project('a', '/a')], '/tmp/not-git', remotesOf)).toBeNull();
  });

  it('never throws when a folder can\'t be read', async () => {
    const remotesOf: RemotesOf = async (folder) => { if (folder === '/a') throw new Error('gone'); return [{ url: 'github.com:Org/app.git' }]; };
    expect(await projectOfClone([project('a', '/a'), project('b', '/b')], clone, remotesOf)).toBe('b');
  });

  it('when no root has it, is the project the related checkout sits in (a root that is no checkout itself)', async () => {
    // Zhuyin's root is a plain folder; its repository is the McBopomofo checkout under it,
    // which Hestia's project lists as related too.
    const remotesOf = remotes({ [clone]: ['github-work:Org/wordroam.git'], '/w/Zhuyin/McBopomofo': ['github-work:Org/wordroam.git'], '/w/hestia': ['github.com:Org/hestia.git'] });
    const projects = [project('hestia', '/w/hestia', null, ['/w/Zhuyin/McBopomofo']), project('zhuyin', '/w/Zhuyin', null, ['/w/libs', '/w/Zhuyin/McBopomofo'])];
    expect(await projectOfClone(projects, clone, remotesOf)).toBe('zhuyin');
  });

  it('is none when the related checkout sits in no project, or in more than one — no guess', async () => {
    const remotesOf = remotes({ [clone]: ['github.com:Org/libs.git'], '/w/libs': ['github.com:Org/libs.git'] });
    expect(await projectOfClone([project('a', '/w/a', null, ['/w/libs']), project('b', '/w/b', null, ['/w/libs'])], clone, remotesOf)).toBeNull();
    expect(await projectOfClone([project('a', '/w', null, ['/w/libs']), project('b', '/w', null, ['/w/libs'])], clone, remotesOf)).toBeNull();
  });
});
