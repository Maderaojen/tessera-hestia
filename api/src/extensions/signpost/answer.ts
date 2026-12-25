import type { IncomingMessage, ServerResponse } from 'node:http';
import { SIGNPOST_PATH, SIGNPOST_VERSION, type SignpostAnswer } from '../../contract/signpost.js';
import { readRegistrations, type Registration } from './registrations.js';

// GET /hestia-installs and nothing else. Open, as GET /api/health is:
// whoever reaches this port reaches the installs anyway, and it says no
// more than where they are. A page on some other site can't read it (only
// the installs' own frontends are let in), nor by pointing a name of its
// own at this machine (the Host check).

const RUNNING_TIMEOUT_MS = 1_000;

/** Whether the install answers at its port now, by its own name: one stopped or taken away isn't listed. */
async function isRunning(install: Registration): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${install.port}/api/health`, { signal: AbortSignal.timeout(RUNNING_TIMEOUT_MS) });
    return response.ok && ((await response.json()) as { name?: unknown }).name === install.name;
  } catch {
    return false;
  }
}

function hostAllowed(header: string | undefined, installs: readonly Registration[]): boolean {
  let name: string;
  try {
    name = new URL(`http://${header ?? ''}`).hostname;
  } catch {
    return false;
  }
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name.endsWith('.ts.net')
    || installs.some((install) => install.url !== null && new URL(install.url).hostname === name);
}

export function createSignpostHandler(dir: string, running: (install: Registration) => Promise<boolean> = isRunning) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    void answer(req, res).catch((error: unknown) => {
      console.error('[signpost] signpost_answer_failed', error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const end = (status: number) => { res.writeHead(status); res.end(); };
    if (new URL(req.url ?? '/', 'http://signpost').pathname !== SIGNPOST_PATH) return end(404);
    if (req.method !== 'GET') return end(405);
    const installs = await readRegistrations(dir);
    if (!hostAllowed(req.headers.host, installs)) return end(403);
    const origin = req.headers.origin;
    if (origin && installs.some((install) => install.origins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    const up = await Promise.all(installs.map(running));
    const body: SignpostAnswer = { v: SIGNPOST_VERSION, installs: installs.filter((_, index) => up[index]).map(({ name, port, url }) => ({ name, port, url })) };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
}
