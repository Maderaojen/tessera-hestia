import { createServer } from 'node:net';
import { Test } from 'supertest';

// supertest starts the app on every address of a random port and then
// calls 127.0.0.1:<port>. Another program may hold that same port on
// 127.0.0.1 alone (a Codex CLI keeps a local server open; the system lets
// both bind), and then the call reaches that program instead: an empty 401
// or a hung-up socket, in whichever test drew the port (TODO.md,
// 2026-10-27). The app's listener takes IPv6 too, so its calls go to
// [::1], which such a program doesn't hold. (Binding the app to 127.0.0.1
// would do as well, but a named host makes listen() wait for a lookup, and
// supertest reads the port at once.)
// A machine without IPv6 (some containers: a cloud session's) has no
// [::1]: there the calls stay on 127.0.0.1, as supertest makes them.
type WithAddress = { serverAddress(app: unknown, path: string): string };
const ipv6Loopback = await new Promise<boolean>((resolve) => {
  const probe = createServer();
  probe.once('error', () => resolve(false));
  probe.listen(0, '::1', () => probe.close(() => resolve(true)));
});
if (ipv6Loopback) {
  const proto = Test.prototype as unknown as WithAddress;
  const serverAddress = proto.serverAddress;
  proto.serverAddress = function serverAddressOnIpv6Loopback(this: WithAddress, app: unknown, path: string): string {
    return serverAddress.call(this, app, path).replace('://127.0.0.1:', '://[::1]:');
  };
}
