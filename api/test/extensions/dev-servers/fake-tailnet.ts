import type { ServeMapping, TailnetStatus, TailscaleServe } from '../../../src/extensions/dev-servers/tailscale-serve.js';
import { TailscaleServeError } from '../../../src/extensions/dev-servers/tailscale-serve.js';

// A host's Tailscale serve in memory: what `serve status` would list, the
// calls made, and Hestia's own entries (8443 → the dev backend) to check
// a share never touches them.

export const HOST = 'host-a.tail0000.ts.net';

export function fakeTailnet(options: { status?: TailnetStatus; mappings?: ServeMapping[]; failServe?: boolean } = {}) {
  const mappings: ServeMapping[] = options.mappings ?? [{ httpsPort: 8443, host: HOST, proxy: 'http://127.0.0.1:4792' }];
  const calls: string[] = [];
  const tailnet: TailscaleServe = {
    status: async () => options.status ?? { state: 'ready', certDomain: HOST },
    mappings: async () => mappings.map((entry) => ({ ...entry })),
    async serve(httpsPort, target) {
      calls.push(`serve ${httpsPort} ${target}`);
      if (options.failServe) throw new TailscaleServeError('tailnet_share_failed', 'refused');
      const at = mappings.findIndex((entry) => entry.httpsPort === httpsPort);
      if (at >= 0) mappings.splice(at, 1);
      mappings.push({ httpsPort, host: HOST, proxy: target });
    },
    async off(httpsPort) {
      calls.push(`off ${httpsPort}`);
      const at = mappings.findIndex((entry) => entry.httpsPort === httpsPort);
      if (at >= 0) mappings.splice(at, 1);
    },
  };
  return { tailnet, mappings, calls };
}
