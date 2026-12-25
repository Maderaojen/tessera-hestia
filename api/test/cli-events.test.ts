import { mkdtemp, readFile, rm, writeFile, appendFile, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lifecycleLine } from '../src/cli-events/claude-hook.js';
import { claudeLifecycleEvent, claudeLifecycleSettings } from '../src/cli-events/claude.js';
import { sessionStartedIn } from '../src/cli-events/index.js';
import { lifecycleFile, pruneLifecycle, readLifecycle, turnView } from '../src/cli-events/inbox.js';
import type { CliLifecycleEvent } from '../src/cli-events/types.js';

// Claude Code's real hook input (2.1.322, test/fixtures/cli-events/): what
// the hook keeps of it, and how a turn reads from those lines.

type Fixture = { inputs: Record<string, unknown>[] };
const fixture = async (name: string): Promise<Fixture> => JSON.parse(await readFile(path.join(import.meta.dirname, 'fixtures/cli-events', name), 'utf8')) as Fixture;

/** The lines the hook would write for a fixture's inputs, one second apart. */
async function linesOf(name: string, start = Date.parse('2026-11-11T07:00:00Z')): Promise<string[]> {
  const { inputs } = await fixture(name);
  return inputs.map((input, i) => lifecycleLine(input, new Date(start + i * 1000).toISOString())?.line ?? '').filter(Boolean);
}

const events = (lines: string[]) => lines.map(claudeLifecycleEvent).filter((event): event is CliLifecycleEvent => !!event);

describe('the hook (real 2.1.322 input)', () => {
  it('keeps a turn start, its end with the reply, and the session end; never the prompt', async () => {
    const lines = await linesOf('claude.turn.2.1.322.json');
    expect(lines.join('')).not.toContain('redacted prompt');
    const read = events(lines);
    expect(read.map((event) => event.kind)).toEqual(['turn_started', 'turn_ended', 'session_ended']);
    const [start, end] = read;
    expect(start!.promptId).toBeTruthy();
    expect(end!.promptId).toBe(start!.promptId);
    expect(end!.reply).toBe('The command `echo hi` printed `hi`.');
    expect(end!.continued).toBe(false);
  });

  it('a stop hook that blocks once: two ends of the same prompt, the second continued', async () => {
    const read = events(await linesOf('claude.stop-blocked.2.1.322.json'));
    const ends = read.filter((event) => event.kind === 'turn_ended');
    expect(ends).toHaveLength(2);
    expect(ends[1]!.continued).toBe(true);
    expect(new Set(read.map((event) => event.promptId)).size).toBe(1);
    expect(ends[1]!.reply).toContain('DONE');
  });

  it('ignores what is not one of its events or has no usable session id', () => {
    expect(lifecycleLine({ hook_event_name: 'PreToolUse', session_id: 'abcdefgh-1234' }, 'x')).toBeNull();
    expect(lifecycleLine({ hook_event_name: 'Stop', session_id: '../../etc' }, 'x')).toBeNull();
    expect(lifecycleLine('nope', 'x')).toBeNull();
  });

  it('an unreadable line is skipped, not a failure', () => {
    expect(claudeLifecycleEvent('{not json')).toBeNull();
    expect(claudeLifecycleEvent(JSON.stringify({ hook_event_name: 'Stop' }))).toBeNull();
  });
});

