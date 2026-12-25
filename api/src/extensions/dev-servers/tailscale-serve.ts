import type { DevServersTailnet } from '../../contract/devServers.js';
import type { CommandRunner, TailscaleServeMapping, TailscaleStatus } from '../../module-host/types.js';

// Our one door to Tailscale's CLI for 分享到 tailnet: `tailscale serve --bg --https=<port>
// <target>` and `tailscale serve --https=<port> off`. What is served and
// whether there is a tailnet with HTTPS come from the host
// (`platform.software().tailscaleServe()` and `.tailscaleStatus()`, the
// one readers of `tailscale serve status --json` and `tailscale status
// --json`, host-platform/tailscale.ts, checked against real output of
// Tailscale 1.104.1: docs/reference/host-platform-caveats.md
// all.tailscale.serve-cli-json); the rest of the module never reads
// Tailscale's JSON.

/** One HTTPS port the host's serve answers on, and where its "/" goes (the host's TailscaleServeMapping). */
export type ServeMapping = TailscaleServeMapping;

/** The tailnet as Tailscale's status says: whether it runs, and the name HTTPS certificates are issued for. */
export type TailnetStatus = DevServersTailnet & { certDomain: string | null };

/** Whether a share can be made, from the host's Tailscale status (null: it couldn't be read). */
export function tailnetStatus(status: TailscaleStatus | null): TailnetStatus {
  if (!status || status.backendState !== 'Running') return { state: 'unavailable', reason: 'not_running', certDomain: null };
  const domain = status.certDomains[0];
  if (!domain) return { state: 'unavailable', reason: 'no_https', certDomain: null };
  return { state: 'ready', certDomain: domain };
}

/** The address a share at this port is opened at. */
export function shareUrl(host: string, httpsPort: number): string {
  return httpsPort === 443 ? `https://${host}/` : `https://${host}:${httpsPort}/`;
}

/** Whether `proxy` (as serve status prints it) is the target a share asked for. */
export function sameTarget(proxy: string | null, target: string): boolean {
  if (!proxy) return false;
  const tidy = (value: string) => value.replace(/\/+$/, '');
  return tidy(proxy) === tidy(target);
}

export const serveArgs = (httpsPort: number, target: string): string[] => ['serve', '--bg', '--yes', `--https=${httpsPort}`, target];
export const serveOffArgs = (httpsPort: number): string[] => ['serve', '--yes', `--https=${httpsPort}`, 'off'];

/** Tailscale refused (or was gone): the share's own error. */
export class TailscaleServeError extends Error {
  constructor(readonly code: 'tailnet_unavailable' | 'tailnet_share_failed', message: string, readonly reason?: Exclude<DevServersTailnet, { state: 'ready' }>['reason']) {
    super(message);
  }
}

export type TailscaleServe = {
  /** Whether a share can be made now (cached a short while). */
  status(): Promise<TailnetStatus>;
  /** What the host's serve has now. */
  mappings(): Promise<ServeMapping[]>;
  /** Serves `target` at `httpsPort` (in the background, kept across restarts by tailscaled). */
  serve(httpsPort: number, target: string): Promise<void>;
  /** Removes the mapping at `httpsPort` — only that one. */
  off(httpsPort: number): Promise<void>;
};

const STATUS_TTL_MS = 30_000;
const READ_TIMEOUT_MS = 5_000;
// Asking for a certificate the first time can take a while.
const SERVE_TIMEOUT_MS = 30_000;

/**
 * The adapter over the host's Tailscale CLI as the module host finds it
 * (`platform.software().tailscale()`: the one install.sh set Hestia's own
 * serve up on). `cli` resolves to null where there is none; `status` is
 * that Tailscale's status (`platform.software().tailscaleStatus()`),
 * `served` what it serves (`platform.software().tailscaleServe()`).
 */
export function tailscaleServe(deps: {
  cli: () => Promise<readonly string[] | null>;
  status: () => Promise<TailscaleStatus | null>;
  served: () => Promise<ServeMapping[] | null>;
  run: CommandRunner;
  now?: () => number;
}): TailscaleServe {
  const now = deps.now ?? Date.now;
  let kept: { at: number; value: Promise<TailnetStatus> } | null = null;
  const cli = async (): Promise<readonly string[]> => {
    const found = await deps.cli().catch(() => null);
    if (!found?.length) throw new TailscaleServeError('tailnet_unavailable', 'no Tailscale on this host', 'not_installed');
    return found;
  };
  const run = async (args: readonly string[], timeoutMs: number): Promise<string> => {
    const command = await cli();
    return deps.run(command[0]!, [...command.slice(1), ...args], { timeoutMs });
  };

  async function readStatus(): Promise<TailnetStatus> {
    try {
      await cli();
    } catch (error) {
      return { state: 'unavailable', reason: (error as TailscaleServeError).reason ?? 'not_installed', certDomain: null };
    }
    return tailnetStatus(await deps.status().catch(() => null));
  }

  return {
    status() {
      if (!kept || now() - kept.at >= STATUS_TTL_MS) {
        const value = readStatus();
        kept = { at: now(), value };
      }
      return kept.value;
    },
    async mappings() {
      await cli();
      const served = await deps.served().catch(() => null);
      if (!served) throw new TailscaleServeError('tailnet_share_failed', 'tailscale serve status could not be read');
      return served;
    },
    async serve(httpsPort, target) {
      try {
        await run(serveArgs(httpsPort, target), SERVE_TIMEOUT_MS);
      } catch (error) {
        if (error instanceof TailscaleServeError) throw error;
        kept = null;
        throw new TailscaleServeError('tailnet_share_failed', `tailscale serve failed: ${(error as Error).message.split('\n')[0]}`);
      }
    },
    async off(httpsPort) {
      try {
        await run(serveOffArgs(httpsPort), READ_TIMEOUT_MS * 2);
      } catch (error) {
        if (error instanceof TailscaleServeError) throw error;
        throw new TailscaleServeError('tailnet_share_failed', `tailscale serve off failed: ${(error as Error).message.split('\n')[0]}`);
      }
    },
  };
}
