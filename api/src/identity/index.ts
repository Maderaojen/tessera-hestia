// Which install this backend is (contract/identity.ts, capability
// install_identity; docs/plans/host-routes.md): the install id, made once
// and kept in this install's state folder (`install-id`), and POST
// /identity/proof, which shows a device that the backend at the end of a
// way holds its login without the device sending its token. The app uses
// both to keep one entry per install, whichever way it reaches it.
//
// A state folder copied whole to another machine takes its id along; the
// proof still keeps a token from going anywhere that doesn't hold it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '@maderaojen/json-file-store';
import { Router, type Request } from 'express';
import { identityProofMac, loginSource } from '../auth/index.js';
import { sendError } from '../http/errors.js';
import { STATE_DIR } from '../config.js';
import {
  IDENTITY_NONCE, IDENTITY_PROOF_VERSION, IDENTITY_SESSION,
  type IdentityProofRequest, type IdentityProofResponse,
} from '../contract/identity.js';

const INSTALL_ID = /^[0-9a-f-]{36}$/;
export const INSTALL_ID_FILE = 'install-id';

/** The id in `stateDir`, made and saved there the first time. */
export function loadInstallId(stateDir: string): string {
  const file = path.join(stateDir, INSTALL_ID_FILE);
  // Made only when there is none yet. A file that is there but can't be
  // read (permissions, a disk error) is not replaced: a new id would make
  // the same machine a different install to every device. Empty or not an
  // id (a write cut short) is replaced.
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (INSTALL_ID.test(saved)) return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`install id: can't read ${file} (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`, { cause: error });
    }
  }
  const id = randomUUID();
  writeFileAtomicSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

let installIdOnce: string | null = null;
/**
 * This install's id from the state folder, read once: '' while the saved
 * id can't be read (loadInstallId refuses to replace it) — /meta then says
 * no identity, as an older backend does, and the proof is refused; tried
 * again on the next call, so a fixed file comes back.
 */
export function stateDirInstallId(): string {
  if (installIdOnce) return installIdOnce;
  try {
    return (installIdOnce = loadInstallId(STATE_DIR));
  } catch (error) {
    console.error('[identity] install_id_unreadable', error);
    return '';
  }
}

// Per source: at most this many proofs a minute. A device asks once per
// way it tries, so this is far above any real use.
export const PROOFS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;

/** POST /identity/proof (no login). */
export function identityRouter(installId: () => string, now: () => number = Date.now): Router {
  const router = Router();
  const recent = new Map<string, number[]>();
  const allowed = (req: Request) => {
    const source = loginSource(req);
    const at = now();
    const kept = (recent.get(source) ?? []).filter((time) => at - time < WINDOW_MS);
    if (kept.length >= PROOFS_PER_MINUTE) {
      recent.set(source, kept);
      return false;
    }
    kept.push(at);
    recent.set(source, kept);
    // Forget sources that went quiet, so the map can't grow without end.
    if (recent.size > 1000) for (const [key, times] of recent) if (!times.some((time) => at - time < WINDOW_MS)) recent.delete(key);
    return true;
  };
  router.post('/proof', (req, res) => {
    if (!allowed(req)) {
      sendError(res, 429, 'rate_limited', 'too many identity proofs — try again in a minute');
      return;
    }
    const body = req.body as Partial<IdentityProofRequest> | undefined;
    const session = typeof body?.session === 'string' ? body.session : '';
    const nonce = typeof body?.nonce === 'string' ? body.nonce : '';
    if (!IDENTITY_SESSION.test(session) || !IDENTITY_NONCE.test(nonce)) {
      sendError(res, 400, 'invalid_request', 'session (64 hex) and nonce (16–128 of A-Z a-z 0-9 _ -) are required');
      return;
    }
    const id = installId();
    if (!id) {
      sendError(res, 503, 'internal_error', 'this install\'s id can\'t be read right now');
      return;
    }
    res.json({ v: IDENTITY_PROOF_VERSION, installId: id, mac: identityProofMac(session, nonce) } satisfies IdentityProofResponse);
  });
  return router;
}
