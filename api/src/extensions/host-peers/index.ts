import os from 'node:os';
import { HOST_PEERS_CAPABILITY, HOST_PEERS_DIALOGUE_CAPABILITY, HOST_PEERS_MODULE_ID, HOST_PEERS_SHARES_CAPABILITY } from '../../contract/hostPeers.js';
import type { HestiaModule, ModuleHost, ModuleRoute } from '../../module-host/types.js';
import { checkPeer, pullSource, readShare, type PullDeps } from './pull.js';
import { createHostPeersRouters } from './router.js';
import { createHostPeerSourceStore, hostPeerSourcesPath } from './sources.js';
import { createHostPeerStore, hostPeersPath } from './store.js';
import { HOST_PEERS_TUNING } from './tuning.js';

// Host to host (ADR 0064 §12), both sides:
// - giving: tokens another host reads this one with. The user's own login
//   gives one out per peer and takes it back; the token reads GET
//   /api/host-peers/status and this host's dialogue archive (第二層) and
//   nothing else, and taken back it is refused at the very next request.
// - reading: the hosts this one reads (sources), each with the token it
//   gave; every pullEveryMs (and soon after one is added) their archives
//   are copied, one source after another, into the read-only copies the
//   backend reads. The app pairs two hosts
//   in one tap.
// A built-in module (ADR 0044, ADR 0070) on the module host's ports: main.ts
// adds it on one tagged line, with its open routes in front of the login
// (createApp's publicRoutes, which only main.ts passes);
// HESTIA_EXTENSIONS_DISABLED=host-peers leaves it out. Taking it out is
// this folder, that line, contract/hostPeers.ts and its test folder; the
// state files host-peers.json and host-peer-sources.json are then left
// unread, and the copies already made stay (the backend still reads them).

export type HostPeersModule = {
  module: HestiaModule;
  publicRoutes: ModuleRoute[];
  /** One pass over every source now (what the schedule runs); for tests. */
  pullAll(): Promise<void>;
};

export function createHostPeersModule(host: ModuleHost, options: { fetch?: typeof fetch } = {}): HostPeersModule {
  const sources = createHostPeerSourceStore(hostPeerSourcesPath(host.stateDir));
  const peersDir = host.dialogue?.peersDir ?? null;
  const deps = (): PullDeps => ({ fetch: options.fetch ?? fetch, peersDir: peersDir ?? '', now: Date.now });
  let pass: { wake(): void } | null = null;

  // Every source, one after another; one failing leaves the others alone.
  async function pullAll(): Promise<void> {
    if (!peersDir) return;
    await sources.ready();
    let more = false;
    for (const { id } of sources.list()) {
      const source = sources.withToken(id);
      if (!source) continue;
      const outcome = await pullSource(deps(), source).catch((error: unknown) => {
        console.warn(`[host-peers] host_peer_pull_failed: ${source.label}`, error instanceof Error ? error.message : error);
        return { ok: false as const, code: 'host_peer_write_failed' as const };
      });
      if (!outcome.ok) console.warn(`[host-peers] ${outcome.code}: ${source.label}`);
      more ||= outcome.ok && outcome.more;
      await sources.record(id, outcome.ok ? { ok: true, at: Date.now(), files: outcome.files } : { ok: false, at: Date.now(), code: outcome.code });
    }
    if (more) pass?.wake();
  }

  const { open, signedIn } = createHostPeersRouters({
    store: createHostPeerStore(hostPeersPath(host.stateDir)),
    name: () => os.hostname(),
    bearerToken: host.auth.bearerToken,
    account: host.auth.account,
    requireLogin: host.auth.requireLogin,
    http: host.http,
    installId: () => host.installId?.() ?? '',
    shared: host.dialogue?.shared ?? null,
    sources,
    checkPeer: (url, token) => checkPeer(deps(), url, token),
    backendUrl: (input) => host.pairing.backendUrl(input),
    added: () => pass?.wake(),
    offered: (id) => host.peers?.offered(id) ?? null,
  });
  // The other modules read the paired hosts through here; the tokens stay in this module.
  host.peers?.provide({
    async hosts() {
      await sources.ready();
      return sources.list().map(({ installId, label }) => ({ installId, label }));
    },
    async read(installId, request) {
      await sources.ready();
      const found = sources.list().find((one) => one.installId === installId);
      const source = found && sources.withToken(found.id);
      return source ? readShare(deps(), source.url, source.token, request) : { ok: false, code: 'host_peer_source_unknown' };
    },
  });
  // The second layer needs both sides of the archive from the host.
  const dialogue = !!(peersDir && host.dialogue?.shared && host.installId);
  return {
    module: {
      id: HOST_PEERS_MODULE_ID,
      capabilities: [HOST_PEERS_CAPABILITY, ...(dialogue ? [HOST_PEERS_DIALOGUE_CAPABILITY] : []), ...(host.peers ? [HOST_PEERS_SHARES_CAPABILITY] : [])],
      routes: [{ path: '/host-peers', router: signedIn }],
      start() {
        if (!dialogue || !host.schedule) return;
        pass = host.schedule.every({ id: 'host-peers.pull', everyMs: HOST_PEERS_TUNING.pullEveryMs, firstAfterMs: HOST_PEERS_TUNING.firstPullAfterMs, run: pullAll });
      },
    },
    publicRoutes: [{ path: '/host-peers', router: open }],
    pullAll,
  };
}
