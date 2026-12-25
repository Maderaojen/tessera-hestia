import path from 'node:path';
import type { DevServerPort, DevServerUrl } from '../../contract/devServers.js';
import type { Scheme } from './probe.js';

// How a server is shown before anyone says otherwise: the name made for
// one nobody named, and its addresses on the host itself.

// Programs whose name says little: the tool in their command line names the server better.
const RUNNERS = new Set(['node', 'bun', 'deno', 'python', 'python3', 'ruby', 'java', 'php', 'npm', 'npx', 'pnpm', 'yarn', 'MainThread']);
const TOOLS = ['vite', 'next', 'nuxt', 'astro', 'webpack', 'storybook', 'wrangler', 'remix', 'svelte-kit', 'expo', 'http.server', 'uvicorn', 'gunicorn', 'flask', 'django', 'rails', 'jekyll', 'hugo', 'tsx', 'nodemon', 'serve', 'http-server', 'playwright'];

/** A name for a server nobody named: its tool (or program) and its folder. */
export function madeName(program: string | null, command: string | null, cwd: string | null, ports: readonly DevServerPort[]): string {
  let what = program;
  if (!what || RUNNERS.has(what)) {
    const words = (command ?? '').split(/\s+/).map((word) => path.basename(word));
    what = TOOLS.find((tool) => words.includes(tool) || words.some((word) => word.startsWith(`${tool}.`))) ?? what;
  }
  const folder = cwd && cwd !== '/' ? path.basename(cwd) : null;
  const parts = [what, folder].filter((part): part is string => !!part);
  return parts.length ? parts.join(' · ') : `:${ports[0]?.port ?? '?'}`;
}

function urlHost(port: DevServerPort): string {
  if (port.exposure !== 'address') return 'localhost';
  return port.address.includes(':') ? `[${port.address}]` : port.address;
}

/** The addresses of the ports that answer HTTP, each once. */
export function urlsOf(ports: readonly DevServerPort[], schemes: readonly (Scheme | null)[]): DevServerUrl[] {
  const urls: DevServerUrl[] = [];
  const seen = new Set<string>();
  ports.forEach((port, index) => {
    const scheme = schemes[index];
    if (!scheme) return;
    const url = `${scheme}://${urlHost(port)}:${port.port}/`;
    if (!seen.has(url)) { seen.add(url); urls.push({ url, reach: 'host' }); }
  });
  return urls;
}
