// For scripts/install.sh: reads or turns on this backend's 遠端控制
// (remote-control.json; src/remote-control/). The installer asks once at
// the end, 「要用手機控制這台電腦嗎？」, and only turns it on for a yes: a
// new install has it off (docs/plans/connect-tightening.md 第 2 階段). The
// running backend picks the change up on the next request from another
// device (src/remote-control/store.ts refresh).
//
//   node dist/scripts/remote-control.js <state-dir> status   → on | off | missing
//   node dist/scripts/remote-control.js <state-dir> on
//   node dist/scripts/remote-control.js <state-dir> away     → 什麼時候連不到, said before the question
import os from 'node:os';
import path from 'node:path';
import { awayLines } from '../src/cli/away.js';
import { hostPlatform } from '../src/host-platform/index.js';
import { localeFromEnv, setDefaultLocale } from '../src/i18n/index.js';
import { readRemoteControlFile, writeRemoteControlFile } from '../src/remote-control/access.js';
import { remoteAway } from '../src/remote-control/away.js';

const [stateDir, action] = process.argv.slice(2);
if (!stateDir || (action !== 'status' && action !== 'on' && action !== 'away')) {
  console.error('remote-control: usage: remote-control.ts <state-dir> status|on|away');
  process.exit(1);
}
const file = path.join(stateDir, 'remote-control.json');
if (action === 'away') {
  setDefaultLocale(localeFromEnv());
  const away = remoteAway(hostPlatform().id, await hostPlatform().away.facts());
  for (const line of awayLines(away, os.userInfo().username)) console.log(`  ${line}`);
} else if (action === 'status') {
  const read = await readRemoteControlFile(file, () => {});
  console.log(read === 'missing' ? 'missing' : read.on ? 'on' : 'off');
} else {
  await writeRemoteControlFile(file, { on: true });
  console.log(`remote-control: on (${file})`);
}
