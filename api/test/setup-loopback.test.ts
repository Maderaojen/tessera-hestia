import http from 'node:http';
import type net from 'node:net';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

const answer = (name: string) => http.createServer((_req, res) => res.end(name));
// Rejects on a failed listen (EADDRINUSE…), so the error fails the test
// instead of escaping as an unhandled one.
const listening = (server: net.Server) => new Promise<void>((ok, fail) => {
  if (server.listening) return ok();
  server.once('listening', () => ok());
  server.once('error', fail);
});
const closed = (server: net.Server) => new Promise<void>((ok) => server.close(() => ok()));

// 2026-10-27: a Codex CLI held a port on 127.0.0.1, supertest's app was
// given the same number on every address, and supertest's call to
// 127.0.0.1 reached Codex (an empty 401) instead of the app.
// Without IPv6 (some containers) the calls stay on 127.0.0.1 and this
// can't be told apart: only where [::1] exists.
const ipv6Loopback = await new Promise<boolean>((resolve) => {
  const probe = http.createServer();
  probe.once('error', () => resolve(false));
  probe.listen(0, '::1', () => probe.close(() => resolve(true)));
});

describe('supertest calls reach the test\'s own app (setup-loopback.ts)', () => {
  it.skipIf(!ipv6Loopback)('another program holding the port on 127.0.0.1 doesn\'t answer for it', async () => {
    const other = answer('other program').listen(0, '127.0.0.1');
    await listening(other);
    const port = (other.address() as net.AddressInfo).port;
    // The app on IPv6 alone, as macOS lets supertest's listen(port) bind next
    // to a 127.0.0.1 holder. Linux's `::` is dual-stack by default and would
    // refuse the port (EADDRINUSE), so the case can't arise there as it did
    // on macOS; ipv6Only sets it up on both (host-platform caveat
    // linux.net.dual-stack-bind).
    const app = answer('the app').listen({ port, host: '::', ipv6Only: true });
    try {
      await listening(app);
      // 127.0.0.1 reaches the other program…
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('other program');
      // …supertest reaches the app.
      expect((await request(app).get('/')).text).toBe('the app');
    } finally {
      await Promise.all([closed(other), app.listening ? closed(app) : undefined]);
    }
  });

  it('an app not yet listening is started and reached as before', async () => {
    expect((await request(answer('mine')).get('/')).text).toBe('mine');
  });
});
