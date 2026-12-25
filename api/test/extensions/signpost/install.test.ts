import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SIGNPOST_PORT } from '../../../src/contract/signpost.js';

// install.sh's part of the signpost: its own
// functions, run with stand-ins for Tailscale and its helpers.

const SCRIPT = path.resolve(import.meta.dirname, '../../../scripts/install.sh');
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'signpost-install-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

async function run(body: string, served: string): Promise<string[]> {
  const text = await readFile(SCRIPT, 'utf8');
  const from = text.indexOf('\nSIGNPOST_PORT=');
  const functions = text.slice(from, text.indexOf('# tailnet_url [PORT]', from));
  const stubs = `set -eu; LOG_FILE=/dev/null; serve_target() { printf %s '${served}'; }; ts() { echo "ts $*" >>'${dir}/calls'; }; msg() { printf %s "$1"; }
    warn() { echo "warn $1" >>'${dir}/calls'; }; env_get() { printf hestia-dev; }; platform_tailscale_pick() { :; }\n`;
  execFileSync('bash', ['-c', `${stubs}${functions}\n${body}`]);
  return existsSync(path.join(dir, 'calls')) ? (await readFile(path.join(dir, 'calls'), 'utf8')).trim().split('\n') : [];
}

const OURS = `http://127.0.0.1:${SIGNPOST_PORT}`;

describe('install.sh and the signpost', () => {
  it('serves the port the apps ask, once', async () => {
    expect(await run('serve_signpost', '')).toEqual([`ts serve --bg --https=${SIGNPOST_PORT} ${OURS}`]);
    await rm(path.join(dir, 'calls'));
    expect(await run('serve_signpost', OURS)).toEqual([]);
  });

  it('never over something else served there, and says so', async () => {
    expect(await run('serve_signpost', 'http://127.0.0.1:3000')).toEqual(['warn install.tailscale.signpostTaken']);
  });

  it('uninstalling takes this install off it; the serve goes with the last one', async () => {
    const shared = path.join(dir, 'madera', 'hestia-installs');
    await mkdir(shared, { recursive: true });
    for (const name of ['hestia', 'hestia-dev']) await writeFile(path.join(shared, `${name}.json`), '{}');
    const uninstall = `unregister_signpost '${path.join(dir, 'madera', 'hestia-dev')}'`;
    expect(await run(uninstall, OURS)).toEqual([]);
    expect([existsSync(path.join(shared, 'hestia.json')), existsSync(path.join(shared, 'hestia-dev.json'))]).toEqual([true, false]);
    await rm(path.join(shared, 'hestia.json'));
    expect(await run(uninstall, OURS)).toEqual([`ts serve --https=${SIGNPOST_PORT} off`]);
  });
});
