import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LIST_PANES_FORMAT, isHestiaSessionName, isShellCommand, paneRuntime, parseListPanes, permissionFlagsIn,
  readActivity, scanAll, scanOne, suggestProject, type ScanDeps,
} from '../../src/external-tmux/scan.js';
import { homesFor } from '../../src/runtimes/move-in.js';
import { NoServerError } from '../../src/external-tmux/servers.js';
import { claudeCodeRuntime } from '../../src/runtimes/claude-code.js';
import { codexCliRuntime } from '../../src/runtimes/codex-cli.js';
import type { LaunchProfile } from '../../src/runtimes/launch-profile.js';
import type { MoveInStrategy, OutsideHolder, OutsideIdentity, RuntimeDriver } from '../../src/runtimes/types.js';

type Resume = Extract<MoveInStrategy, { kind: 'resume' }>;
const claudeStrategy = claudeCodeRuntime.moveIn as Resume;
// Claude's strategy, its conversation (and holder) as a test says.
function withStrategy(identity: OutsideIdentity, holder?: (exceptPid?: number) => OutsideHolder, resumeLaunch?: Resume['resumeLaunch']): RuntimeDriver {
  const strategy: Resume = {
    ...claudeStrategy,
    findConversation: async () => ({ ...identity, version: '2.1.310' }),
    ...(holder ? { releaseCheck: { ...claudeStrategy.releaseCheck, holder: async ({ exceptPid }) => holder(exceptPid) } } : {}),
    ...(resumeLaunch ? { resumeLaunch } : {}),
  };
  return { ...claudeCodeRuntime, moveIn: strategy };
}

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'outside-panes');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');
const SEP = '|:hx:|';
const line = (fields: (string | number)[]) => fields.join(SEP);

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('which sessions are Hestia\'s', () => {
  it('any channel\'s or older prefix\'s `hestia…-<uuid>`, and whatever the registry holds', () => {
    expect(isHestiaSessionName('hestia-a6603561-464c-4c5b-9baa-2b0c483a74d9')).toBe(true);
    expect(isHestiaSessionName('hestia-dev-83e2834b-39e6-4220-ab4c-24f949521947')).toBe(true);
    expect(isHestiaSessionName('hestia_x-83e2834b-39e6-4220-ab4c-24f949521947')).toBe(true);
    expect(isHestiaSessionName('0')).toBe(false);
    expect(isHestiaSessionName('hestia')).toBe(false);
    expect(isHestiaSessionName('my-hestia-83e2834b-39e6-4220-ab4c-24f949521947')).toBe(false);
    expect(isHestiaSessionName('work', new Set(['work']))).toBe(true);
  });
});

describe('list-panes', () => {
  it('asks for every field with a separator tmux prints as it is', () => {
    expect(LIST_PANES_FORMAT.split(SEP)).toHaveLength(11);
    expect(LIST_PANES_FORMAT).not.toContain('\t');
  });

  it('reads each pane, and skips a line it can\'t split', () => {
    const out = [
      line(['0', 1, 0, 'zsh', 0, '%0', 36870, '2.1.309', '/w/typhoon', 1, 1]),
      line(['a|:hx:|b', 0, 0, 'x', 0, '%1', 1, 'zsh', '/', 1, 1]),
      line(['s', 0, 2, 'win', 1, 'bad', 2, 'zsh', '/', 2, 3]),
    ].join('\n');
    expect(parseListPanes(out)).toEqual([{
      tmuxSession: '0', attached: true, windowIndex: 0, windowName: 'zsh', paneIndex: 0, paneId: '%0', panePid: 36870,
      reported: '2.1.309', cwd: '/w/typhoon', panesInWindow: 1, windowsInSession: 1,
    }]);
  });

  it('knows a shell, a login shell included', () => {
    expect(isShellCommand('zsh')).toBe(true);
    expect(isShellCommand('-bash')).toBe(true);
    expect(isShellCommand('vim')).toBe(false);
  });
});