describe('the launch settings', () => {
  it('hooks every event Hestia reads, synchronously (an async Stop is dropped at exit), writing under the given folder', () => {
    const settings = claudeLifecycleSettings('/state/cli-events/claude', process.execPath, '/node') as { hooks: Record<string, { hooks: { command: string; async?: boolean }[] }[]> };
    expect(Object.keys(settings.hooks).sort()).toEqual(['PermissionRequest', 'SessionEnd', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit']);
    const hook = settings.hooks.Stop![0]!.hooks[0]!;
    expect(hook.async).toBeUndefined();
    expect(hook.command).toContain("'/state/cli-events/claude'");
  });

  it('adds nothing when the hook is not built', () => {
    expect(claudeLifecycleSettings('/x', '/no/such/hook.js')).toBeNull();
  });
});

const at = (s: number) => new Date(Date.parse('2026-11-11T07:00:00Z') + s * 1000).toISOString();
const ev = (kind: CliLifecycleEvent['kind'], s: number, promptId: string | null, extra: Partial<CliLifecycleEvent> = {}): CliLifecycleEvent =>
  ({ kind, at: at(s), promptId, continued: false, reply: null, backgroundTasks: 0, ...extra });
const since = (s: number) => Date.parse(at(s));

describe('turnView', () => {
  it('no events: nothing seen, nothing going', () => {
    expect(turnView([], since(0))).toMatchObject({ hooksSeen: false, started: null, ended: null, openNow: false });
  });

  it('a turn started after the send and not ended yet is going (the pane must not end it)', () => {
    const view = turnView([ev('turn_started', 1, 'p1')], since(0));
    expect(view).toMatchObject({ hooksSeen: true, openNow: true, ended: null });
    expect(view.started?.promptId).toBe('p1');
  });

  it('its end with the same prompt ends it', () => {
    const view = turnView([ev('turn_started', 1, 'p1'), ev('turn_ended', 30, 'p1', { reply: 'done' })], since(0));
    expect(view.ended?.reply).toBe('done');
    expect(view.openNow).toBe(false);
  });

  it('after a stop hook made it go on, the latest end counts', () => {
    const view = turnView([ev('turn_started', 1, 'p1'), ev('turn_ended', 5, 'p1', { reply: 'a' }), ev('turn_ended', 9, 'p1', { reply: 'a b', continued: true })], since(0));
    expect(view.ended?.reply).toBe('a b');
  });

  it("the previous turn's end doesn't end the turn just sent", () => {
    const view = turnView([ev('turn_started', 1, 'p1'), ev('turn_ended', 5, 'p1'), ev('turn_started', 21, 'p2')], since(20));
    expect(view.started?.promptId).toBe('p2');
    expect(view.ended).toBeNull();
    expect(view.openNow).toBe(true);
  });

  it('a send whose start the hook has not told yet: no end is taken from an older turn', () => {
    const view = turnView([ev('turn_started', 1, 'p1'), ev('turn_ended', 5, 'p1')], since(20));
    expect(view.started).toBeNull();
    expect(view.ended).toBeNull();
  });

  it('a send whose time is unknown: the latest turn is the one going', () => {
    const view = turnView([ev('turn_started', 1, 'p1'), ev('turn_ended', 5, 'p1'), ev('turn_started', 21, 'p2')], Number.NaN);
    expect(view.started?.promptId).toBe('p2');
    expect(view.ended).toBeNull();
  });

  it('an API error ends it too', () => {
    expect(turnView([ev('turn_started', 1, 'p1'), ev('turn_failed', 3, 'p1')], since(0)).ended?.kind).toBe('turn_failed');
  });
});

describe('reading the files', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'cli-events-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('reads what was appended since the last read, and a half-written line only once whole', async () => {
    const id = 'aaaaaaaa-1111-2222-3333-444444444444';
    const file = lifecycleFile(dir, 'claude', id);
    const [start, end] = await linesOf('claude.turn.2.1.322.json');
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }));
    await writeFile(file, start!);
    expect((await readLifecycle(dir, 'claude', id)).map((event) => event.kind)).toEqual(['turn_started']);
    await appendFile(file, end!.slice(0, 20));
    expect(await readLifecycle(dir, 'claude', id)).toHaveLength(1);
    await appendFile(file, end!.slice(20));
    expect((await readLifecycle(dir, 'claude', id)).map((event) => event.kind)).toEqual(['turn_started', 'turn_ended']);
  });

  it('a session whose hook never wrote, or a CLI without one, has no events', async () => {
    expect(await readLifecycle(dir, 'claude', 'bbbbbbbb-1111')).toEqual([]);
    expect(await readLifecycle(dir, 'agy', 'bbbbbbbb-1111')).toEqual([]);
  });

  it('removes files no CLI wrote to for long', async () => {
    const old = lifecycleFile(dir, 'claude', 'cccccccc-0000');
    const fresh = lifecycleFile(dir, 'claude', 'dddddddd-0000');
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(old), { recursive: true }));
    await writeFile(old, '');
    await writeFile(fresh, '');
    const longAgo = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    await utimes(old, longAgo, longAgo);
    expect(await pruneLifecycle(dir, 14 * 24 * 3600 * 1000)).toBe(1);
  });
});

