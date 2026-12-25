import { describe, expect, it } from 'vitest';
import type { DevServer, DevServersReport } from '../../../src/contract/devServers.js';
import type { DevServerRecord } from '../../../src/extensions/dev-servers/store.js';
import { createTailnetShares } from '../../../src/extensions/dev-servers/tailnet-shares.js';
import { TailscaleServeError, type TailscaleServe } from '../../../src/extensions/dev-servers/tailscale-serve.js';
import { fakeTailnet, HOST } from './fake-tailnet.js';

// A share on one record, against a serve in memory. The whole way through
// the records' file is scan.test.ts's.

const PORTS = [{ port: 5173, address: '127.0.0.1', exposure: 'loopback' as const }];
const server = { running: true, pid: 20, ports: PORTS } as DevServer;
const report = { tailnet: { state: 'ready' }, servers: [server], others: [] } as unknown as DevServersReport;
const record = (share: DevServerRecord['share'] = null) => ({ id: 'r1', share }) as DevServerRecord;
const SHARE = { httpsPort: 5173, target: 'http://127.0.0.1:5173', port: 5173, url: `https://${HOST}:5173/`, createdAt: '2026-11-11T02:00:00.000Z' };
const shares = (tailnet?: TailscaleServe) => createTailnetShares({ tailnet, schemesOf: async (_pid, ports) => ports.map(() => 'http'), now: () => Date.parse('2026-11-11T02:00:00Z') });
const unreadable = (code: 'tailnet_unavailable' | 'tailnet_share_failed') => ({ ...fakeTailnet().tailnet, mappings: async () => { throw new TailscaleServeError(code, 'no'); } });

describe('making a share', () => {
  it('serves nothing until the record\'s turn, then notes on it what was made', async () => {
    const { tailnet, calls } = fakeTailnet();
    const make = await shares(tailnet).prepare(server, report);
    expect(calls).toEqual([]);
    const one = record();
    await make(one);
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173']);
    expect(one.share).toEqual(SHARE);
  });

  it('a serve that doesn\'t keep the mapping: refused, nothing noted', async () => {
    const one = record();
    const make = await shares({ ...fakeTailnet().tailnet, serve: async () => {} }).prepare(server, report);
    await expect(make(one)).rejects.toMatchObject({ status: 502, code: 'tailnet_share_failed' });
    expect(one.share).toBeNull();
  });

  it('served but then unreadable: refused, and what was served is taken back', async () => {
    const { tailnet, calls } = fakeTailnet();
    const one = record();
    const make = await shares({ ...tailnet, mappings: async () => { if (calls.length) throw new TailscaleServeError('tailnet_share_failed', 'no'); return []; } }).prepare(server, report);
    await expect(make(one)).rejects.toMatchObject({ status: 502, code: 'tailnet_share_failed' });
    expect(calls).toEqual(['serve 5173 http://127.0.0.1:5173', 'off 5173']);
    expect(one.share).toBeNull();
  });
});

describe('the shares against the host\'s serve', () => {
  it('kept while the serve has it, dropped when it goes elsewhere', async () => {
    const ours = record({ ...SHARE });
    expect(await shares(fakeTailnet({ mappings: [{ httpsPort: 5173, host: HOST, proxy: SHARE.target }] }).tailnet).reconcile([ours])).toBe(false);
    expect(ours.share).toEqual(SHARE);
    expect(await shares(fakeTailnet({ mappings: [{ httpsPort: 5173, host: HOST, proxy: 'http://127.0.0.1:7000' }] }).tailnet).reconcile([ours])).toBe(true);
    expect(ours.share).toBeNull();
  });

  it('left as it is when the serve can\'t be read', async () => {
    const ours = record({ ...SHARE });
    expect(await shares(unreadable('tailnet_share_failed')).reconcile([ours])).toBe(false);
    expect(ours.share).toEqual(SHARE);
  });
});

describe('removing a share', () => {
  it('with no Tailscale any more it is only forgotten; a serve that can\'t be read keeps it and says so', async () => {
    const gone = record({ ...SHARE });
    await shares(unreadable('tailnet_unavailable')).remove(gone);
    expect(gone.share).toBeNull();
    const kept = record({ ...SHARE });
    await expect(shares(unreadable('tailnet_share_failed')).remove(kept)).rejects.toMatchObject({ status: 502, code: 'tailnet_share_failed' });
    expect(kept.share).toEqual(SHARE);
  });
});
