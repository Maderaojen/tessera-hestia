import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_CACHE_MAX_BYTES } from '../src/config.js';

// The transcript cache's budget (config.ts) against the backend's heap
// ceiling (install.sh SERVICE_HEAP_CEILING_MB, node --max-old-space-size):
// right after a start the cache fills to its budget, and a heap past the
// ceiling is a crash, not a slowdown. Measured on dev, 2026-12-10 (Q-T1054):
// a kept byte held about 1.4 bytes of heap (25 MB counted, 35 MB of heap),
// and the rest of the heap was at most about 300 MB with 10 sessions.
const MB = 1024 * 1024;
const HEAP_PER_KEPT_BYTE = 1.5;
const REST_OF_HEAP_MB = 320;
const CEILING_MB = Number(/^SERVICE_HEAP_CEILING_MB=(\d+)$/m.exec(readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'install.sh'), 'utf8'))![1]);

describe('the transcript cache budget', () => {
  it('leaves a fifth of the heap ceiling free when it is full', () => {
    const fullHeapMb = (TRANSCRIPT_CACHE_MAX_BYTES / MB) * HEAP_PER_KEPT_BYTE + REST_OF_HEAP_MB;
    expect(fullHeapMb).toBeLessThanOrEqual(CEILING_MB * 0.8);
  });

  it('still holds the transcripts being written to (16–50 MB with 10 sessions on dev) twice over', () => {
    expect(TRANSCRIPT_CACHE_MAX_BYTES / MB).toBeGreaterThanOrEqual(100);
  });
});
