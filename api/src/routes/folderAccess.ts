import { realpath } from 'node:fs/promises';
import os from 'node:os';
import { Router } from 'express';
import type { FolderAccess, FolderAccessShown } from '../contract/folderAccess.js';
import { hostPlatform } from '../host-platform/index.js';
import { hostApp } from '../host-platform/host-app.js';

// Whether this backend may read in the folders the host's system guards
// (contract folderAccess.ts), and showing, on the host's own screen, the
// setting that grants it. Granting is the person's at the machine: nothing
// here can (host-platform records/types.ts FolderPrivacy).
export const folderAccessRouter = Router();

// The program the system records the permission against: the app the
// service runs node under (host-platform/host-app.ts), else node itself, the
// real file, as the service runs it through a link (…/node/current/bin/node).
async function executable(): Promise<string> {
  const app = hostApp();
  if (app) return app;
  return realpath(process.execPath).catch(() => process.execPath);
}

folderAccessRouter.get('/', async (_req, res) => {
  const body: FolderAccess = { status: await hostPlatform().privacy.fullAccess(os.homedir()), executable: await executable() };
  res.json(body);
});

folderAccessRouter.post('/show', async (_req, res) => {
  const body: FolderAccessShown = await hostPlatform().privacy.showAccessSetting(await executable());
  res.json(body);
});
