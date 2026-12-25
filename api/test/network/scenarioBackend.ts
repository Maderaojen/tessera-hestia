// The backend of the network scenario tests (layer A; started by web/network-tests/backend.ts): the real HTTP app
// (server.ts createApp — login, /meta, the identity proof, idempotency
// keys, the session event streams) on a free 127.0.0.1 port, in a state
// folder of its own. Not main.ts: none of its schedules (the CLIs' account
// probes, tmux, push) run, so nothing outside the test is touched.
//
// Run from api/ with `node --import tsx test/network/scenarioBackend.ts`
// and HESTIA_STATE_DIR set to an empty folder (it refuses to start without
// one). It prints one JSON line once listening:
//   {"ready":true,"port":…,"token":"…","sessionId":"…","installId":"…"}
// and then reads commands, one JSON line each, on stdin:
//   {"cmd":"update","text":"…"}   the session changes (its stream sends an update)
// and answers each with {"ok":true}. It exits when stdin closes.

import { createInterface } from 'node:readline';

const stateDir = process.env.HESTIA_STATE_DIR;
if (!stateDir) {
  console.error('scenarioBackend: HESTIA_STATE_DIR must be set (a temporary folder)');
  process.exit(2);
}

const auth = await import('../../src/auth/index.js');
const { createApp } = await import('../../src/server.js');
const registry = await import('../../src/registry/index.js');
const { loadInstallId } = await import('../../src/identity/index.js');

const app = createApp();
// Any free port; HX_BACKEND_PORT pins one (layer C's lab, tools/network-lab).
const server = app.listen(Number(process.env.HX_BACKEND_PORT ?? 0), '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', () => resolve()));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('scenarioBackend: no port');

const token = auth.issueSessionToken(undefined, { device: 'network-scenarios' });
const session = await registry.createSession(stateDir, 'network-scenarios');
console.log(JSON.stringify({ ready: true, port: address.port, token, sessionId: session.id, installId: loadInstallId(stateDir) }));

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  void (async () => {
    const command = JSON.parse(line) as { cmd: string; text?: string };
    if (command.cmd === 'update') await registry.updateSession(session.id, { lastUserMessageText: command.text ?? null });
    console.log(JSON.stringify({ ok: true }));
  })().catch((err: unknown) => console.log(JSON.stringify({ ok: false, error: String(err) })));
});
lines.on('close', () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
