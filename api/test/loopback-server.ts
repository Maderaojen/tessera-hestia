import type { Server } from 'node:http';

// A test's own server for a test that calls it itself (http.get, fetch)
// rather than through supertest: listening on 127.0.0.1 alone, the address
// the test calls. Listening on every address (`listen(0)`) and then calling
// 127.0.0.1 can reach another program holding the same port on 127.0.0.1
// alone — macOS lets both bind (setup-loopback.ts) — and the test waits for
// an answer that never comes until its time is up. The nightly full run, a
// dozen suites at once each with servers of its own, drew such ports
// (streams.test.ts timed out, 2026-11-19). Bound to 127.0.0.1, the port is
// one nobody else holds there. loopback-server.test.ts keeps tests on it.
export async function onLoopback(app: { listen(port: number, host: string, done: () => void): Server }): Promise<Server> {
  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}
