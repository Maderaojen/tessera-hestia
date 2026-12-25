import { describe, expect, it } from 'vitest';
import { safeArchivePath } from '../../../src/extensions/host-peers/pull.js';

// Which paths a paired host's copy will write.

describe('safeArchivePath', () => {
  it('takes the archive\'s layouts and nothing that could leave the copy', () => {
    expect(safeArchivePath('quasar/claude/hestia-1/c1.jsonl')).toEqual(['quasar', 'claude', 'hestia-1', 'c1.jsonl']);
    expect(safeArchivePath('quasar/claude/hestia-1/c1.recap.json')).toHaveLength(4);
    for (const bad of ['../x.jsonl', 'a/../../x.jsonl', '/abs.jsonl', 'a//b.jsonl', '.hidden/a.jsonl', 'a/b.txt', 'a\\b.jsonl', 'a/b/c/d/e.jsonl', 'a/.jsonl']) {
      expect(safeArchivePath(bad), bad).toBeNull();
    }
  });
});
