import { describe, expect, it } from 'vitest';
import { folderAccessCommand, FOLDER_ACCESS_POLL_MS, FOLDER_ACCESS_WAIT_MS, type FolderAccessDeps } from '../../src/cli/folderAccess.js';

class Failed extends Error {}

// The backend answers `statuses` in turn to GET /folder-access (the last one
// from then on), and POST /folder-access/show with `shown`.
function deps(statuses: string[], shown = { shown: true, copied: true }, args: Partial<FolderAccessDeps> = {}) {
  const logs: string[] = [];
  const calls: string[] = [];
  let clock = 0;
  let reads = 0;
  const value: FolderAccessDeps = {
    api: async <T>(route: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${route}`);
      if (route === '/folder-access/show') return shown as T;
      const status = statuses[Math.min(reads++, statuses.length - 1)];
      return { status, executable: '/Users/u/.local/share/hestia/node/v24/bin/node' } as T;
    },
    fail: (message) => { throw new Failed(message); },
    log: (line) => logs.push(line),
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    restartCommand: 'launchctl kickstart -k gui/501/me.maderaojen.hestia-api',
    ...args,
  };
  return { value, logs, calls };
}

describe('hestia folder-access', () => {
  it('only says so when it is allowed already, or where nothing guards folders', async () => {
    const granted = deps(['granted']);
    await folderAccessCommand([], granted.value);
    expect(granted.calls).toEqual(['GET /folder-access']);
    expect(granted.logs.join('\n')).toContain('/Users/u/.local/share/hestia/node/v24/bin/node');
    const linux = deps(['not_applicable']);
    await folderAccessCommand([], linux.value);
    expect(linux.calls).toEqual(['GET /folder-access']);
  });

  it('opens the setting with the program on the clipboard, says which keys, and waits until it is allowed', async () => {
    const run = deps(['not_granted', 'not_granted', 'not_granted', 'granted']);
    await folderAccessCommand([], run.value);
    expect(run.calls).toEqual(['GET /folder-access', 'POST /folder-access/show', 'GET /folder-access', 'GET /folder-access', 'GET /folder-access']);
    const text = run.logs.join('\n');
    expect(text).toContain('  /Users/u/.local/share/hestia/node/v24/bin/node');
    expect(text).toMatch(/⌘⇧G.*⌘V/);
    expect(run.logs.at(-1)).toMatch(/^✓/);
  });

  it('says to paste the path itself when it could not go on the clipboard', async () => {
    const run = deps(['not_granted'], { shown: true, copied: false });
    await folderAccessCommand(['--no-wait'], run.value);
    expect(run.logs.join('\n')).not.toMatch(/⌘V/);
    expect(run.calls).toEqual(['GET /folder-access', 'POST /folder-access/show']);
  });

  it('after waiting long enough, names the restart in case it is on but not seen', async () => {
    const run = deps(['not_granted']);
    await folderAccessCommand([], run.value);
    expect(run.calls.filter((call) => call === 'GET /folder-access')).toHaveLength(1 + FOLDER_ACCESS_WAIT_MS / FOLDER_ACCESS_POLL_MS);
    expect(run.logs.at(-1)).toContain('launchctl kickstart -k gui/501/me.maderaojen.hestia-api');
  });

  it('refuses anything but --no-wait', async () => {
    await expect(folderAccessCommand(['--yes'], deps(['not_granted']).value)).rejects.toThrow('usage: hestia folder-access');
  });
});
