import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { __resetAccountSourcesForTests, registerAccountSource, snapshotAccountCommand } from '../../../src/accounts/registry.js';
import { createJanusSource } from '../../../src/extensions/janus/source.js';
import { createModuleHost } from '../../../src/module-host/ports.js';
import { getLaunchProfileCatalog } from '../../../src/launch-profiles/index.js';
import { agyRuntime } from '../../../src/runtimes/agy.js';
import { claudeCodeRuntime } from '../../../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../../../src/runtimes/codex-cli.js';
import { buildLaunchCommand, snapshotLaunchProfile } from '../../../src/runtimes/launch.js';
import { profileCommand } from '../../../src/runtimes/model-switch.js';
import type { LaunchProfileSnapshot } from '../../../src/records/types.js';

const exec = promisify(execFile);
const SID = 'a13782f4-715f-4abc-9233-2207319a1234';

// A conversation recorded before account sources, with the versioned path
// janus had then (realpath of ~/.local/bin/janus).
const OLD_SNAPSHOT: LaunchProfileSnapshot = {
  id: 'janus:old', provider: 'claude', runtimeId: 'claude-code', source: 'janus', profileName: 'claude-mad',
  home: '/h/claude-mad', conversationRoot: '/h/claude-mad/projects', delegate: { kind: 'janus', executable: '/old/versions/0.1/bin/janus' },
};
const resume = { kind: 'resume', providerSessionId: SID } as const;
const RESUME_TAIL = ['run', 'claude-mad', '--resume', SID];
const CLAUDE_ENV = ['env', 'CLAUDE_CODE_DISABLE_AGENT_VIEW=1', 'DISABLE_AUTOUPDATER=1'];

afterEach(() => { __resetAccountSourcesForTests(); vi.unstubAllEnvs(); });

describe('an old-format Janus snapshot', () => {
  let temp: string;
  beforeAll(async () => { temp = await mkdtemp(path.join(os.tmpdir(), 'hestia-janus-launch-')); });
  afterAll(async () => { await rm(temp, { recursive: true, force: true }); });

  const program = async (name: string) => {
    const file = path.join(temp, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '#!/bin/sh\nexit 0\n');
    await chmod(file, 0o755);
    return file;
  };

  it("resumes with the janus found now, not the version it recorded", async () => {
    const current = await program('current/janus');
    vi.stubEnv('HESTIA_JANUS_BIN', current);
    registerAccountSource(createJanusSource(createModuleHost()));
    const account = await snapshotAccountCommand(OLD_SNAPSHOT);
    expect(account).toEqual({ ok: true, command: { argv: [current, 'run', 'claude-mad'], env: {}, unsetEnv: [] } });
    expect(buildLaunchCommand(claudeCodeRuntime, OLD_SNAPSHOT, '/p', resume, account.ok ? account.command : null)?.argv)
      .toEqual([...CLAUDE_ENV, current, ...RESUME_TAIL]);
  });

  it('starts and resumes an Agy account through `janus run`, with Agy\'s own arguments after it', () => {
    const snapshot: LaunchProfileSnapshot = {
      id: 'janus:gemini:agy-jen', provider: 'gemini', runtimeId: 'agy', source: 'janus', profileName: 'agy-jen',
      home: '/h/agy-jen', conversationRoot: '/h/agy-jen/.gemini/antigravity-cli/conversations', delegate: { kind: 'janus', executable: '/bin/janus' },
    };
    const account = { argv: ['/bin/janus', 'run', 'agy-jen'], env: {}, unsetEnv: [] };
    const fresh = buildLaunchCommand(agyRuntime, snapshot, '/p', { kind: 'fresh' }, account)?.argv;
    expect(fresh?.slice(-3)).toEqual(['/bin/janus', 'run', 'agy-jen']);
    expect(fresh).not.toContain('agy');
    expect(buildLaunchCommand(agyRuntime, snapshot, '/p', resume, account)?.argv.slice(-4)).toEqual(['/bin/janus', 'run', 'agy-jen', `--conversation=${SID}`]);
  });

  it('falls back to the recorded janus when none is found now', async () => {
    const recorded = await program('versions/0.1/bin/janus');
    registerAccountSource(createJanusSource(createModuleHost()));
    const account = await snapshotAccountCommand({ ...OLD_SNAPSHOT, delegate: { kind: 'janus', executable: recorded } });
    expect(account.ok && account.command?.argv).toEqual([recorded, 'run', 'claude-mad']);
    // Neither there: nothing to run it with.
    expect(await snapshotAccountCommand(OLD_SNAPSHOT)).toEqual({ ok: false, code: 'account_unavailable' });
  });

  it('is refused with a fixed code once the Janus extension is gone', async () => {
    expect(await snapshotAccountCommand(OLD_SNAPSHOT)).toEqual({ ok: false, code: 'account_source_unavailable' });
  });

  it("refuses a name janus would read as an option", async () => {
    vi.stubEnv('HESTIA_JANUS_BIN', await program('current/janus'));
    registerAccountSource(createJanusSource(createModuleHost()));
    expect(await snapshotAccountCommand({ ...OLD_SNAPSHOT, profileName: '--help' })).toEqual({ ok: false, code: 'account_unavailable' });
  });
});

