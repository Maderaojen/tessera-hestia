// 遠端控制 (docs/plans/connect-tightening.md 第 2 階段; ADR 0078 §2): the
// host's one switch for whether devices other than this computer may
// control it, off on a new install. Core, not a module, and not removable:
// it is the host's own door, checked on the server for every request (the
// pages too, local-web/ reads it), and it replaces 讓誰連進來
// (host-access.json) and 讓新裝置登入 (device-joining.json).
//
// - access.ts: which way a request came, the file remote-control.json.
// - store.ts + migration.ts: the setting, and the one-time carrying over
//   for a host that already had devices (written once; the old files stay).
// - gate.ts: in front of every route (createApp's `remoteControl`): the
//   way and the login's scope (auth/index.ts requestScope), 403 remote_control_off.
// - router.ts: GET/PUT /api/remote-control, with 能從哪裡連 (ways.ts) and
//   已配對的裝置 (auth/index.ts listPairedDevices).
// - shared.ts: the one store main.ts opens, and the switch device-invite
//   and ModuleHost `pairing.joining` read (a paired device adds another
//   while it is on).
// - notice.ts: 「某某加了一台新裝置」.
// - legacy.ts: /api/host-access for older apps (a release, then removed).
// Wired in main.ts; the installer's helper is scripts/remote-control.ts.
export { isTailnetAddress, reachedBy, readRemoteControlFile, wayAllowed, writeRemoteControlFile, type RemoteControl, type ReachedBy } from './access.js';
export { isRemote, remoteControlGate } from './gate.js';
export { servedHere } from './inUse.js';
export { hostAccessRouter } from './legacy.js';
export { migratedOn, readEarlierSetting, type EarlierSetting } from './migration.js';
export { noticeDevicesAdded } from './notice.js';
export { remoteAway } from './away.js';
export { remoteControlRouter } from './router.js';
export { joiningSwitch, sharedRemoteControl, type JoiningSwitch } from './shared.js';
export { openRemoteControlStore, type RemoteControlStore } from './store.js';
export { remoteWays, type WayDeps } from './ways.js';
