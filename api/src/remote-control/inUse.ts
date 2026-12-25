// Whether `tailscale serve` sends one of its HTTPS ports to this backend —
// the install did (scripts/install.sh --tailscale), or the person by hand:
// then a device on the tailnet reaches Hestia at that port (ways.ts).
// Read through the host platform (`software().tailscaleServe()`, the one
// reader of `tailscale serve status --json`, checked on real samples). On
// quasar the dev backend (port 4792) is 8443's "/" there:
// api/test/fixtures/tailscale/1.104.1/serve-status.json.
import type { TailscaleServeMapping } from '../host-platform/types.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The first HTTPS port whose "/" goes to this machine's `port`; null when none does. */
export function servedHere(mappings: readonly TailscaleServeMapping[], port: number): number | null {
  for (const mapping of mappings) {
    if (!mapping.proxy) continue;
    let target: URL;
    try {
      target = new URL(mapping.proxy);
    } catch {
      continue;
    }
    const targetPort = target.port ? Number(target.port) : target.protocol === 'http:' ? 80 : target.protocol === 'https:' ? 443 : NaN;
    if (LOOPBACK.has(target.hostname.toLowerCase()) && targetPort === port) return mapping.httpsPort;
  }
  return null;
}
