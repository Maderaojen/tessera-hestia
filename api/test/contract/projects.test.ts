import { describe, expect, it } from 'vitest';
import { projectNameKey } from '../../src/contract/projects.js';

// One rule for "the same project name", the host's (project-store/index.ts
// findActiveProjectByName) and the app's (web lib/launch/draft.ts).
describe('projectNameKey', () => {
  it('ignores the spaces around a name and its letter case', () => {
    expect(projectNameKey('  Hestia ')).toBe(projectNameKey('hestia'));
    expect(projectNameKey('ARCADE')).toBe('arcade');
  });

  it('keeps what is inside the name', () => {
    expect(projectNameKey('my app')).not.toBe(projectNameKey('myapp'));
    expect(projectNameKey('專案 一')).toBe('專案 一');
  });
});