describe('the CLI in a pane', () => {
  const drivers = [claudeCodeRuntime, codexCliRuntime];
  const rows = [
    { pid: 100, ppid: 1, comm: 'zsh', args: '-zsh' },
    { pid: 101, ppid: 100, comm: 'claude', args: 'claude --dangerously-skip-permissions --model haiku' },
    { pid: 102, ppid: 101, comm: 'bash', args: 'bash -c ls' },
    { pid: 200, ppid: 1, comm: 'zsh', args: 'zsh' },
    { pid: 201, ppid: 200, comm: 'node', args: 'node /usr/lib/codex' },
    { pid: 202, ppid: 201, comm: 'codex', args: '/x/codex --dangerously-bypass-approvals-and-sandbox' },
  ];

  it('finds the CLI\'s own one process, through a wrapper too', () => {
    expect(paneRuntime(drivers, 'claude', 100, rows)).toMatchObject({ driver: claudeCodeRuntime, pid: 101 });
    expect(paneRuntime(drivers, 'node', 200, rows)).toMatchObject({ driver: codexCliRuntime, pid: 202 });
    expect(paneRuntime(drivers, 'zsh', 100, rows)).toBeNull();
    expect(paneRuntime(drivers, 'claude', null, rows)).toMatchObject({ driver: claudeCodeRuntime, pid: null });
  });

  it('names the flags that decided its permissions', () => {
    expect(permissionFlagsIn(rows[1]!.args, claudeCodeRuntime)).toEqual(['--dangerously-skip-permissions']);
    expect(permissionFlagsIn('claude --permission-mode=auto', claudeCodeRuntime)).toEqual(['--permission-mode']);
    expect(permissionFlagsIn(rows[5]!.args, codexCliRuntime)).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
    expect(permissionFlagsIn('claude', claudeCodeRuntime)).toEqual([]);
  });

  it('looks for it under the native home and every Janus account of that CLI', () => {
    const profiles = [
      { id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', label: 'Claude', source: 'native', executable: 'claude', args: [] },
      { id: 'native:codex', provider: 'codex', runtimeId: 'codex-cli', label: 'Codex', source: 'native', executable: 'codex', args: [] },
      { id: 'janus:x', provider: 'claude', label: 'work', source: 'janus', profileName: 'work', home: '/j/work', conversationRoot: '/j/work/projects', executable: 'janus' },
    ] as LaunchProfile[];
    expect(homesFor(claudeCodeRuntime, profiles)).toEqual([
      { profileId: 'native:claude', ...claudeCodeRuntime.nativeLocations() },
      { profileId: 'janus:x', home: '/j/work', conversationRoot: '/j/work/projects' },
    ]);
  });
});

describe('whether the CLI can be ended now', () => {
  it('only idle at an empty input box counts as ready', async () => {
    const plain = fixture('claude.idle-empty.2.1.310.txt');
    expect(await readActivity(claudeCodeRuntime, plain, fixture('claude.idle-empty.2.1.310.ansi.txt'), null)).toBe('ready');
    expect(await readActivity(claudeCodeRuntime, fixture('claude.draft.2.1.310.txt'), fixture('claude.draft.2.1.310.ansi.txt'), null)).toBe('input');
    expect(await readActivity(claudeCodeRuntime, '✶ Noodling… (esc to interrupt)\n', '', null)).toBe('replying');
    expect(await readActivity(codexCliRuntime, fixture('codex.idle-empty.0.163.0.txt'), fixture('codex.idle-empty.0.163.0.ansi.txt'), null)).toBe('ready');
    expect(await readActivity(codexCliRuntime, fixture('codex.draft.0.163.0.txt'), fixture('codex.draft.0.163.0.ansi.txt'), null)).toBe('input');
    expect(await readActivity(codexCliRuntime, 'something else', '', null)).toBe('unknown');
  });
});

describe('the project a folder goes in', () => {
  const projects = [
    { id: 'p1', name: 'work', root: '/w', links: [] },
    { id: 'p2', name: 'app', root: '/w/app', links: [] },
    { id: 'p3', name: 'app too', root: '/w/app', links: [] },
  ];
  it('the closest project path, as hestia open picks it', () => {
    expect(suggestProject(projects, '/w/lib')).toEqual({ kind: 'existing', projectId: 'p1', name: 'work' });
    expect(suggestProject(projects, '/w/app/src')).toEqual({ kind: 'choose', options: [{ projectId: 'p2', name: 'app' }, { projectId: 'p3', name: 'app too' }] });
    expect(suggestProject(projects, '/elsewhere/typhoon')).toEqual({ kind: 'new', name: 'typhoon' });
  });
});

describe('scanning the outside servers', () => {
  function deps(overrides: Partial<ScanDeps> & { panes?: string; identity?: OutsideIdentity; screen?: [string, string] } = {}): ScanDeps {
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'hestia-scan-'));
    dirs.push(cwd);
    const identity = overrides.identity;
    const driver: RuntimeDriver = identity ? withStrategy(identity) : claudeCodeRuntime;
    const panes = overrides.panes ?? [
      line(['0', 1, 0, 'zsh', 0, '%0', 100, 'claude', cwd, 1, 1]),
      line(['hestia-dev-83e2834b-39e6-4220-ab4c-24f949521947', 0, 0, 'x', 0, '%3', 300, 'claude', cwd, 1, 1]),
      line(['notes', 0, 0, 'zsh', 0, '%4', 400, 'zsh', cwd, 2, 1]),
    ].join('\n');
    const [plain, ansi] = overrides.screen ?? [fixture('claude.idle-empty.2.1.310.txt'), fixture('claude.idle-empty.2.1.310.ansi.txt')];
    return {
      run: async (_socket, args) => {
        if (args[0] === 'list-panes') return panes;
        if (args[0] === 'capture-pane') return args.includes('-e') ? ansi : plain;
        return '';
      },
      servers: async () => [{ name: 'default', socketPath: '/tmp/tmux-1/default' }],
      processes: async () => [
        { pid: 100, ppid: 1, comm: 'zsh', args: 'zsh' },
        { pid: 101, ppid: 100, comm: 'claude', args: 'claude --dangerously-skip-permissions' },
        { pid: 400, ppid: 1, comm: 'zsh', args: 'zsh' },
      ],
      paneCommand: async (reported) => reported,
      drivers: () => [driver, codexCliRuntime],
      profiles: async () => [{ id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', label: 'Claude Code', source: 'native', executable: 'claude', args: [] }] as LaunchProfile[],
      sessions: async () => [],
      projects: async () => [],
      permissionMode: async () => 'auto',
      ownTmuxNames: async () => new Set(),
      ...overrides,
    };
  }

  const resolved = (file: string): OutsideIdentity => ({
    status: 'resolved', conversation: { providerSessionId: '60b0002e-474c-4264-9609-b462b98b465b', file, profileId: 'native:claude' }, cwd: '', evidence: 'pid_file',
  });

  it('lists a user\'s Claude and shell panes, never a Hestia session', async () => {
    const d = deps();
    const panes = await scanAll({ ...d, drivers: () => [withStrategy(resolved('/nonexistent.jsonl'))] });
    expect(panes.map((pane) => [pane.pane.tmuxSession, pane.pane.kind])).toEqual([['0', 'claude'], ['notes', 'shell']]);
    const claude = panes[0]!;
    expect(claude.cliPid).toBe(101);
    expect(claude.pane).toMatchObject({
      server: 'default', paneId: '%0', panePid: 100, attached: true, activity: 'ready', runtimeId: 'claude-code',
      account: { profileId: 'native:claude', label: 'Claude Code' }, permissionFlags: ['--dangerously-skip-permissions'], permissionMode: 'auto',
      conversation: { status: 'resolved', conversation: { providerSessionId: '60b0002e-474c-4264-9609-b462b98b465b' } },
    });
    // The conversation's folder (the pid file's `cwd`, '' here) is gone.
    expect(claude.pane.adopt).toEqual({ ok: false, code: 'adopt_cwd_missing' });
    expect(panes[1]!.pane).toMatchObject({ kind: 'shell', adopt: { ok: false, code: 'adopt_not_supported' }, panesInWindow: 2, projectSuggestion: { kind: 'new' } });
  });

  it('can move a pane whose conversation is known and whose folder is there', async () => {
    const d = deps();
    const cwd = (await d.run('', ['list-panes'])).split(SEP)[8]!;
    const driver = withStrategy({ ...resolved('/x.jsonl'), cwd } as OutsideIdentity);
    const [pane] = await scanAll({ ...d, drivers: () => [driver] });
    expect(pane!.pane.adopt).toEqual({ ok: true });
    expect(pane!.conversationCwd).toBe(cwd);
  });

  it('says up front when another process (Codex\'s daemon, say) holds the conversation', async () => {
    const d = deps();
    const held = withStrategy(resolved('/x.jsonl'), (exceptPid) => (exceptPid === 101 ? 'other' : 'none'));
    const [pane] = await scanAll({ ...d, drivers: () => [held] });
    expect(pane!.pane.conversation).toMatchObject({ status: 'resolved', conversation: { heldElsewhere: true, resumeThrough: 'embedded' } });
    const [other] = await scanAll({ ...d, drivers: () => [withStrategy(resolved('/x.jsonl'), () => 'none')] });
    expect(other!.pane.conversation).toMatchObject({ conversation: { heldElsewhere: false } });
    // A daemon the resume goes through doesn't stand in the way.
    const [daemon] = await scanAll({ ...d, drivers: () => [withStrategy(resolved('/x.jsonl'), () => 'daemon', (holder) => (holder === 'daemon' ? 'daemon' : 'embedded'))] });
    expect(daemon!.pane.conversation).toMatchObject({ conversation: { heldElsewhere: false, resumeThrough: 'daemon' } });
  });

  it('only offers a new session for a CLI whose strategy is open-here only', async () => {
    const d = deps();
    const [pane] = await scanAll({ ...d, drivers: () => [{ ...claudeCodeRuntime, moveIn: { kind: 'open_here_only', reason: 'x' } }] });
    expect(pane!.pane).toMatchObject({ kind: 'claude', adopt: { ok: false, code: 'adopt_not_supported' }, conversation: null });
  });

  it('says why a pane can\'t be moved: no account, no conversation', async () => {
    const noProfiles = await scanAll({ ...deps(), profiles: async () => [] });
    expect(noProfiles[0]!.pane.adopt).toEqual({ ok: false, code: 'adopt_profile_unknown' });
    const d = deps();
    const none = await scanAll({ ...d, drivers: () => [withStrategy({ status: 'candidates', candidates: [], reason: 'x' })] });
    expect(none[0]!.pane).toMatchObject({ adopt: { ok: false, code: 'adopt_conversation_unknown' }, conversation: { status: 'none' } });
  });

  it('marks a pane already moved into Hestia', async () => {
    const d = deps({ sessions: async () => [{ id: 's1', adoptedFrom: { server: 'default', tmuxSession: '0', paneId: '%4', panePid: 400, at: 'x' } }] as never });
    const panes = await scanAll(d);
    expect(panes.find((pane) => pane.pane.paneId === '%4')!.pane.adoptedInto).toEqual({ sessionId: 's1' });
  });

  it('skips a server nobody serves, and finds one pane again only if it is the same process', async () => {
    const quiet = deps({ run: async () => { throw new NoServerError('no server running'); } });
    expect(await scanAll(quiet)).toEqual([]);
    const d = deps();
    const server = { name: 'default', socketPath: '/tmp/tmux-1/default' };
    expect(await scanOne(d, server, { server: 'default', paneId: '%4', panePid: 400 })).not.toBeNull();
    expect(await scanOne(d, server, { server: 'default', paneId: '%4', panePid: 401 })).toBeNull();
    expect(await scanOne(d, server, { server: 'default', paneId: '%3', panePid: 300 })).toBeNull();
  });
});
