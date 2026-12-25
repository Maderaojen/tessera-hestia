import { answerRegistry } from '../answer-registry/index.js';
import type { ModulePeerReader, ModulePeers, ModulePeerShare } from './types.js';

// What a module lets a paired host read, and how it reads a paired host's
// (ModuleHost.peers, docs/specs/host-peers.md §5b): the module with the
// data offers a share by name; the module that keeps the hosts' tokens
// provides the reading and serves the shares behind them. Neither imports
// the other. None provided (host-peers turned off): no hosts, and every
// read is `host_peer_unreachable`.

const shares = answerRegistry<ModulePeerShare>();
let reader: ModulePeerReader | null = null;

export const modulePeers: ModulePeers = {
  offer: (share) => shares.add(share),
  offered: (id) => shares.all().find((share) => share.id === id) ?? null,
  provide(next) {
    reader = next;
    return () => { if (reader === next) reader = null; };
  },
  hosts: async () => (reader ? reader.hosts() : []),
  read: async (installId, request) => (reader ? reader.read(installId, request) : { ok: false, code: 'host_peer_unreachable' }),
};
