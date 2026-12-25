import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Janus source against a fake `janus` (a script answering each
// subcommand), through the core's registry, as the backend runs it.
describe('Janus discovery integration', () => {
  let root: string;
  let janusPath: string;
  let home: string;
  let service: typeof import('../../../src/launch-profiles/index.js');
  let accounts: typeof import('../../../src/account-status/accounts.js');
  let ids: typeof import('../../../src/accounts/ids.js');
  let registry: typeof import('../../../src/accounts/registry.js');
  let janusSource: typeof import('../../../src/extensions/janus/source.js');
  let host: import('../../../src/module-host/types.js').ModuleHost;

  // Each run is logged (one line per subcommand) before it answers. No
  // `manage` answer: an older Janus, which exits with an error for it.
  const writeJanus = async (answers: { manage?: string; paths?: string; list?: string; sleep?: number }) => {
    const reply = (text: string | undefined) => (text === undefined ? 'exit 3' : `printf '%s\\n' '${text}'`);
    await writeFile(janusPath, `#!/bin/sh\necho "$1 $2" >> '${path.join(root, 'runs.log')}'\n${answers.sleep ? `sleep ${answers.sleep}\n` : ''}case "$1" in\n  manage) ${answers.manage === undefined ? 'exit 2' : `[ "$2" = list ] && ${reply(answers.manage)}`} ;;\n  paths) ${reply(answers.paths)} ;;\n  list) ${reply(answers.list)} ;;\n  *) exit 2 ;;\nesac\n`, 'utf8');
    await chmod(janusPath, 0o755);
  };
  const runs = async () => (await readFile(path.join(root, 'runs.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

  beforeEach(async () => {
    vi.resetModules();
    root = await mkdtemp(path.join(os.tmpdir(), 'janus-source-test-'));
    janusPath = path.join(root, 'bin', 'janus');
    home = path.join(root, 'profiles', 'work', 'codex');
    await mkdir(path.join(home, 'sessions'), { recursive: true });
    await mkdir(path.dirname(janusPath), { recursive: true });
    process.env.HESTIA_STATE_DIR = path.join(root, 'state');
    process.env.HESTIA_JANUS_BIN = janusPath;
    service = await import('../../../src/launch-profiles/index.js');
    accounts = await import('../../../src/account-status/accounts.js');
    ids = await import('../../../src/accounts/ids.js');
    registry = await import('../../../src/accounts/registry.js');
    janusSource = await import('../../../src/extensions/janus/source.js');
    host = (await import('../../../src/module-host/ports.js')).createModuleHost();
    registry.registerAccountSource(janusSource.createJanusSource(host));
  });

  afterEach(async () => {
    delete process.env.HESTIA_STATE_DIR;
    delete process.env.HESTIA_JANUS_BIN;
    await rm(root, { recursive: true, force: true });
  });

  const manageRow = (extra: Record<string, unknown> = {}) => ({
    name: 'work', provider: 'codex', command: 'codex-work', home, source: 'janus', label: 'Team', state: 'ready', installed: true, commandReady: true,
    conversation_root: path.join(home, 'sessions'), ...extra,
  });

  it('reads a Janus with the manage protocol once, for the launch options and the accounts alike', async () => {
    await writeJanus({ manage: JSON.stringify({ protocolVersion: 1, profiles: [manageRow(), manageRow({ name: 'later', provider: 'claude', home: '/h/later', state: 'missing', commandReady: false })] }) });
    const catalog = await service.getLaunchProfileCatalog(true);
    expect(catalog.profiles.filter((p) => p.source === 'janus')).toEqual([expect.objectContaining({ id: ids.launchProfileIdFor('janus', 'codex', 'work'), label: 'codex · Team', profileName: 'work', executable: janusPath })]);
    expect(catalog).toMatchObject({ problems: [], extraSourcesAvailable: true });
    const listed = await accounts.listAccounts();
    expect(listed.accounts.filter((a) => a.source === 'janus').map((a) => [a.id, a.launch])).toEqual([
      ['janus:codex:work', [janusPath, 'run', 'work']], ['janus:claude:later', [janusPath, 'run', 'later']],
    ]);
    const found = await registry.listSourceAccounts();
    expect(found.accounts.find((a) => a.id === 'janus:claude:later')).toMatchObject({ command: 'codex-work', commandReady: false, launchable: false });
    expect(await runs()).toEqual(['manage list']);
  });

  it('reads a Janus Agy account (Janus says `agy`) as a launchable Gemini · Agy account in its own HOME', async () => {
    const agyHome = path.join(root, 'profiles', 'agy-work');
    const conversations = path.join(agyHome, '.gemini', 'antigravity-cli', 'conversations');
    await mkdir(conversations, { recursive: true });
    await writeJanus({ manage: JSON.stringify({ protocolVersion: 1, profiles: [manageRow({ name: 'agy-work', provider: 'agy', command: 'agy-work', home: agyHome, label: 'Jen', conversation_root: conversations })] }) });
    const catalog = await service.getLaunchProfileCatalog(true);
    expect(catalog.profiles.filter((p) => p.source === 'janus')).toEqual([expect.objectContaining({ id: ids.launchProfileIdFor('janus', 'gemini', 'agy-work'), provider: 'gemini', runtimeId: 'agy', profileName: 'agy-work' })]);
    const found = await registry.listSourceAccounts();
    expect(found.accounts.find((a) => a.source === 'janus')).toMatchObject({ id: 'janus:gemini:agy-work', provider: 'gemini', runtimeId: 'agy', launchable: true });
  });

  it('creates an Agy account by the name Janus knows it by', async () => {
    const agyHome = path.join(root, 'profiles', 'agy-new');
    const conversations = path.join(agyHome, '.gemini', 'antigravity-cli', 'conversations');
    await mkdir(conversations, { recursive: true });
    const row = JSON.stringify({ name: 'agy-new', provider: 'agy', command: 'agy-new', home: agyHome, source: 'janus', label: 'New', state: 'ready', conversation_root: conversations });
    await writeFile(janusPath, `#!/bin/sh\necho "$*" >> '${path.join(root, 'runs.log')}'\nprintf '%s\\n' '${row}'\n`, 'utf8');
    await chmod(janusPath, 0o755);
    const created = await janusSource.createJanusSource(host).manage!.create({ provider: 'gemini', name: 'agy-new', label: 'New', command: 'agy-new' });
    expect(await runs()).toEqual(['manage create --provider agy --name agy-new --label New --command agy-new']);
    expect(created).toMatchObject({ provider: 'gemini', runtimeId: 'agy', launchable: true });
  });

  it("answers manage nonsense as a problem, without falling back", async () => {
    await writeJanus({ manage: 'not-json', paths: '[]', list: '[]' });
    expect((await service.getLaunchProfileCatalog(true)).problems).toEqual([{ source: 'janus', code: 'invalid_output' }]);
    await writeJanus({ manage: JSON.stringify({ protocolVersion: 2, profiles: [] }), paths: '[]', list: '[]' });
    expect((await service.getLaunchProfileCatalog(true)).problems).toEqual([{ source: 'janus', code: 'invalid_output' }]);
    expect((await runs()).filter((run) => !run.startsWith('manage'))).toEqual([]);
  });

  it('gives up on a Janus that takes too long', async () => {
    await writeJanus({ manage: JSON.stringify({ protocolVersion: 1, profiles: [] }), sleep: 5 });
    expect(await janusSource.listJanusAccounts(host, janusPath, { timeoutMs: 100 })).toEqual({ accounts: [], available: true, problem: { code: 'timeout' } });
  });

  it("ignores the janus an old launch-profiles.json recorded", async () => {
    await mkdir(path.join(root, 'state'), { recursive: true });
    await writeFile(path.join(root, 'state', 'launch-profiles.json'), JSON.stringify({
      version: 1, native: { claude: { executable: 'claude', args: [] }, codex: { executable: 'codex', args: [] }, gemini: { executable: 'gemini', args: [] } },
      janus: { lastDiscoveredAt: null, profiles: [{ source: 'janus', provider: 'codex', name: 'work', state: 'ready', home, conversation_root: path.join(home, 'sessions'), janusExecutable: '/elsewhere/janus' }] },
    }));
    await writeJanus({ manage: JSON.stringify({ protocolVersion: 1, profiles: [manageRow()] }) });
    const profile = (await service.getLaunchProfileCatalog(true)).profiles.find((p) => p.source === 'janus');
    expect(profile).toMatchObject({ executable: janusPath });
  });

  // A Janus older than `manage` (it fails that command): `paths` and `list`.
  it('offers checked accounts as launch options, and only the native ones when Janus answers nonsense', async () => {
    const payload = JSON.stringify([{ name: 'work', provider: 'codex', label: 'Team', home, conversation_root: path.join(home, 'sessions') }]);
    await writeJanus({ paths: payload, list: '[]' });
    const found = await service.getLaunchProfileCatalog(true);
    const option = found.profiles.find((profile) => profile.id === ids.launchProfileIdFor('janus', 'codex', 'work'));
    expect(option).toMatchObject({ source: 'janus', profileName: 'work', label: 'codex · Team', runtimeId: 'codex-cli' });
    expect(found).toMatchObject({ problems: [], extraSourcesAvailable: true });

    await writeJanus({ paths: 'not-json', list: '[]' });
    const failed = await service.getLaunchProfileCatalog(true);
    expect(failed.profiles.map((profile) => profile.id)).toEqual(['native:claude', 'native:codex', 'native:agy']);
    expect(failed.profiles.find((profile) => profile.id === 'native:agy')).toMatchObject({ provider: 'gemini', runtimeId: 'agy', executable: 'agy' });
    expect(failed.problems).toEqual([{ source: 'janus', code: 'invalid_output' }]);
    expect(JSON.stringify(failed)).not.toContain(janusPath);
  });

  it('keeps all native choices when Janus is absent, which is not a problem', async () => {
    process.env.HESTIA_JANUS_BIN = path.join(root, 'missing-janus');
    const found = await service.getLaunchProfileCatalog(true);
    expect(found.profiles.map((profile) => profile.id)).toEqual(['native:claude', 'native:codex', 'native:agy']);
    expect(found).toMatchObject({ problems: [], extraSourcesAvailable: false });
    expect((await accounts.listAccounts()).accounts.every((a) => a.source === 'native')).toBe(true);
  });

  it('probes every Janus account (launchable or not) through `janus run`, and the native ones from their runtimes', async () => {
    await writeJanus({
      paths: JSON.stringify([{ name: 'work', provider: 'codex', home, conversation_root: path.join(home, 'sessions') }]),
      list: JSON.stringify([
        { source: 'janus', name: 'work', provider: 'codex', command: 'codex-work', home, state: 'ready' },
        { source: 'janus', name: 'later', provider: 'claude', home: '/h/later', state: 'disabled' },
        { source: 'native', name: 'default', provider: 'codex', command: 'codex', home: '/somewhere/else', state: 'external' },
      ]),
    });
    const { accounts: found, janusAvailable } = await accounts.listAccounts();
    expect(janusAvailable).toBe(true);
    const janus = found.filter((a) => a.source === 'janus');
    const bin = janusPath;
    expect(janus.map((a) => [a.id, a.launch])).toEqual([
      ['janus:codex:work', [bin, 'run', 'work']],
      ['janus:claude:later', [bin, 'run', 'later']],
    ]);
    // Janus's own view of the native home no longer counts.
    expect(found.find((a) => a.id === 'native:codex:default')?.home).not.toBe('/somewhere/else');
  });
});
