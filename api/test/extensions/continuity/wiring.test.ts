import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HANDOFF_PROMPTS } from '../../../src/extensions/continuity/policy.js';
import type { ContinuityPorts } from '../../../src/extensions/continuity/ports.js';
import { continuityPorts, isHandoffRequest, sendOutcomeOf, type ContinuityHost } from '../../../src/extensions/continuity/wiring.js';
import { mkdirPrivate, writePrivateFile } from '../../../src/files/privateFile.js';
import type { ModuleSession } from '../../../src/module-host/types.js';
import { stubModuleHost } from '../../support/module-host.js';

// The host as an empty one, but for the session's folder, its conversation and really writing files.
let cwd: string;
let turns: { index: number; user: { text: string; at: string | null }; assistant: { text: string; at: string | null } }[];
let ports: ContinuityPorts;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), 'continuity-wiring-'));
  turns = [];
  const host = stubModuleHost({
    sessions: { get: async (id) => ({ id, cwd }) as ModuleSession },
    files: { mkdirPrivate, writePrivate: writePrivateFile },
  }) as ContinuityHost;
  host.conversations = {
    ofSession: async () => [{ conversationId: 'c1', turns }],
    places: async () => ({ archiveFile: null, transcriptFile: null, transcriptFormat: null, recapFile: null }),
  } as never;
  ports = continuityPorts(host);
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

describe('briefs', () => {
  it('live in .hestia/handoffs, a folder git ignores, written and read back', async () => {
    const { file, absolute } = await ports.prepareBrief('s1', '0123456789abcdef');
    expect(file).toMatch(/^\.hestia\/handoffs\/\d{8}-\d{6}Z-01234567\.md$/);
    expect(absolute).toBe(path.join(cwd, file));
    expect(await readFile(path.join(cwd, '.hestia', '.gitignore'), 'utf-8')).toBe('*\n');
    expect(await ports.findBrief('s1', file)).toBeNull();
    await ports.writeBrief('s1', file, '# brief');
    expect(await ports.findBrief('s1', file)).toBe('# brief');
  });

  it('one written in the wrong place, even under a mangled name, is moved into place', async () => {
    const { file } = await ports.prepareBrief('s1', 'dc6ee9c1aaaaaaaa');
    // What Codex 0.160.0 did with a request whose head was lost.
    const stray = path.join(cwd, `${path.basename(file).slice(1)}`);
    await writeFile(stray, '# 寫錯地方');
    expect(await ports.findBrief('s1', file)).toBe('# 寫錯地方');
    expect(await readFile(path.join(cwd, file), 'utf-8')).toBe('# 寫錯地方');
    await expect(readFile(stray, 'utf-8')).rejects.toThrow();
  });

  it('one level down counts too; a conversation file an older version wrote beside it does not', async () => {
    const { file } = await ports.prepareBrief('s1', 'abcdef0123456789');
    await mkdir(path.join(cwd, 'docs'));
    await writeFile(path.join(cwd, 'docs', path.basename(file)), '# 在 docs 裡');
    expect(await ports.findBrief('s1', file)).toBe('# 在 docs 裡');
    const other = await ports.prepareBrief('s1', '1111111122222222');
    await writeFile(path.join(cwd, path.basename(other.file).replace(/\.md$/, '.conversation.md')), 'x');
    expect(await ports.findBrief('s1', other.file)).toBeNull();
  });

  it('the system\'s brief points at the conversation and writes no copy of it', async () => {
    turns = [
      { index: 1, user: { text: '幫我加上登入頁', at: null }, assistant: { text: '好', at: null } },
      { index: 2, user: { text: '再加上登出', at: null }, assistant: { text: '做到一半', at: null } },
    ];
    const { file } = await ports.prepareBrief('s1', 'abcdef0123456789');
    const brief = await ports.mechanicalBrief('s1', {
      fromConversationId: 'c1', fromProfileId: null, briefFile: file, trigger: 'manual', toLabel: 'Codex', briefSource: 'mechanical', briefNote: null, interruptedAt: null,
    } as never);
    expect(brief).toContain('hestia agent read s1 --conversation c1');
    expect(brief).toContain('> 再加上登出');
    expect(await readdir(path.join(cwd, '.hestia', 'handoffs'))).toEqual([]);
    await expect(readFile(path.join(cwd, file.replace(/\.md$/, '.conversation.md')), 'utf-8')).rejects.toThrow();
  });

  it('nothing outside that folder', async () => {
    await expect(ports.writeBrief('s1', '../escape.md', 'x')).rejects.toThrow(/not a handoff brief/);
    await expect(ports.writeBrief('s1', '.hestia/handoffs/../../x.md', 'x')).rejects.toThrow(/not a handoff brief/);
    await expect(ports.writeBrief('s1', '.hestia/handoffs/x.sh', 'x')).rejects.toThrow(/not a handoff brief/);
  });
});

describe('what a send came to', () => {
  it('held is tried again; refused has failed, with why; typing it threw is thrown on', () => {
    expect(sendOutcomeOf({ status: 'sent', queued: true })).toEqual({ status: 'sent' });
    expect(sendOutcomeOf({ status: 'held', reason: 'interaction_pending' })).toEqual({ status: 'blocked', reason: 'interaction_pending' });
    expect(sendOutcomeOf({ status: 'not_running', message: 'session is dead' })).toEqual({ status: 'failed', reason: 'session is dead' });
    expect(() => sendOutcomeOf({ status: 'failed', code: 'send_failed', message: 'tmux is gone' })).toThrow('tmux is gone');
  });
});

describe('isHandoffRequest', () => {
  const request = HANDOFF_PROMPTS.writeBrief('/p/.hestia/handoffs/20261005-024513Z-dc6ee9c1.md');
  it('the request, whole or with its head lost', () => {
    expect(isHandoffRequest(request)).toBe(true);
    expect(isHandoffRequest(request.slice(request.indexOf('0261005')))).toBe(true);
  });
  it('not the work itself', () => {
    expect(isHandoffRequest('請建立 calc.py，裡面有 add 和 multiply 兩個函式')).toBe(false);
    expect(isHandoffRequest('')).toBe(false);
  });
});
