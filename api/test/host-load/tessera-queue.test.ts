import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { approveAsLedger, approveInRepo, findApprove, findQueueTool, findSweep, fleetHealth, heavyRunGuardCommand, parseFleetHealth, sweepWorktree } from '../../src/host-load/tessera-queue.js';
import { git } from '../support/git-repo.js';

// The one adapter to tessera-fleet's programs (host-load/tessera-queue.ts):
// a fake program records how it was run and answers as the real one does.

const made: string[] = [];
let dir = '';
afterEach(async () => { for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true }); });

/** A fake `name` (default `fleet`) in a new temp folder: records its args and cwd, prints `stdout`, exits `code`. */
async function fakeFleet(stdout: string, code = 0, name = 'fleet'): Promise<{ fleet: string; seen: () => Promise<{ args: string[]; cwd: string }> }> {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'tessera-queue-')));
  made.push(dir);
  const fleet = path.join(dir, name);
  const log = path.join(dir, 'seen');
  await writeFile(fleet, `#!/bin/sh\npwd > '${log}'\nfor a in "$@"; do echo "$a" >> '${log}'; done\nprintf '%s' '${stdout}'\necho failing >&2\nexit ${code}\n`);
  await chmod(fleet, 0o755);
  return {
    fleet,
    seen: async () => { const [cwd, ...args] = (await readFile(log, 'utf8')).trim().split('\n'); return { cwd: cwd!, args }; },
  };
}

