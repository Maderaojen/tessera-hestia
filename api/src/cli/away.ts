// 什麼時候連不到 in the terminal (contract/remoteControl.ts RemoteAway): said
// where another device is about to be paired — `connect`, `pair`,
// `ssh-authorize` (remoteControlAsk.ts) and the installer's question
// (scripts/remote-control.ts away) — so nobody is promised more than the
// host does (the user, 2026-11-16: 「先不承諾。安裝上（或是配對上）明確說明」).
import { awayHasLimits, type RemoteAway } from '../contract/remoteControl.js';
import { t } from '../i18n/index.js';

/** The lines, indented by the caller; none when the host can't tell. */
export function awayLines(away: RemoteAway | null | undefined, user: string): string[] {
  if (!away) return [];
  if (!awayHasLimits(away)) return [t('cli.away.none')];
  const lines = [t('cli.away.title')];
  const item = (text: string) => lines.push(t('format.text.bullet', { text }));
  if (away.platform === 'linux') {
    if (away.afterLogout === 'stops') item(t('cli.away.linuxLoggedOut', { user }));
  } else {
    if (away.afterLogout === 'stops') item(t('cli.away.logout'));
    if (away.afterRestart === 'loginAtComputer') item(t('cli.away.restartAtComputer'));
    else if (away.afterRestart === 'login') item(t('cli.away.restartLogin'));
  }
  if (away.sleepsAfterMinutes !== null) item(t('cli.away.sleep', { minutes: away.sleepsAfterMinutes }));
  if (away.tailscaleOpensAtLogin === false) item(t('cli.away.tailscale'));
  return lines;
}
