// The one store this process uses (main.ts opens it after the saved logins
// are read, so the migration sees them), and the switch the ways of adding
// a device from another one read through it: device-invite's router and
// ModuleHost's `pairing.joining` (connect-push, device-approval). Before
// remote control those had their own switch, 讓新裝置登入
// (device-joining.json); now a paired device may add another while remote
// control is on (the user's decision 2, 2026-11-16), so their switch is
// this one — an older app turning 讓新裝置登入 on or off turns remote
// control on or off.
import { REMOTE_CONTROL_PATH, STATE_DIR } from '../config.js';
import { unscopedLoginCount } from '../auth/index.js';
import { readEarlierSetting } from './migration.js';
import { openRemoteControlStore, type RemoteControlStore } from './store.js';

let shared: Promise<RemoteControlStore> | null = null;

export function sharedRemoteControl(): Promise<RemoteControlStore> {
  shared ??= openRemoteControlStore({ file: REMOTE_CONTROL_PATH, earlier: () => readEarlierSetting(STATE_DIR, unscopedLoginCount()) });
  return shared;
}

/** What a way of adding a device needs: whether it may (remote control on), and turning it on or off (an older app's 讓新裝置登入). */
export type JoiningSwitch = { load(): Promise<{ enabled: boolean }>; save(state: { enabled: boolean }): Promise<void> };

export function joiningSwitch(store: () => Promise<RemoteControlStore> = sharedRemoteControl): JoiningSwitch {
  return {
    load: async () => ({ enabled: (await store()).current().on }),
    save: async ({ enabled }) => { await (await store()).update({ on: enabled }); },
  };
}
