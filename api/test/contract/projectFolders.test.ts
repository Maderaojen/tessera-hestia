import { describe, expect, it } from 'vitest';
import { closestFolder, isInFolder, projectFolderOf, projectFolders, projectOfFolder, projectsOfFolder, relativeIn } from '../../src/contract/projectFolders.js';

const project = (id: string, root: string | null, ...links: string[]) => ({ id, root, links: links.map((path) => ({ path })) });

describe('a folder in another', () => {
  it('is the folder itself or below it, never a sibling sharing its start; a trailing / aside', () => {
    expect([isInFolder('/w/a', '/w/a/'), isInFolder('/w/a/src', '/w/a'), isInFolder('/w/ab', '/w/a'), isInFolder('/w', '/w/a')]).toEqual([true, true, false, false]);
    expect([relativeIn('/w/a', '/w/a/'), relativeIn('/w/a/', '/w/a/src/x'), relativeIn('/w/a', '/w/b')]).toEqual(['', 'src/x', null]);
  });

  it('the filesystem root holds everything', () => {
    expect([isInFolder('/w', '/'), relativeIn('/', '/w/a')]).toEqual([true, 'w/a']);
  });

  it('the closest of several folders holding a path', () => {
    expect(closestFolder(['/w', '/w/app', '/x'], '/w/app/src')).toBe('/w/app');
    expect(closestFolder(['/w/foo'], '/w/foobar')).toBeNull();
  });
});

describe('projectFolders', () => {
  it('the root first, then the related folders as added', () => {
    expect(projectFolders(project('p', '/w/b', '/w/a', '/w/c'))).toEqual([{ path: '/w/b', root: true }, { path: '/w/a', root: false }, { path: '/w/c', root: false }]);
    expect(projectFolders(project('p', null, '/w/a'))).toEqual([{ path: '/w/a', root: false }]);
  });
});

describe('projectOfFolder (the one rule)', () => {
  it('a folder between a project\'s root and another\'s related folder: the closest wins', () => {
    const projects = [project('outer', '/x', '/w'), project('app', '/w/app')];
    expect(projectOfFolder(projects, '/w/app/src')?.id).toBe('app');
    expect(projectOfFolder(projects, '/w/lib')?.id).toBe('outer');
  });

  it('a path is a prefix only at a separator', () => {
    expect(projectOfFolder([project('foo', '/w/foo')], '/w/foobar')).toBeNull();
  });

  it('at the same folder, a root before a related folder, whichever is listed first', () => {
    const linked = project('linked', '/elsewhere', '/w/shared');
    const own = project('own', '/w/shared');
    expect(projectOfFolder([linked, own], '/w/shared/x')?.id).toBe('own');
    expect(projectOfFolder([own, linked], '/w/shared/x')?.id).toBe('own');
  });

  it('a deleted project holds nothing; nor does one with no folders', () => {
    expect(projectOfFolder([{ ...project('gone', '/w'), deletedAt: '2026-11-01' }, project('none', null)], '/w/a')).toBeNull();
  });

  it('every project tied at the closest folder, the likeliest first', () => {
    const projects = [project('a', '/w/app'), project('b', '/w/app/'), project('c', '/w')];
    expect(projectsOfFolder(projects, '/w/app').map((p) => p.id)).toEqual(['a', 'b']);
    expect(projectsOfFolder(projects, '/w/application').map((p) => p.id)).toEqual(['c']);
  });
});

// quasar's projects on 2026-12-14 (Q-T1262), in the new model: the path each had as primary is its root, the rest its related folders.
const W = '/Users/jen-mbpr/work';
const QUASAR = [
  project('hestia', `${W}/2026/tessera-hestia`, `${W}/2026/maderaojen-libs`, `${W}/2026/Zhuyin/McBopomofo`, `${W}/2026`),
  project('project-list', `${W}/2026`),
  project('zhuyin', `${W}/2026/Zhuyin`, `${W}/2026/Zhuyin/McBopomofo`, `${W}/2026/maderaojen-libs`, `${W}/2026/tessera-hestia`),
  project('work', W),
];
const of = (folder: string) => projectOfFolder(QUASAR, folder)?.id ?? null;

describe('projectOfFolder on quasar\'s projects (Q-T1262, Q-T1274)', () => {
  it('the closest folder; a root before a related one; among related ones, the project whose root holds it; then as listed', () => {
    // Related to Hestia and to Zhuyin: Zhuyin's root holds it.
    expect(of(`${W}/2026/Zhuyin/McBopomofo`)).toBe('zhuyin');
    expect(of(`${W}/2026/Zhuyin/McBopomofo/Source`)).toBe('zhuyin');
    expect(of(`${W}/2026/Zhuyin/McBopomofo-nightly`)).toBe('zhuyin');
    // Hestia's root, Zhuyin's related folder.
    expect(of(`${W}/2026/tessera-hestia/web`)).toBe('hestia');
    // ~/work/2026: Project-list's root, Hestia's related folder.
    expect(of(`${W}/2026/capybara-arcade`)).toBe('project-list');
    expect(of(`${W}/2026`)).toBe('project-list');
    // Related to both, neither's root holds it: the first listed.
    expect(of(`${W}/2026/maderaojen-libs`)).toBe('hestia');
    expect(of(`${W}/host-config`)).toBe('work');
    expect(of('/tmp/elsewhere')).toBeNull();
    expect(of(`${W}/2026/tessera-hestia-daily`)).toBe('project-list');
  });

  it('every project tied at the closest folder, the likeliest first', () => {
    expect(projectsOfFolder(QUASAR, `${W}/2026/Zhuyin/McBopomofo`).map((p) => p.id)).toEqual(['zhuyin', 'hestia']);
  });
});

describe('projectFolderOf', () => {
  it('the project\'s folder holding a path, the closest of them; null when none does', () => {
    const p = project('p', '/w', '/w/app', '/x');
    expect(projectFolderOf(p, '/w/app/src')).toBe('/w/app');
    expect(projectFolderOf(p, '/w/lib')).toBe('/w');
    expect(projectFolderOf(p, '/x/y')).toBe('/x');
    expect(projectFolderOf(p, '/y')).toBeNull();
  });
});
