// 測試：資料夾改名、根目錄改變後，Hestia 對 Claude Code 與 Codex 紀錄檔的讀法（CLI 改版時由 cli-compat.mjs 跑）
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexAdapter } from '../../src/providers/codex.js';
import { claudeProjectDirName } from '../../src/runtimes/claude-outside.js';

// What Hestia leans on when a folder is renamed or a project's root
// changes (docs/plans/project-roots.md B5),
// none of it a documented interface of the CLIs
// (docs/reference/cli-version-alignment.md):
// - Claude Code names a conversation's folder after its path, every
//   character not a letter or digit (a CJK one, a space) a `-`
//   (../fixtures/conversation-relocation/claude.folder-name-cjk.2.1.353.json,
//   taken from Claude Code 2.1.353 in a temp config dir);
// - Codex keeps the folder it began in on session_meta and resumes from a
//   new one into the same rollout, only turn_context saying the new folder
//   (codex.renamed-resume.0.171.0.jsonl: an isolated tmux, a temp
//   CODEX_HOME, the folder renamed a → b between the two turns): Hestia
//   finds it again by the session's earlier folders (priorCwds).
// scripts/cli-compat.mjs runs this folder again when an installed CLI's
// version is new, with that version's own transcripts on this host
// (HESTIA_COMPAT_<CLI>_TRANSCRIPTS, nothing of them committed): each one
// must still read as the samples do.

const FIXTURES = fileURLToPath(new URL('../fixtures/conversation-relocation/', import.meta.url));
const COMPAT = JSON.parse(readFileSync(new URL('./compat.json', import.meta.url), 'utf-8')) as Record<string, { fixtures: string }>;

describe(`Claude Code ${COMPAT.claude!.fixtures}: a conversation's folder name`, () => {
  it('turns each character not a letter or digit, CJK and spaces too, into one `-`', () => {
    const sample = JSON.parse(readFileSync(path.join(FIXTURES, `claude.folder-name-cjk.${COMPAT.claude!.fixtures}.json`), 'utf-8')) as { cwd: string; dir: string };
    expect(sample.cwd).toContain('輸入法 app');
    expect(claudeProjectDirName(sample.cwd)).toBe(sample.dir);
  });
});

describe(`Codex ${COMPAT.codex!.fixtures}: resumed after its folder was renamed`, () => {
  let root: string;
  let rollout: string;
  const id = '01a28e20-c6b5-7761-9c25-13932ed4fffb';
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'hestia-codex-compat-'));
    rollout = path.join(root, '2026', '12', '19', `rollout-2026-12-19T19-47-22-${id}.jsonl`);
    await mkdir(path.dirname(rollout), { recursive: true });
    await writeFile(rollout, await readFile(path.join(FIXTURES, `codex.renamed-resume.${COMPAT.codex!.fixtures}.jsonl`)));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('keeps the first folder on session_meta and the new one on the later turn_context', async () => {
    const rows = (await readFile(rollout, 'utf-8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { type: string; payload: { cwd?: string } });
    expect(rows.filter((row) => row.type === 'session_meta').map((row) => row.payload.cwd)).toEqual(['/w/a']);
    expect(rows.filter((row) => row.type === 'turn_context').map((row) => row.payload.cwd)).toEqual(['/w/a', '/w/b']);
  });

  it('is found from the new folder by the session\'s earlier one, and not without it', async () => {
    const opts = { cwd: '/w/b', providerSessionId: id, launchedAfter: '2026-12-19T00:00:00.000Z', conversationRoot: root };
    await expect(codexAdapter.locateSessionFile({ ...opts, priorCwds: ['/w/a'] })).resolves.toMatchObject({ status: 'resolved', file: rollout });
    await expect(codexAdapter.locateSessionFile(opts)).resolves.toEqual({ status: 'not_found' });
  });
});

// This host's own transcripts of a new version, when cli-compat.mjs hands them in.
const REPORT = process.env.HESTIA_COMPAT_REPORT;
const live = (cli: 'CLAUDE' | 'CODEX') => ({
  version: process.env[`HESTIA_COMPAT_${cli}_VERSION`],
  files: (process.env[`HESTIA_COMPAT_${cli}_TRANSCRIPTS`] ?? '').split(path.delimiter).filter(Boolean),
});
/** Adds to what the run's other live tests read (the same report file). */
function report(read: number) {
  if (!REPORT) return;
  const before = existsSync(REPORT) ? (JSON.parse(readFileSync(REPORT, 'utf-8')) as { read?: number }).read ?? 0 : 0;
  writeFileSync(REPORT, `${JSON.stringify({ read: before + read })}\n`);
}
const firstRecordWith = (file: string, key: 'cwd') => {
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const value = row[key] ?? (row.payload as Record<string, unknown> | undefined)?.[key];
      if (typeof value === 'string') return value;
    } catch { /* a line being written */ }
  }
  return null;
};

const claudeLive = live('CLAUDE');
describe.runIf(claudeLive.version && claudeLive.files.length)(`Claude Code ${claudeLive.version}: this host's own conversations`, () => {
  it('sit in the folder their recorded cwd names (a subagent\'s, in its conversation\'s)', () => {
    const problems: string[] = [];
    let read = 0;
    for (const file of claudeLive.files) {
      const cwd = firstRecordWith(file, 'cwd');
      if (!cwd || path.basename(path.dirname(file)) === 'subagents') continue;
      // The name Claude shortens past 200 characters isn't one Hestia moves.
      if (claudeProjectDirName(cwd).length > 200) continue;
      if (path.basename(path.dirname(file)) !== claudeProjectDirName(cwd)) problems.push(`${path.basename(file)}: recorded ${cwd}, kept in ${path.basename(path.dirname(file))}`);
      else read += 1;
    }
    report(read);
    expect(problems).toEqual([]);
  });
});

const codexLive = live('CODEX');
describe.runIf(codexLive.version && codexLive.files.length)(`Codex ${codexLive.version}: this host's own rollouts`, () => {
  it('each begins with a session_meta naming its id and folder', () => {
    const problems: string[] = [];
    let read = 0;
    for (const file of codexLive.files) {
      const first = JSON.parse(readFileSync(file, 'utf-8').split('\n')[0] ?? '{}') as { type?: string; payload?: { id?: unknown; cwd?: unknown } };
      if (first.type !== 'session_meta' || typeof first.payload?.id !== 'string' || typeof first.payload.cwd !== 'string') problems.push(`${path.basename(file)}: no session_meta with id and cwd first`);
      else if (!path.basename(file).endsWith(`${first.payload.id}.jsonl`)) problems.push(`${path.basename(file)}: session_meta names ${first.payload.id}`);
      else read += 1;
    }
    report(read);
    expect(problems).toEqual([]);
  });
});
