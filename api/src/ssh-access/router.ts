import os from 'node:os';
import path from 'node:path';
import * as fsp from 'node:fs/promises';
import { Router } from 'express';
import type { SshKeyCheck } from '../contract/index.js';
import { isLocalRequest } from '../auth/index.js';
import { cameOverSsh } from '../ssh-forward/listener.js';
import { sendError } from '../http/errors.js';
import { authorizedKeysPath, keyRunsCommands, parsePublicKey, splitLines } from './authorizedKeys.js';

// POST /ssh-access/key-check (contract/sshAccess.ts), before the login:
// the app asks it through the SSH tunnel it is adding a host with, and
// won't use a key that can run commands here. That tunnel ends on this
// computer, so only a request from this computer (isLocalRequest) or on
// the SSH listener (ssh-forward/listener.ts) is answered: from the tailnet or a
// relay it is an unknown path, and nobody there learns which keys are in
// authorized_keys. Whoever asks from here could read the file anyway, and
// whoever reaches the SSH listener has a key in it.
export function sshAccessRouter(sshDir: () => string = () => path.join(os.homedir(), '.ssh')): Router {
  const router = Router();
  router.post('/key-check', async (req, res) => {
    if (!isLocalRequest(req) && !cameOverSsh(req)) {
      sendError(res, 404, 'not_found', 'not found');
      return;
    }
    const text = (req.body as { publicKey?: unknown } | undefined)?.publicKey;
    const key = typeof text === 'string' ? parsePublicKey(text) : null;
    if (!key) {
      sendError(res, 400, 'invalid_request', 'publicKey (an ed25519 or RSA public key line) is required');
      return;
    }
    const content = await fsp.readFile(authorizedKeysPath({ sshDir: sshDir(), uid: 0 }), 'utf8').catch(() => null);
    const answer: SshKeyCheck = { runsCommands: content === null ? null : keyRunsCommands(splitLines(content), key) };
    res.json(answer);
  });
  return router;
}