// /clear typed into the CLI (2026-11-14): the old session id ends with
// reason 'clear', a new one starts with source 'clear', in the same pane
// (real 2.1.322 input, test/fixtures/cli-events/claude.clear.2.1.322.json).
describe('a /clear typed into the CLI (real 2.1.322 input)', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'cli-events-clear-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  /** The fixture's lines as the hook writes them, in the pane it ran in, by session id. */
  async function written(pane: string | undefined, start = Date.now() - 10_000): Promise<Map<string, string[]>> {
    const { inputs } = await fixture('claude.clear.2.1.322.json');
    const files = new Map<string, string[]>();
    inputs.forEach((input, i) => {
      const kept = lifecycleLine(input, new Date(start + i * 1000).toISOString(), pane);
      if (kept) files.set(kept.sessionId, [...(files.get(kept.sessionId) ?? []), kept.line]);
    });
    return files;
  }
  async function writeAll(files: Map<string, string[]>): Promise<void> {
    await import('node:fs/promises').then((fs) => fs.mkdir(path.join(dir, 'claude'), { recursive: true }));
    for (const [id, lines] of files) await writeFile(lifecycleFile(dir, 'claude', id), lines.join(''));
  }

  it('keeps the session start and end, why each happened, and the pane; a turn\'s events carry no pane', async () => {
    const files = await written('%97');
    const [first, second] = [...files.values()].map(events);
    expect(first!.map((event) => [event.kind, event.cause, event.pane])).toEqual([['session_started', 'startup', '%97'], ['session_ended', 'clear', '%97']]);
    expect(second!.map((event) => [event.kind, event.cause])).toEqual([['session_started', 'clear'], ['session_ended', 'prompt_input_exit']]);
    expect(lifecycleLine({ hook_event_name: 'Stop', session_id: 'abcdefgh-1234' }, 'x', '%97')!.line).not.toContain('pane');
    expect(lifecycleLine({ hook_event_name: 'SessionStart', session_id: 'abcdefgh-1234', source: 'clear' }, 'x', 'not a pane')!.line).not.toContain('pane');
  });

  it('a session start alone says nothing of turns: no hook seen for them', async () => {
    const files = await written('%97');
    const first = events([...files.values()][0]!);
    expect(turnView(first, Number.NaN).hooksSeen).toBe(false);
  });

  it('finds the session that began with a clear in the same pane, after the old one ended', async () => {
    const files = await written('%97');
    const [oldId, newId] = [...files.keys()];
    await writeAll(files);
    const since = Date.now() - 60_000;
    expect(await sessionStartedIn('claude', '%97', 'clear', since, oldId!, dir)).toMatchObject({ providerSessionId: newId });
    // Another pane's clear, or a start that wasn't a clear: not it.
    expect(await sessionStartedIn('claude', '%3', 'clear', since, oldId!, dir)).toBeNull();
    expect(await sessionStartedIn('claude', '%97', 'resume', since, oldId!, dir)).toBeNull();
    // Began before the old one ended: not it.
    expect(await sessionStartedIn('claude', '%97', 'clear', Date.now() + 60_000, oldId!, dir)).toBeNull();
  });

  it('two sessions that began with a clear in the same pane are not told apart: nothing guessed', async () => {
    await writeAll(await written('%97'));
    const other = lifecycleLine({ hook_event_name: 'SessionStart', session_id: 'eeeeeeee-1111-2222-3333-444444444444', source: 'clear' }, new Date().toISOString(), '%97')!;
    await writeFile(lifecycleFile(dir, 'claude', other.sessionId), other.line);
    expect(await sessionStartedIn('claude', '%97', 'clear', Date.now() - 60_000, 'ffffffff-0000', dir)).toBeNull();
  });

  it('a CLI whose hook keeps no pane (launched before) is never matched', async () => {
    const files = await written(undefined);
    await writeAll(files);
    expect(await sessionStartedIn('claude', '%97', 'clear', Date.now() - 60_000, [...files.keys()][0]!, dir)).toBeNull();
  });
});
