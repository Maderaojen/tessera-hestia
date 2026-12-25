import { describe, expect, it } from 'vitest';
import { checkFolder, type FolderFacts } from '../../src/contract/folderCheck.js';

const facts = (path: string, more: Partial<FolderFacts> = {}): FolderFacts => ({ path, repoTop: null, childRepos: null, rootOwner: null, ...more });
const hestia = { id: 'p-hestia', name: 'hestia' };

describe('checkFolder', () => {
  describe('root and fixroot', () => {
    it('a folder holding two git repos is likely not one project\'s root: said, not refused', () => {
      expect(checkFolder('root', facts('/w', { childRepos: 2 }))).toEqual({ ok: true, notes: [{ code: 'contains_repos', params: { count: 2 } }] });
      expect(checkFolder('fixroot', facts('/w', { childRepos: 3 }), { projectId: 'p1', root: '/x' })).toEqual({ ok: true, notes: [{ code: 'contains_repos', params: { count: 3 } }] });
    });

    it('one repo inside, or not known, says nothing', () => {
      expect(checkFolder('root', facts('/w', { childRepos: 1 }))).toEqual({ ok: true, notes: [] });
      expect(checkFolder('root', facts('/w'))).toEqual({ ok: true, notes: [] });
    });

    it('another project\'s root is refused; a new project offers to open that one', () => {
      expect(checkFolder('root', facts('/w/hestia', { rootOwner: hestia, repoTop: '/w/hestia' }))).toEqual({
        ok: false, notes: [{ code: 'root_taken', params: { projectId: 'p-hestia', name: 'hestia' } }], alternative: { kind: 'open-project', projectId: 'p-hestia' },
      });
      expect(checkFolder('fixroot', facts('/w/hestia', { rootOwner: hestia }), { projectId: 'p1', root: '/w' })).toEqual({
        ok: false, notes: [{ code: 'root_taken', params: { projectId: 'p-hestia', name: 'hestia' } }],
      });
    });

    it('the current root can\'t be picked as the right one', () => {
      expect(checkFolder('fixroot', facts('/w', { rootOwner: { id: 'p1', name: 'mine' }, childRepos: 2 }), { projectId: 'p1', root: '/w' })).toEqual({ ok: false, notes: [{ code: 'root_is_current' }] });
    });

    it('inside a repo, not its top: suggests the top', () => {
      expect(checkFolder('root', facts('/w/app/src', { repoTop: '/w/app' }))).toEqual({
        ok: true, notes: [{ code: 'inside_repo', params: { top: '/w/app' } }], alternative: { kind: 'select', path: '/w/app' },
      });
      // Its top itself is fine.
      expect(checkFolder('root', facts('/w/app', { repoTop: '/w/app' }))).toEqual({ ok: true, notes: [] });
    });
  });

  it('parent: in a repo is said', () => {
    expect(checkFolder('parent', facts('/w/app/src', { repoTop: '/w/app' }))).toEqual({ ok: true, notes: [{ code: 'parent_inside_repo', params: { top: '/w/app' } }] });
    expect(checkFolder('parent', facts('/w'))).toEqual({ ok: true, notes: [] });
  });

  describe('link', () => {
    const project = { projectId: 'p1', name: 'mine', root: '/w/app', links: [{ path: '/w/lib' }] };
    it('the project\'s own root or one of its related folders is refused', () => {
      expect(checkFolder('link', facts('/w/app'), project)).toEqual({ ok: false, notes: [{ code: 'link_is_root' }] });
      expect(checkFolder('link', facts('/w/lib'), project)).toEqual({ ok: false, notes: [{ code: 'link_exists' }] });
    });
    it('another project\'s root is said: both will use it', () => {
      expect(checkFolder('link', facts('/w/hestia', { rootOwner: hestia }), project)).toEqual({ ok: true, notes: [{ code: 'link_shared', params: { projectId: 'p-hestia', name: 'hestia' } }] });
    });
  });

  describe('session', () => {
    const project = { projectId: 'p1', name: 'mine', root: '/w/app', links: [{ path: '/w/lib' }] };
    it('a folder outside the project is said, not refused', () => {
      expect(checkFolder('session', facts('/x'), project)).toEqual({ ok: true, notes: [{ code: 'session_outside', params: { name: 'mine' } }] });
      expect(checkFolder('session', facts('/w/application'), project).notes).toEqual([{ code: 'session_outside', params: { name: 'mine' } }]);
    });
    it('its root, a related folder or one inside them says nothing', () => {
      for (const at of ['/w/app', '/w/lib', '/w/app/src']) expect(checkFolder('session', facts(at), project)).toEqual({ ok: true, notes: [] });
    });
  });
});
