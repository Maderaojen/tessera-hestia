// The security headers every page of the frontend gets, read from the
// build's own `_headers` (web/public/_headers, the file Cloudflare's assets
// read) so this backend and the Worker serve the same ones, except HSTS. Only the `/*`
// block: the only other, /release-key.txt's type, is what express.static gives it anyway.
export function parseHeadersFile(text: string): [string, string][] {
  const headers: [string, string][] = [];
  let inAll = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inAll = raw.trim() === '/*';
      continue;
    }
    if (!inAll) continue;
    const line = raw.trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    // HSTS is the Worker's own domain's: on this backend it would pin every
    // port of the machine's name (its tailnet name) to https.
    if (name.toLowerCase() === 'strict-transport-security') continue;
    headers.push([name, line.slice(colon + 1).trim()]);
  }
  return headers;
}
