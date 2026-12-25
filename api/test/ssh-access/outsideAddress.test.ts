import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withOutside } from '../../src/ssh-access/authorize.js';
import { parseOutsideAddress, readOutsideAddress, writeOutsideAddress } from '../../src/ssh-access/outsideAddress.js';

// The way in from outside (docs/plans/connect-flow.md stage 2): typed once,
// read back by every QR code.
describe('the way in from outside', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it('reads what a person types: a name or IP, a port when it isn’t 22', () => {
    expect(parseOutsideAddress('home.example.net')).toEqual({ host: 'home.example.net', port: 22 });
    expect(parseOutsideAddress(' home.example.net:2222 ')).toEqual({ host: 'home.example.net', port: 2222 });
    expect(parseOutsideAddress('203.0.113.7:2200')).toEqual({ host: '203.0.113.7', port: 2200 });
    expect(parseOutsideAddress('ssh://home.example.net:2222/')).toEqual({ host: 'home.example.net', port: 2222 });
    expect(parseOutsideAddress('2001:db8::7')).toEqual({ host: '2001:db8::7', port: 22 });
    expect(parseOutsideAddress('[2001:db8::7]:2222')).toEqual({ host: '2001:db8::7', port: 2222 });
    for (const bad of ['', 'home example', 'home.example.net:0', 'home.example.net:99999', 'a/b']) expect(parseOutsideAddress(bad), bad).toBeNull();
  });

  it('is saved whole and read back; off removes it; a file it can’t read is none', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hestia-outside-'));
    dirs.push(dir);
    const file = path.join(dir, 'state', 'ssh-outside.json');
    expect(await readOutsideAddress(file)).toBeNull();
    await writeOutsideAddress(file, { host: 'home.example.net', port: 2222 });
    expect(await readOutsideAddress(file)).toEqual({ host: 'home.example.net', port: 2222 });
    await writeOutsideAddress(file, null);
    expect(await readOutsideAddress(file)).toBeNull();
    writeFileSync(file, '{"version":9,"host":"x","port":22}');
    expect(await readOutsideAddress(file)).toBeNull();
    writeFileSync(file, 'not json');
    expect(await readOutsideAddress(file)).toBeNull();
  });

  it('goes first in a QR code: among the addresses on sshd’s port, with its own port otherwise; never the one cut', () => {
    const found = ['192.168.1.5', 'box.tail1.ts.net'];
    expect(withOutside(found, null, 22, 2)).toEqual({ addresses: found, addressesWithPort: [] });
    expect(withOutside(found, { host: 'home.example.net', port: 22 }, 22, 2)).toEqual({ addresses: ['home.example.net', '192.168.1.5'], addressesWithPort: [] });
    expect(withOutside(found, { host: 'home.example.net', port: 2222 }, 22, 2)).toEqual({ addresses: ['192.168.1.5'], addressesWithPort: [{ host: 'home.example.net', port: 2222 }] });
    expect(withOutside(found, { host: 'home.example.net', port: 2222 }, 22)).toEqual({ addresses: found, addressesWithPort: [{ host: 'home.example.net', port: 2222 }] });
  });
});
