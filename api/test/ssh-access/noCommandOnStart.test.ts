import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addNoCommandToOldLines, type UpgradeOnStartDeps } from '../../src/ssh-access/noCommandOnStart.js';
import type { SshdBanner } from '../../src/ssh-access/sshdInfo.js';

// Every file here is under a fresh temporary directory: never ~/.ssh.
const PHONE = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJhX2VybVRXe2xun4hFTTx/w5QMT4Up2B7e6/FphBP6p phone';
const OLD = `restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:4791" ${PHONE}\n`;

function setup(banner: SshdBanner): { deps: UpgradeOnStartDeps; file: string; asked: number[] } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-upgrade-'));
  const sshDir = path.join(dir, '.ssh');
  mkdirSync(sshDir, { mode: 0o700 });
  const file = path.join(sshDir, 'authorized_keys');
  writeFileSync(file, OLD, { mode: 0o600 });
  const config = path.join(dir, 'sshd_config');
  writeFileSync(config, 'Port 2222\n');
  const asked: number[] = [];
  const deps: UpgradeOnStartDeps = {
    files: { sshDir, uid: process.getuid!() },
    uid: process.getuid!(),
    sshdConfigPath: config,
    banner: async (port) => {
      asked.push(port);
      return banner;
    },
    log: () => {},
    warn: () => {},
  };
  return { deps, file, asked };
}

describe('upgrading Hestia’s lines on start', () => {
  it('closes listening when the sshd on sshd_config’s port is OpenSSH 7.8 or newer', async () => {
    const { deps, file, asked } = setup({ kind: 'banner', text: 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3' });
    expect(await addNoCommandToOldLines(deps)).toBe(1);
    expect(asked).toEqual([2222]);
    expect(readFileSync(file, 'utf8')).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:4791",permitlisten="127.0.0.1:1" ${PHONE}\n`);
    expect(await addNoCommandToOldLines(deps)).toBe(0);
  });

  it('leaves the line alone for an sshd that would refuse it, or one that doesn’t answer', async () => {
    for (const banner of [
      { kind: 'banner', text: 'SSH-2.0-OpenSSH_7.7' },
      { kind: 'banner', text: 'SSH-2.0-dropbear_2022.83' },
      { kind: 'refused' },
      { kind: 'silent' },
    ] as SshdBanner[]) {
      const { deps, file } = setup(banner);
      expect(await addNoCommandToOldLines(deps)).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe(OLD);
    }
  });

  it('a line for this install’s port also gets the SSH listener’s, whatever the sshd, so its device can move there', async () => {
    for (const banner of [{ kind: 'banner', text: 'SSH-2.0-OpenSSH_9.6p1' }, { kind: 'refused' }] as SshdBanner[]) {
      const { deps, file } = setup(banner);
      const listens = banner.kind === 'banner' ? ',permitlisten="127.0.0.1:1"' : '';
      expect(await addNoCommandToOldLines({ ...deps, move: { from: 4791, to: 14791 } })).toBe(1);
      expect(readFileSync(file, 'utf8')).toBe(`restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:4791"${listens},permitopen="127.0.0.1:14791" ${PHONE}\n`);
      expect(await addNoCommandToOldLines({ ...deps, move: { from: 4791, to: 14791 } })).toBe(0);
      // Another install's line (the dev one, 4792) is not this one's to move.
      const other = setup(banner);
      expect(await addNoCommandToOldLines({ ...other.deps, move: { from: 4792, to: 14792 } })).toBe(banner.kind === 'banner' ? 1 : 0);
      expect(readFileSync(other.file, 'utf8')).not.toContain('14792');
    }
  });
});
