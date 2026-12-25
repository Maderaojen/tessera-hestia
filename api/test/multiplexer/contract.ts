// The behavior every multiplexer promises (ADR 0079 §3): one suite, run on
// each implementation by its own test file (memory.test.ts, tmux.test.ts;
// registry.test.ts checks every registered one has a file). What only some
// can do is behind their capabilities, checked here as well.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Multiplexer } from '../../src/multiplexer/types.js';
import { isShellCommand } from '../../src/multiplexer/types.js';

export type ContractSubject = {
  multiplexer: Multiplexer;
  /** This install's session prefix, as the implementation sees it. */
  prefix: string;
  /** How long a change may take to show on the screen. */
  settleMs: number;
};

/** Whether the check comes true within `ms` (the subject's settleMs). */
function eventually(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  return vi.waitFor(async () => {
    if (!(await check().catch(() => false))) throw new Error('not yet');
  }, { timeout: ms, interval: 50 }).then(() => true, () => false);
}

export function multiplexerContract(label: string, subject: () => ContractSubject): void {
  describe(`multiplexer contract: ${label}`, () => {
    let cwd = '';
    const opened: string[] = [];
    let s: ContractSubject;
    const open = async () => {
      const name = `${s.prefix}${randomUUID()}`;
      opened.push(name);
      await s.multiplexer.openSession(name, cwd, { HESTIA_CONTRACT: '1' });
      return name;
    };
    const screenShows = (name: string, text: string) =>
      eventually(async () => (await s.multiplexer.readScreen(name)).includes(text), s.settleMs);

    beforeAll(async () => {
      s = subject();
      cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hestia-mux-contract-')));
    });
    afterAll(async () => {
      for (const name of opened) await s.multiplexer.closeSession(name);
      await rm(cwd, { recursive: true, force: true });
    });

    it('a session opened is present and listed; closed, it is gone', async () => {
      const name = await open();
      expect(await s.multiplexer.sessionPresence(name)).toBe('present');
      expect(await s.multiplexer.sessionExists(name)).toBe(true);
      expect(await s.multiplexer.listSessionNames()).toContain(name);
      expect((await s.multiplexer.listOwnSessions()).map((own) => own.name)).toContain(name);
      expect(await s.multiplexer.serverRunning()).toBe(true);
      await s.multiplexer.closeSession(name);
      expect(await s.multiplexer.sessionPresence(name)).toBe('gone');
      expect(await s.multiplexer.sessionExists(name)).toBe(false);
      expect(await s.multiplexer.listSessionNames()).not.toContain(name);
    });

    it('lists a session of another name only when told it is owned', async () => {
      const name = `other-${randomUUID()}`;
      opened.push(name);
      await s.multiplexer.openSession(name, cwd);
      expect(await s.multiplexer.listSessionNames()).not.toContain(name);
      expect(await s.multiplexer.listSessionNames(new Set([name]))).toContain(name);
    });

    it('starts at a shell in the folder it was opened in', async () => {
      const name = await open();
      expect(await eventually(async () => isShellCommand((await s.multiplexer.foregroundCommand(name)) ?? ''), s.settleMs)).toBe(true);
      expect(await s.multiplexer.workingDirectory(name)).toBe(cwd);
      const size = await s.multiplexer.screenSize(name);
      expect(size).toMatchObject({ alternate: false });
      expect(size!.cols).toBeGreaterThan(0);
      expect(size!.rows).toBeGreaterThan(0);
      expect(await s.multiplexer.sessionLiveness(name, { commands: ['no-such-cli'], wrappers: [] })).toBe('dead');
    });

    it('shows typed text on the screen, and a submitted line', async () => {
      const name = await open();
      expect(await eventually(async () => isShellCommand((await s.multiplexer.foregroundCommand(name)) ?? ''), s.settleMs)).toBe(true);
      await s.multiplexer.typeText(name, 'typed-marker');
      expect(await screenShows(name, 'typed-marker')).toBe(true);
      await s.multiplexer.sendEditKeys(name, ['C-u']);
      await s.multiplexer.submitText(name, 'echo submitted-marker', 50);
      expect(await screenShows(name, 'submitted-marker')).toBe(true);
    });

    it('pastes several lines in one go', async () => {
      const name = await open();
      expect(await eventually(async () => isShellCommand((await s.multiplexer.foregroundCommand(name)) ?? ''), s.settleMs)).toBe(true);
      await s.multiplexer.submitPasted(name, 'echo first-line\necho second-line', 50);
      expect(await screenShows(name, 'second-line')).toBe(true);
    });

    it('passes text and folders ending in ";" as they are (tmux reads such an argument as the end of a command)', async () => {
      const folder = path.join(cwd, 'semi;');
      await mkdir(folder);
      const name = `${s.prefix}${randomUUID()}`;
      opened.push(name);
      await s.multiplexer.openSession(name, folder, { HESTIA_CONTRACT: 'ends;' });
      expect(await eventually(async () => isShellCommand((await s.multiplexer.foregroundCommand(name)) ?? ''), s.settleMs)).toBe(true);
      expect(await s.multiplexer.workingDirectory(name)).toBe(folder);
      await s.multiplexer.typeText(name, 'typed-semi;');
      expect(await screenShows(name, 'typed-semi;')).toBe(true);
      await s.multiplexer.sendEditKeys(name, ['C-u']);
      // As in `find . -exec … \;`: a backslash before the last ";".
      await s.multiplexer.submitText(name, 'echo find-like\\;', 50);
      expect(await screenShows(name, 'echo find-like\\;')).toBe(true);
      await s.multiplexer.restartSession(name, folder);
      expect(await eventually(async () => (await s.multiplexer.workingDirectory(name)) === folder, s.settleMs)).toBe(true);
    });

    it('restarting keeps the session, back at a shell', async () => {
      const name = await open();
      await s.multiplexer.restartSession(name, cwd);
      expect(await s.multiplexer.sessionPresence(name)).toBe('present');
      expect(await eventually(async () => isShellCommand((await s.multiplexer.foregroundCommand(name)) ?? ''), s.settleMs)).toBe(true);
    });

    it('reads nothing of a session that is not there, without throwing', async () => {
      const name = `${s.prefix}${randomUUID()}`;
      expect(await s.multiplexer.sessionPresence(name)).toBe('gone');
      expect(await s.multiplexer.screenSize(name)).toBeNull();
      expect(await s.multiplexer.foregroundCommand(name)).toBeNull();
      expect(await s.multiplexer.workingDirectory(name)).toBeNull();
      expect(await s.multiplexer.terminalDevice(name)).toBeNull();
      expect(await s.multiplexer.paneId(name)).toBeNull();
      expect(await s.multiplexer.runtimePid(name, { commands: ['sh'], wrappers: [] })).toBeNull();
      expect(await s.multiplexer.sessionLiveness(name, { commands: ['sh'], wrappers: [] })).toBe('unknown');
      // tmux 3.8 answers a read of a missing target with nothing, which reads as "not ended".
      expect(await s.multiplexer.commandLineEnded(name)).not.toBe(true);
      await expect(s.multiplexer.readScreen(name)).rejects.toThrow();
      await s.multiplexer.closeSession(name);
    });

    it('declares each capability, and without shellContext reads no shell context', async () => {
      for (const key of ['externalSessions', 'shellContext'] as const) expect(typeof s.multiplexer.capabilities[key]).toBe('boolean');
      if (!s.multiplexer.capabilities.shellContext) {
        const name = await open();
        expect(await s.multiplexer.commandShellContext(name, new AbortController().signal)).toBeNull();
      }
    });
  });
}