// The shipped Janus, installed in a temporary home with fake CLIs that
// print what they were started with: a launch, a resume and a CLI
// subcommand (a model list) of a Janus account, end to end. No real account.
describe('the shipped Janus, end to end', () => {
  let temp: string;
  let env: Record<string, string>;
  const run = async (argv: string[]) => (await exec(argv[0]!, argv.slice(1), { env: { ...process.env, ...env } })).stdout.trim().split('\n');

  beforeAll(async () => {
    temp = await mkdtemp(path.join(os.tmpdir(), 'hestia-janus-e2e-'));
    const fake = path.join(temp, 'fake-cli');
    await writeFile(fake, '#!/bin/sh\nprintf "%s\\n" "${CLAUDE_CONFIG_DIR:-${CODEX_HOME:-none}}" "$@"\n', { mode: 0o755 });
    // Run inside a Janus account (a CLI started by Janus), the shell already
    // has a CLI's config dir; the fake would print that one instead.
    env = { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', HOME: temp, JANUS_CONFIG_DIR: path.join(temp, 'config'), JANUS_DATA_DIR: path.join(temp, 'program'), JANUS_BIN_DIR: path.join(temp, 'bin'), JANUS_CLAUDE_BIN: fake, JANUS_CODEX_BIN: fake, JANUS_SKIP_SETUP: '1' };
    await exec('bash', [path.resolve(import.meta.dirname, '../../../scripts/install/janus.sh')], { env: { ...process.env, ...env } });
    const janus = path.join(temp, 'bin/janus');
    for (const [provider, name] of [['claude', 'claude-work'], ['codex', 'codex-work']]) {
      await exec(janus, ['manage', 'create', '--provider', provider!, '--name', name!, '--label', name!, '--command', name!], { env: { ...process.env, ...env } });
    }
  }, 60_000); // slow: creates profiles with the real janus CLI
  afterAll(async () => { await rm(temp, { recursive: true, force: true }); });

  const launchable = async (name: string) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv('HESTIA_JANUS_BIN', path.join(temp, 'bin/janus'));
    registerAccountSource(createJanusSource(createModuleHost()));
    const profile = (await getLaunchProfileCatalog(true)).profiles.find((candidate) => candidate.source === 'janus' && 'profileName' in candidate && candidate.profileName === name);
    expect(profile).toBeDefined();
    return profile!;
  };

  it('launches and resumes a Claude account as itself', async () => {
    const snapshot = snapshotLaunchProfile(claudeCodeRuntime, await launchable('claude-work'));
    expect(snapshot).toMatchObject({ source: 'janus', profileName: 'claude-work', delegate: { kind: 'janus' } });
    const account = await snapshotAccountCommand(snapshot);
    if (!account.ok) throw new Error(account.code);
    const fresh = buildLaunchCommand(claudeCodeRuntime, snapshot, temp, { kind: 'fresh' }, account.command)!;
    const [home, ...args] = await run(fresh.argv);
    expect(home).toBe(path.join(temp, 'config/profiles/claude-work'));
    expect(args).toEqual(['--session-id', fresh.providerSessionId]);
    const resumed = buildLaunchCommand(claudeCodeRuntime, snapshot, temp, resume, account.command)!;
    expect(resumed.argv.slice(0, 6)).toEqual([...CLAUDE_ENV, path.join(temp, 'bin/janus'), 'run', 'claude-work'].slice(0, 6));
    expect(await run(resumed.argv)).toEqual([home, '--resume', SID]);
  });

  it("runs a Codex account's subcommand (the model list) as that account", async () => {
    const snapshot = snapshotLaunchProfile(codexCliRuntime, await launchable('codex-work'));
    const account = await snapshotAccountCommand(snapshot);
    if (!account.ok) throw new Error(account.code);
    const command = profileCommand(snapshot, ['app-server'], { CODEX_HOME: snapshot.home! }, {}, account.command)!;
    expect(command.argv).toEqual([path.join(temp, 'bin/janus'), 'run', 'codex-work', 'app-server']);
    expect(await run(command.argv)).toEqual([path.join(temp, 'config/profiles/codex-work'), 'app-server']);
  });
});
