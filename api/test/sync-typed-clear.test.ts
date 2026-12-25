import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// /clear typed into Claude Code's terminal (2026-11-14): the session moves
// to the conversation that began in the same pane, going by the hook only —
// also when the cleared one never had a message (no transcript to bind; the
// first try on dev was missed so).

const OLD = 'f1ac0bbd-8d75-4b72-9dea-b45e333211bb';
const NEW = 'bad64447-1bc4-4d80-acb0-2f238ab77ac9';

let stateDir: string;
let registry: typeof import('../src/registry/index.js');
let followTypedClear: typeof import('../src/sync/typedClear.js').followTypedClear;

beforeEach(async () => {
  vi.resetModules();
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'hestia-typed-clear-'));
  process.env.HESTIA_STATE_DIR = stateDir;
  registry = await import('../src/registry/index.js');
  ({ followTypedClear } = await import('../src/sync/typedClear.js'));
});
afterEach(async () => {
  delete process.env.HESTIA_STATE_DIR;
  await rm(stateDir, { recursive: true, force: true });
});

const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
async function hookWrote(id: string, lines: Record<string, unknown>[]): Promise<void> {
  const dir = path.join(stateDir, 'cli-events', 'claude');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${id}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
}
async function launched() {
  const session = await registry.createSession('/some/project', 'proj-1');
  return (await registry.commitConversationLaunch(session.id, { provider: 'claude', runtimeId: 'claude-code', providerSessionId: OLD, providerLaunchedAt: at(60_000), launchProfile: null }))!;
}
const active = (session: Awaited<ReturnType<typeof launched>>) => session.conversations!.find((conversation) => conversation.id === session.activeConversationId);

describe('a /clear typed into the CLI', () => {
  it('moves the session to the conversation that began with a clear in the same pane, cleared before any message too', async () => {
    const session = await launched();
    await hookWrote(OLD, [
      { at: at(30_000), hook_event_name: 'SessionStart', source: 'startup', pane: '%96' },
      { at: at(5_000), hook_event_name: 'SessionEnd', reason: 'clear', pane: '%96' },
    ]);
    await hookWrote(NEW, [{ at: at(4_900), hook_event_name: 'SessionStart', source: 'clear', pane: '%96' }]);
    expect(await followTypedClear(session, active(session))).toBe(true);
    const moved = (await registry.getSession(session.id))!;
    expect(moved.providerSessionId).toBe(NEW);
    expect(active(moved)).toMatchObject({ startReason: 'clear', providerSessionId: NEW });
    // Done once: the next tick finds nothing to do.
    expect(await followTypedClear(moved, active(moved))).toBe(false);
  });

  it('leaves it alone while a move of the app\'s own is under way, a recovery too', async () => {
    const session = await launched();
    await hookWrote(OLD, [{ at: at(5_000), hook_event_name: 'SessionEnd', reason: 'clear', pane: '%96' }]);
    await hookWrote(NEW, [{ at: at(4_900), hook_event_name: 'SessionStart', source: 'clear', pane: '%96' }]);
    await registry.updateSession(session.id, { status: 'launching', resumePending: { attemptId: 'attempt-1', conversationId: session.activeConversationId!, startedAt: at(6_000) } });
    const held = (await registry.getSession(session.id))!;
    expect(await followTypedClear(held, active(held))).toBe(false);
    expect((await registry.getSession(session.id))!.providerSessionId).toBe(OLD);
  });

  it('leaves it alone when the CLI ended otherwise, or a clear began in another pane', async () => {
    const session = await launched();
    await hookWrote(OLD, [{ at: at(5_000), hook_event_name: 'SessionEnd', reason: 'prompt_input_exit', pane: '%96' }]);
    await hookWrote(NEW, [{ at: at(4_900), hook_event_name: 'SessionStart', source: 'clear', pane: '%96' }]);
    expect(await followTypedClear(session, active(session))).toBe(false);
    await hookWrote(OLD, [{ at: at(5_000), hook_event_name: 'SessionEnd', reason: 'clear', pane: '%96' }]);
    await hookWrote(NEW, [{ at: at(4_900), hook_event_name: 'SessionStart', source: 'clear', pane: '%12' }]);
    expect(await followTypedClear(session, active(session))).toBe(false);
    expect((await registry.getSession(session.id))!.providerSessionId).toBe(OLD);
  });
});
