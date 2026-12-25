import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@maderaojen/json-file-store';
import { isSignpostInstall, type SignpostInstall } from '../../contract/signpost.js';

// What each install writes about itself: `<shared folder>/<command>.json`.
// Nothing secret: its address, and which web pages may ask.

export type Registration = SignpostInstall & { v: 1; origins: string[] };

export async function writeRegistration(dir: string, install: Registration): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(path.join(dir, `${install.name}.json`), `${JSON.stringify(install, null, 2)}\n`, { mode: 0o600 });
}

/** Every install written there; one that can't be read is left out, never the rest with it. */
export async function readRegistrations(dir: string): Promise<Registration[]> {
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length)).sort();
  const read = await Promise.all(names.map(async (name) => {
    try {
      const value = JSON.parse(await readFile(path.join(dir, `${name}.json`), 'utf8')) as Record<string, unknown>;
      const origins: unknown = value.origins;
      if (value.v !== 1 || !Array.isArray(origins) || !isSignpostInstall(value)) return null;
      return { v: 1, name: value.name, port: value.port, url: value.url, origins: origins.filter((origin): origin is string => typeof origin === 'string') };
    } catch {
      return null;
    }
  }));
  return read.filter((each): each is Registration => each !== null);
}
