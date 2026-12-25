import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEFT_BEHIND_MS, LOG_MAX_BYTES, rssRestartMb } from '../../../src/extensions/upkeep/budget.js';
import { overMemoryFor, rotateLog, runChores, sweepStrayTmux, sweepUploads, type ChoreDeps } from '../../../src/extensions/upkeep/chores.js';
import { Journal } from '../../../src/extensions/upkeep/journal.js';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const OLD = NOW - LEFT_BEHIND_MS - 1;
const LIVE = '11111111-1111-4111-8111-111111111111';
const PURGED = '22222222-2222-4222-8222-222222222222';
const FRESH = '33333333-3333-4333-8333-333333333333';

let dir: string;
let killed: string[];
const deps = (over: Partial<ChoreDeps> = {}): ChoreDeps => ({
  now: () => NOW,
  logFile: () => path.join(dir, 'hestia-api.log'),
  uploadsDir: path.join(dir, 'uploads'),
  sessions: async () => [{ id: LIVE, tmuxName: `hestia-${LIVE}` }],
  ownTmux: async () => [],
  isShell: (command) => ['zsh', 'bash'].includes(command),
  killTmux: async (name, socket) => { killed.push(`${socket}:${name}`); },
  ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'upkeep-chores-'));
  killed = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the service\'s log', () => {
  it('keeps one old file and starts again once it is over the limit; leaves a small one alone', async () => {
    const log = path.join(dir, 'hestia-api.log');
    await writeFile(log, 'x'.repeat(1024));
    expect((await rotateLog(deps())).removed).toEqual([]);
    await writeFile(log, 'y'.repeat(LOG_MAX_BYTES + 1));
    expect((await rotateLog(deps())).removed).toEqual(['hestia-api.log (10 MB → hestia-api.log.1)']);
    expect((await stat(log)).size).toBe(0);
    expect((await stat(`${log}.1`)).size).toBe(LOG_MAX_BYTES + 1);
    expect((await rotateLog(deps({ logFile: () => null }))).removed).toEqual([]);
  });
});

describe('uploads left behind', () => {
  async function folder(name: string, touched: number) {
    const full = path.join(dir, 'uploads', name);
    await mkdir(full, { recursive: true });
    await writeFile(path.join(full, 'a.png'), 'png');
    await utimes(full, touched / 1000, touched / 1000);
  }

  it('go with a purged session a day on; a live session\'s, a fresh one, notes\' and anything odd stay', async () => {
    await folder(LIVE, OLD);
    await folder(PURGED, OLD);
    await folder(FRESH, NOW - 1000);
    await folder('notes', OLD);
    await folder('not-a-session', OLD);
    expect((await sweepUploads(deps())).removed).toEqual([PURGED]);
    const left = (await import('node:fs/promises')).readdir(path.join(dir, 'uploads'));
    expect((await left).sort()).toEqual([LIVE, FRESH, 'not-a-session', 'notes'].sort());
  });

  it('nothing to do without an uploads folder', async () => {
    expect((await sweepUploads(deps())).removed).toEqual([]);
  });
});

describe('tmux sessions nobody records', () => {
  it('are ended when left at a shell a day on; a running CLI, a recorded one or a fresh one never', async () => {
    const own = [
      { name: `hestia-${PURGED}`, createdAt: OLD, command: 'zsh', socket: 'hestia' },
      { name: `hestia-${FRESH}`, createdAt: NOW - 1000, command: 'bash', socket: 'hestia' },
      { name: 'hestia-44444444-4444-4444-8444-444444444444', createdAt: OLD, command: 'claude', socket: 'hestia' },
      { name: `hestia-${LIVE}`, createdAt: OLD, command: 'zsh', socket: 'hestia' },
    ];
    expect((await sweepStrayTmux(deps({ ownTmux: async () => own }))).removed).toEqual([`hestia-${PURGED}`]);
    // On the server it was listed on.
    expect(killed).toEqual([`hestia:hestia-${PURGED}`]);
  });
});

describe('running the clear-ups', () => {
  it('goes on past one that fails, and says which', async () => {
    const log = vi.fn();
    const results = await runChores(deps({ sessions: async () => { throw new Error('registry busy'); }, ownTmux: async () => [{ name: `hestia-${PURGED}`, createdAt: OLD, command: 'zsh', socket: 'hestia' }] }), log);
    expect(results.map((result) => result.chore)).toEqual(['log', 'uploads']);
    expect(log).toHaveBeenCalledWith('[upkeep] sweepStrayTmux failed', expect.any(Error));
  });
});

describe('the memory line', () => {
  it("sits above the heap the backend may use, by what it holds outside it, and never past 2048 MB", () => {
    const MB = 1024 * 1024;
    // V8's heap_size_limit for --max-old-space-size=768 (Node 24): 960 MB.
    expect(rssRestartMb(960 * MB)).toBe(1600);
    // --max-old-space-size=1536 (a host not reinstalled yet), and no ceiling at all (Node's own, ~4 GB): as before.
    expect(rssRestartMb(1728 * MB)).toBe(2048);
    expect(rssRestartMb(4288 * MB)).toBe(2048);
  });

  it('is crossed only after a minute over it in a row', () => {
    expect(overMemoryFor([2100, 2100, 2100, 2100, 2100], 2048, 6)).toBe(false);
    expect(overMemoryFor([2100, 2100, 2100, 2100, 2100, 2100], 2048, 6)).toBe(true);
    expect(overMemoryFor([2100, 2100, 2100, 1000, 2100, 2100, 2100], 2048, 6)).toBe(false);
  });
});

describe('the journal of clear-ups', () => {
  it('keeps them on the host across a restart, newest first', async () => {
    const file = path.join(dir, 'upkeep', 'journal.jsonl');
    const journal = new Journal(file);
    await journal.load();
    await journal.add({ at: '2026-10-28T10:00:00.000Z', chore: 'log', removed: ['hestia-api.log'] });
    await journal.add({ at: '2026-10-28T11:00:00.000Z', chore: 'tmux', removed: ['hestia-x'] });
    const again = new Journal(file);
    await again.load();
    expect(again.recent(5).map((entry) => entry.chore)).toEqual(['tmux', 'log']);
    expect((await readFile(file, 'utf-8')).trim().split('\n')).toHaveLength(2);
  });
});
