import { describe, expect, it } from 'vitest';
import { COMMIT_SHA, FULL_COMMIT_SHA, sameCommit } from '../../src/contract/commits.js';

const FULL = 'e527e3d9b0c1f2a3e4d5c6b7a8f9e0d1c2b3a4f5';

describe('sameCommit', () => {
  it('a full id and its short one, either way round and in either case', () => {
    expect(sameCommit(FULL, FULL)).toBe(true);
    expect(sameCommit(FULL, 'e527e3d')).toBe(true);
    expect(sameCommit('E527E3D9B', FULL)).toBe(true);
  });

  it('another commit, or too short to name one', () => {
    expect(sameCommit(FULL, 'e527e3e')).toBe(false);
    expect(sameCommit(FULL, 'e527e3')).toBe(false);
    expect(sameCommit(FULL, '')).toBe(false);
  });
});

describe('a commit id\'s format', () => {
  it('a short one is a commit\'s; only 40 or 64 characters are a whole one', () => {
    expect([COMMIT_SHA.test('e527e3d'), COMMIT_SHA.test(FULL), COMMIT_SHA.test('e527e3'), COMMIT_SHA.test('main123')]).toEqual([true, true, false, false]);
    expect([FULL_COMMIT_SHA.test(FULL), FULL_COMMIT_SHA.test(`${FULL}${'a'.repeat(24)}`), FULL_COMMIT_SHA.test(`${FULL}a`)]).toEqual([true, true, false]);
  });
});
