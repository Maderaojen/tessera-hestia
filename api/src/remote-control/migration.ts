// The one-time carrying over to remote-control.json (docs/plans/
// connect-tightening.md 第 2 階段「遷移」): the first start of a backend
// with 遠端控制 on a host that has no remote-control.json yet. Remote
// control is on when the host was already reachable from, or controlled
// by, another device:
// - host-access.json said the tailnet may connect (讓誰連進來, version 1
//   `{ tailnet: true }`);
// - 讓新裝置登入 was on: device-joining.json `{ enabled: true }`, or, from
//   before that file, any of device-invite.json, connect-push.json,
//   device-approval.json;
// - any login saved before logins had a scope (auth/index.ts unscopedLoginCount):
//   some device is signed in, and a login without a scope counts as remote.
// Otherwise (a new install, or nobody ever signed in) it is off.
//
// Only ever read: those files stay where they are, so going back to the
// release before still finds them. Remove this file, and those files with
// a cleanup, a release after every install has remote-control.json.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const JOINING_FILES = ['device-joining.json', 'device-invite.json', 'connect-push.json', 'device-approval.json'];

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    // A broken old file counts as off.
    return null;
  }
}

export type EarlierSetting = { tailnet: boolean; joining: boolean; unscopedLogins: number };

/** What the host had before remote control, read from its state folder. */
export async function readEarlierSetting(stateDir: string, unscopedLogins: number): Promise<EarlierSetting> {
  const access = await readJson(path.join(stateDir, 'host-access.json'));
  const tailnet = access?.version === 1 && access.tailnet === true;
  let joining = false;
  // device-joining.json, once there, is what counts; the three before it only without it.
  const own = await readJson(path.join(stateDir, JOINING_FILES[0]!));
  if (own) joining = own.enabled === true;
  else {
    for (const name of JOINING_FILES.slice(1)) {
      if ((await readJson(path.join(stateDir, name)))?.enabled === true) joining = true;
    }
  }
  return { tailnet, joining, unscopedLogins };
}

/** On when anything says another device already reaches or controls this host. */
export function migratedOn(earlier: EarlierSetting): boolean {
  return earlier.tailnet || earlier.joining || earlier.unscopedLogins > 0;
}

/** Why, for the log line. */
export function migrationReason(earlier: EarlierSetting): string {
  const reasons = [
    earlier.tailnet ? 'host-access.json let the tailnet in' : null,
    earlier.joining ? 'letting new devices sign in was on' : null,
    earlier.unscopedLogins > 0 ? `${earlier.unscopedLogins} login(s) from before scopes` : null,
  ].filter(Boolean);
  return reasons.length ? reasons.join(', ') : 'nothing used it';
}