describe("tessera-fleet's programs, behind one adapter", () => {
  it('finds heavy-run and fleet on the search path, or says none', async () => {
    const { fleet } = await fakeFleet('');
    expect(findQueueTool('fleet', dir)).toBe(fleet);
    expect(findQueueTool('heavy-run', dir)).toBeNull();
  });

  it("guards Claude Code's Bash calls with heavy-run, never failing the call", () => {
    expect(heavyRunGuardCommand("/opt/it's/heavy-run")).toBe(`'/opt/it'\\''s/heavy-run' guard --hook || true`);
  });

  it('sweeps a removed worktree, applied', async () => {
    const { fleet: heavyRun, seen } = await fakeFleet('{}', 0, 'heavy-run');
    expect(await sweepWorktree({ program: heavyRun, words: ['sweep'] }, '/w/app-ticket-1')).toEqual({ ok: true });
    expect((await seen()).args).toEqual(['sweep', '--worktree', '/w/app-ticket-1', '--apply', '--json']);
  });

  it('says why a sweep failed', async () => {
    const { fleet } = await fakeFleet('', 2);
    expect(await sweepWorktree({ program: fleet, words: ['sweep'] }, '/w/x')).toEqual({ ok: false, reason: 'exit 2: failing' });
  });

  it('approves a commit as the ledger, in its worktree, and reads whether an approval was written', async () => {
    const approved = await fakeFleet('approval / ready-to-test：通過\n', 0, 'tessera-approvals');
    expect(await approveAsLedger({ program: approved.fleet, words: ['approve'] }, 'a'.repeat(40), dir)).toBe('approved');
    expect(await approved.seen()).toEqual({ cwd: dir, args: ['approve', '--source', 'ledger', '--commit', 'a'.repeat(40)] });
    const none = await fakeFleet('tessera-approvals approve：這個專案沒有接受 ledger 的確認（專案檔的 approvals），沒有要做的\n', 0, 'tessera-approvals');
    expect(await approveAsLedger({ program: none.fleet, words: ['approve'] }, 'b'.repeat(40), dir)).toBe('nothing');
    const failing = await fakeFleet('', 1, 'tessera-approvals');
    await expect(approveAsLedger({ program: failing.fleet, words: ['approve'] }, 'c'.repeat(40), dir)).rejects.toMatchObject({ code: 1 });
  });

  it('approves in the repo\'s main checkout, also once the build\'s worktree is parked (ADR 0107)', async () => {
    const approved = await fakeFleet('approval / ready-to-test：通過\n', 0, 'tessera-approvals');
    const repo = path.join(dir, 'repo');
    const tree = path.join(dir, 'repo-ticket');
    git(dir, 'init', '-q', repo);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'worktree', 'add', '-q', '-b', 'ticket/x', tree);
    git(tree, 'commit', '-q', '--allow-empty', '-m', 'work');
    const commit = git(tree, 'rev-parse', 'HEAD');
    const command = { program: approved.fleet, words: ['approve'] };
    expect(await approveInRepo(command, commit, tree, async () => [repo])).toBe('approved');
    expect((await approved.seen()).cwd).toBe(repo);
    git(repo, 'worktree', 'remove', tree);
    expect(await approveInRepo(command, commit, tree, async () => [repo])).toBe('approved');
    expect((await approved.seen()).cwd).toBe(repo);
    await expect(approveInRepo(command, 'f'.repeat(40), tree, async () => [repo])).rejects.toThrow('no repo');
  });

  // Version skew (tessera-fleet ADR 0020 step 6, its PR #163): sweep and approve left fleet; a host whose
  // tessera-fleet is older still has only the old names. The help texts are heavy-run's own `--help`
  // before (b95f7a8) and after (55e24ec) the move.
  describe('a host on an older tessera-fleet gets the old names', () => {
    /** A folder with a fake heavy-run that prints `help` (a tessera-fleet version's own) and a fake fleet. */
    async function host(help: string | null, programs: string[] = ['fleet']): Promise<string> {
      const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'tessera-queue-host-')));
      made.push(folder);
      if (help !== null) {
        await writeFile(path.join(folder, 'help.txt'), help);
        await writeFile(path.join(folder, 'heavy-run'), `#!/bin/sh\n[ "$1" = --help ] && cat '${folder}/help.txt'\n`);
        await chmod(path.join(folder, 'heavy-run'), 0o755);
      }
      for (const name of programs) {
        await writeFile(path.join(folder, name), '#!/bin/sh\n');
        await chmod(path.join(folder, name), 0o755);
      }
      return folder;
    }
    const help = (version: string) => readFile(new URL(`../fixtures/heavy-run-help/${version}.txt`, import.meta.url), 'utf8');

    it('sweeps with heavy-run when its help lists `heavy-run sweep`', async () => {
      const folder = await host(await help('55e24ec'));
      expect(await findSweep(folder)).toEqual({ program: path.join(folder, 'heavy-run'), words: ['sweep'] });
    });

    it("sweeps with fleet when heavy-run doesn't list it (it would queue `sweep` as a command), or isn't there", async () => {
      const older = await host(await help('b95f7a8'));
      expect(await findSweep(older)).toEqual({ program: path.join(older, 'fleet'), words: ['sweep'] });
      const noHeavyRun = await host(null);
      expect(await findSweep(noHeavyRun)).toEqual({ program: path.join(noHeavyRun, 'fleet'), words: ['sweep'] });
      expect(await findSweep(await host(null, []))).toBeNull();
    });

    it('approves with tessera-approvals when it is on the path, else fleet, else none', async () => {
      const both = await host(null, ['fleet', 'tessera-approvals']);
      expect(findApprove(both)).toEqual({ program: path.join(both, 'tessera-approvals'), words: ['approve'] });
      const older = await host(null);
      expect(findApprove(older)).toEqual({ program: path.join(older, 'fleet'), words: ['approve'] });
      expect(findApprove(await host(null, []))).toBeNull();
    });
  });

  // `fleet health --all --json` as fleet printed it on quasar (tessera-fleet 7e14bea, 2026-12-11), pulsar's
  // entry replaced by the error fleet writes for a host it can't reach.
  it("reads `fleet health --all --json`: every host's needs-human records, and the hosts it couldn't read", async () => {
    const sample = await readFile(new URL('../fixtures/fleet-health/all.json', import.meta.url), 'utf8');
    const health = parseFleetHealth(sample);
    expect(health.records.map((record) => record.id).sort()).toEqual(['comet.host.github-auth', 'quasar.fleetrun1.android-emulator', 'quasar.fleetrun3.coreaudio']);
    expect(health.records.find((record) => record.id === 'comet.host.github-auth')).toEqual({
      id: 'comet.host.github-auth', host: 'comet', scope: 'host', slot: null, probe: 'github-auth',
      detectedAt: '2026-12-11T10:03:09Z', updatedAt: '2026-12-11T11:22:42Z',
      what: expect.stringContaining('HTTP 403'), tried: [], do: expect.stringContaining('gh auth refresh -h github.com -s admin:org'),
      resolvedAt: '2026-12-11T11:22:42Z',
    });
    expect(health.records.find((record) => record.id === 'quasar.fleetrun3.coreaudio')).toMatchObject({ scope: 'slot', slot: 'fleetrun3', tried: [expect.stringContaining('sim-reset'), expect.stringContaining('sim-reset')] });
    expect(health.unread).toEqual([{ host: 'pulsar', reason: 'ssh: connect to host pulsar port 22: Operation timed out' }]);
    expect(health.skipped).toEqual([]);
  });

  it('skips a record it cannot read (another version, a field missing) and says which, keeping the rest', () => {
    const good = { v: 1, kind: 'needs-human', id: 'nebula.host.disk', host: 'nebula', scope: 'host', slot: null, probe: 'disk', detectedAt: '2026-12-11T01:00:00Z', updatedAt: '2026-12-11T01:00:00Z', what: 'disk full', tried: [], do: 'free some space', resolvedAt: null };
    const health = parseFleetHealth(JSON.stringify({ v: 1, hosts: { nebula: { records: [good, { ...good, v: 2, id: 'nebula.host.v2' }, { ...good, id: 'nebula.host.nodo', do: 3 }, 'junk'] }, comet: { records: 'no' }, quasar: {} } }));
    expect(health.records).toEqual([{ id: good.id, host: 'nebula', scope: 'host', slot: null, probe: 'disk', detectedAt: good.detectedAt, updatedAt: good.updatedAt, what: 'disk full', tried: [], do: 'free some space', resolvedAt: null }]);
    expect(health.skipped).toEqual([
      { host: 'nebula', code: 'FLEET_HEALTH_RECORD_INVALID', id: 'nebula.host.v2' },
      { host: 'nebula', code: 'FLEET_HEALTH_RECORD_INVALID', id: 'nebula.host.nodo' },
      { host: 'nebula', code: 'FLEET_HEALTH_RECORD_INVALID', id: null },
      { host: 'comet', code: 'FLEET_HEALTH_HOST_INVALID', id: null },
    ]);
  });

  it('refuses output it cannot read at all, rather than saying every host is fine', () => {
    expect(() => parseFleetHealth('not json')).toThrow(/FLEET_HEALTH_UNREADABLE/);
    expect(() => parseFleetHealth(JSON.stringify({ v: 2, hosts: {} }))).toThrow(/FLEET_HEALTH_UNREADABLE/);
  });

  it('runs `fleet health --all --json`; a failing fleet rejects', async () => {
    const { fleet, seen } = await fakeFleet('{"v": 1, "hosts": {}}');
    expect(await fleetHealth(fleet)).toEqual({ records: [], unread: [], skipped: [] });
    expect((await seen()).args).toEqual(['health', '--all', '--json']);
    const failing = await fakeFleet('', 1);
    await expect(fleetHealth(failing.fleet)).rejects.toMatchObject({ code: 1 });
  });
});
