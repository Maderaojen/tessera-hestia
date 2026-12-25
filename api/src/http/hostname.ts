// The hostname a request names in its Host header, lowercased and without
// the port ([::1] keeps its brackets). Read by the DNS rebinding check
// (server.ts).
export function hostnameOf(host: string | undefined): string {
  const value = (host ?? '').trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1); // [::1]:4791
  // More than one colon and no brackets: a bare IPv6 address, no port.
  if (value.indexOf(':') !== value.lastIndexOf(':')) return value;
  return value.split(':')[0] ?? '';
}
