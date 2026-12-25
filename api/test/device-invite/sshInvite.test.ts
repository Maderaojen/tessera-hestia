import { describe, expect, it } from 'vitest';
import { reachedFromOutside } from '../../src/device-invite/sshInvite.js';
import type { SshReady } from '../../src/ssh-access/authorize.js';

// The SSH half of 讓新裝置登入 (connect-simplify.md phase 4): sshd is
// checked on its own port here; the inviting device's way in goes first in
// the QR code, the machine's own addresses stay.
describe('reachedFromOutside', () => {
  const ready: SshReady = { sshPort: 22, fingerprints: ['SHA256:x'], addresses: ['192.168.1.5', 'box.tail1.ts.net'], addressesWithPort: [], noListen: true };

  it('a router’s 2222 to this machine’s 22: that one with its port first, the local ones on 22 still there', () => {
    expect(reachedFromOutside(ready, { addresses: ['ssh.example.net'], sshPort: 2222 })).toEqual({
      ...ready, addressesWithPort: [{ host: 'ssh.example.net', port: 2222 }],
    });
  });

  it('on sshd’s own port: it joins the addresses, first', () => {
    expect(reachedFromOutside(ready, { addresses: ['box.tail1.ts.net'], sshPort: 22 })).toEqual({ ...ready, addresses: ['box.tail1.ts.net', '192.168.1.5'] });
  });

  it('no way in from the inviting device: the machine’s own', () => {
    expect(reachedFromOutside(ready, { addresses: [], sshPort: null })).toEqual(ready);
  });

  it('the saved way in from outside stays after the device’s own', () => {
    const saved: SshReady = { ...ready, addressesWithPort: [{ host: 'home.example.net', port: 2200 }] };
    expect(reachedFromOutside(saved, { addresses: ['ssh.example.net'], sshPort: 2222 }).addressesWithPort)
      .toEqual([{ host: 'ssh.example.net', port: 2222 }, { host: 'home.example.net', port: 2200 }]);
  });
});
