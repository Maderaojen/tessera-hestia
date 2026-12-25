import type { DevServer, DevServerPort, DevServersReport, DevServersTailnet } from '../../contract/devServers.js';
import { DevServerError } from './errors.js';
import type { Scheme } from './probe.js';
import { pickHttpsPort, shareTarget } from './share.js';
import type { DevServerRecord } from './store.js';
import { sameTarget, shareUrl, TailscaleServeError, type ServeMapping, type TailscaleServe } from './tailscale-serve.js';

// 分享到 tailnet on a record: whether it is
// offered, a share made, dropped when the host's serve no longer has it, and
// removed. The choices are share.ts's, the calls tailscale-serve.ts's. The
// record is changed in place and never saved here: the caller holds the
// records' file and its turn (scan.ts serial).

export type TailnetSharesDeps = {
  /** Absent: never offered. */
  tailnet?: TailscaleServe;
  schemesOf: (pid: number, ports: readonly DevServerPort[]) => Promise<(Scheme | null)[]>;
  now: () => number;
};

export const NO_TAILNET: DevServersTailnet = { state: 'unavailable', reason: 'not_installed' };

/** Tailscale's refusal as the module's error. */
function shareError(error: unknown): unknown {
  if (!(error instanceof TailscaleServeError)) return error;
  return error.code === 'tailnet_unavailable'
    ? new DevServerError(409, 'tailnet_unavailable', error.message, { reason: error.reason ?? 'not_installed' })
    : new DevServerError(502, 'tailnet_share_failed', error.message);
}

/** A mapping made just now goes, unless the port turns out to serve something else. */
async function takeBack(tailnet: TailscaleServe, httpsPort: number, target: string): Promise<void> {
  const there = await tailnet.mappings().then((all) => all.find((entry) => entry.httpsPort === httpsPort), () => ({ proxy: target }));
  if (there && sameTarget(there.proxy, target)) await tailnet.off(httpsPort).catch(() => {});
}

export function createTailnetShares(deps: TailnetSharesDeps) {
  return {
    /** Whether 分享到 tailnet is offered: the host's Tailscale, read at most every half minute. */
    async state(): Promise<DevServersTailnet> {
      if (!deps.tailnet) return NO_TAILNET;
      const status = await deps.tailnet.status();
      return status.state === 'ready' ? { state: 'ready' } : { state: 'unavailable', reason: status.reason };
    },
    /**
     * Shares last only while the host's serve has them (§6.1): one whose
     * mapping is gone or now goes elsewhere (Tailscale reset, the user's own
     * `tailscale serve`) is dropped from its record — never made again. A
     * serve that can't be read leaves the records as they are. Run in the
     * records' turn (serial), so a share being made isn't dropped half-way.
     */
    async reconcile(records: DevServerRecord[]): Promise<boolean> {
      const shared = records.filter((record) => record.share);
      if (!shared.length || !deps.tailnet) return false;
      let mappings: ServeMapping[];
      try {
        mappings = await deps.tailnet.mappings();
      } catch {
        return false;
      }
      let changed = false;
      for (const record of shared) {
        const mapping = mappings.find((entry) => entry.httpsPort === record.share!.httpsPort);
        if (!mapping || !sameTarget(mapping.proxy, record.share!.target)) { record.share = null; changed = true; }
      }
      return changed;
    },
    /** Removes a record's share: its own serve mapping only, when it is still there and still ours. */
    async remove(record: DevServerRecord): Promise<void> {
      const share = record.share;
      if (!share) return;
      if (deps.tailnet) {
        let mappings: ServeMapping[] = [];
        try {
          mappings = await deps.tailnet.mappings();
        } catch (error) {
          // No Tailscale any more: nothing of it is served. Anything else: keep the share and say so.
          if (!(error instanceof TailscaleServeError && error.code === 'tailnet_unavailable')) {
            throw new DevServerError(502, 'tailnet_share_failed', 'tailscale serve status could not be read');
          }
        }
        const mapping = mappings.find((entry) => entry.httpsPort === share.httpsPort);
        if (mapping && sameTarget(mapping.proxy, share.target)) {
          try {
            await deps.tailnet.off(share.httpsPort);
          } catch (error) {
            throw shareError(error);
          }
        }
      }
      record.share = null;
    },
    /**
     * Checks that a running server can be shared, or says why not, before
     * the records' turn is taken; what it returns makes the share on the
     * server's record, in that turn.
     */
    async prepare(server: DevServer, report: DevServersReport): Promise<(record: DevServerRecord) => Promise<void>> {
      if (!server.running || server.pid === null) throw new DevServerError(409, 'dev_server_not_running', 'the server is not running');
      const tailnet = deps.tailnet;
      if (!tailnet || report.tailnet.state !== 'ready') {
        const reason = report.tailnet.state === 'unavailable' ? report.tailnet.reason : 'not_installed';
        throw new DevServerError(409, 'tailnet_unavailable', 'this host cannot share to its tailnet', { reason });
      }
      const chosen = shareTarget(server.ports, await deps.schemesOf(server.pid, server.ports));
      if (!chosen) throw new DevServerError(409, 'dev_server_not_web', 'none of its ports answers HTTP');
      const status = await tailnet.status();
      return async (record) => {
        try {
          const before = await tailnet.mappings();
          // Not a port serve answers on, nor one a server here already listens on beyond this machine.
          const taken = new Set([
            ...before.map((entry) => entry.httpsPort),
            ...[...report.servers, ...report.others].flatMap((entry) => entry.ports.filter((port) => port.exposure !== 'loopback').map((port) => port.port)),
          ]);
          const httpsPort = pickHttpsPort(chosen.port, taken, chosen.loopbackOnly);
          if (httpsPort === null) throw new TailscaleServeError('tailnet_share_failed', 'no free HTTPS port');
          await tailnet.serve(httpsPort, chosen.target);
          let host: string;
          try {
            const made = (await tailnet.mappings()).find((entry) => entry.httpsPort === httpsPort);
            if (!made || !sameTarget(made.proxy, chosen.target)) throw new TailscaleServeError('tailnet_share_failed', 'tailscale serve did not keep the mapping');
            host = made.host || status.certDomain || '';
            if (!host) throw new TailscaleServeError('tailnet_share_failed', 'no tailnet name');
          } catch (error) {
            // Served but not noted, nothing here could stop it any more.
            await takeBack(tailnet, httpsPort, chosen.target);
            throw error;
          }
          record.share = { httpsPort, target: chosen.target, port: chosen.port, url: shareUrl(host, httpsPort), createdAt: new Date(deps.now()).toISOString() };
        } catch (error) {
          throw shareError(error);
        }
      };
    },
  };
}
