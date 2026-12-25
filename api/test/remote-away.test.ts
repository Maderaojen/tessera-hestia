import { describe, expect, it } from 'vitest';
import { awayLines } from '../src/cli/away.js';
import { ensureRemoteControl, type RemoteControlAskDeps } from '../src/cli/remoteControlAsk.js';
import type { RemoteAway } from '../src/contract/remoteControl.js';
import { darwinAway, linuxAway, parsePmsetSleep } from '../src/host-platform/away.js';
import type { CommandRunner } from '../src/host-platform/types.js';
import { setDefaultLocale } from '../src/i18n/index.js';
import { remoteAway } from '../src/remote-control/away.js';

// 什麼時候連不到 (contract/remoteControl.ts RemoteAway): what keeps other
// devices from a host nobody is at, read from its settings and said where
// another device is paired. The user, 2026-11-16: 「先不承諾。安裝上（或是配對上）明確說明」.

setDefaultLocale('zh-TW');

// What macOS answers (macOS 26.7): `defaults read` exits 1 for a key it doesn't have.
function mac(answers: Record<string, string | null>): CommandRunner {
  return async (file, args) => {
    const answer = answers[[file, ...args].join(' ')];
    if (answer === undefined || answer === null) throw new Error('exit 1');
    return answer;
  };
}
const PMSET = 'System-wide power settings:\nCurrently in use:\n standby              0\n Sleep On Power Button 1\n sleep                10 (sleep prevented by caffeinate)\n displaysleep         10\n';

describe('what a Mac does while nobody is at it', () => {
  it('quasar: FileVault on, sleeps after 10 minutes, Tailscale not opened at login', async () => {
    const facts = await darwinAway(mac({
      'fdesetup isactive': 'true\n',
      'pmset -g': PMSET,
      'defaults read io.tailscale.ipn.macsys TailscaleStartOnLogin': '0\n',
    }), 'me').facts();
    expect(facts).toEqual({ runsLoggedOut: false, autoLogin: false, unlockAtComputer: true, sleepsAfterMinutes: 10, tailscaleOpensAtLogin: false });
    expect(remoteAway('darwin', facts)).toEqual({ platform: 'macos', afterLogout: 'stops', afterRestart: 'loginAtComputer', sleepsAfterMinutes: 10, tailscaleOpensAtLogin: false });
  });

  it('automatic login for this user starts it after a restart; another user’s doesn’t', async () => {
    const auto = (user: string) => darwinAway(mac({ 'defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser': `${user}\n`, 'pmset -g': ' sleep 0\n' }), 'me').facts();
    expect(remoteAway('darwin', await auto('me'))).toMatchObject({ afterLogout: 'stops', afterRestart: 'starts', sleepsAfterMinutes: null, tailscaleOpensAtLogin: null });
    expect(remoteAway('darwin', await auto('someone'))!.afterRestart).toBe('login');
  });

  it('the App Store Tailscale keeps the setting in its own defaults; nothing read says nothing', async () => {
    expect((await darwinAway(mac({ 'defaults read io.tailscale.ipn.macos TailscaleStartOnLogin': '1\n' }), 'me').facts())!.tailscaleOpensAtLogin).toBe(true);
    expect(await darwinAway(mac({}), 'me').facts()).toEqual({ runsLoggedOut: false, autoLogin: false, unlockAtComputer: false, sleepsAfterMinutes: null, tailscaleOpensAtLogin: null });
  });

  it('pmset’s idle sleep, 0 for never', () => {
    expect(parsePmsetSleep(PMSET)).toBe(10);
    expect(parsePmsetSleep(' sleep                0\n')).toBeNull();
    expect(parsePmsetSleep('')).toBeNull();
  });
});

describe('what Linux does while nobody is at it', () => {
  it('with linger it keeps running and is back after a restart; without, it stops', async () => {
    const linger = (value: string) => linuxAway(async () => `${value}\n`, 'me').facts().then((facts) => remoteAway('linux', facts));
    expect(await linger('yes')).toEqual({ platform: 'linux', afterLogout: 'keeps', afterRestart: 'starts', sleepsAfterMinutes: null, tailscaleOpensAtLogin: null });
    expect(await linger('no')).toMatchObject({ afterLogout: 'stops', afterRestart: 'login' });
  });

  it('an unsupported system says nothing', () => {
    expect(remoteAway('unsupported', { runsLoggedOut: false, autoLogin: false, unlockAtComputer: false, sleepsAfterMinutes: null, tailscaleOpensAtLogin: null })).toBeNull();
    expect(remoteAway('darwin', null)).toBeNull();
  });
});

const QUASAR: RemoteAway = { platform: 'macos', afterLogout: 'stops', afterRestart: 'loginAtComputer', sleepsAfterMinutes: 10, tailscaleOpensAtLogin: false };

describe('said in the terminal', () => {
  it('each time it can’t be reached, one line each', () => {
    expect(awayLines(QUASAR, 'me')).toEqual([
      '用手機控制時，這台電腦要保持開機。以下情況手機會無法連線到它：',
      '• 登出 macOS 後：Hestia 會停止，回到這台電腦登入才會再執行',
      '• 重新開機後：要有人在這台電腦前面登入（已開啟 FileVault，無法自動登入）',
      '• 閒置 10 分鐘後會進入睡眠，睡眠時無法連線（系統設定 › 能源 › 防止自動睡眠）',
      '• 登入後 Tailscale 不會自己開啟，開啟前無法經 Tailscale 連線（在 Tailscale 的設定開啟登入時啟動）',
    ]);
    expect(awayLines({ platform: 'linux', afterLogout: 'stops', afterRestart: 'login', sleepsAfterMinutes: null, tailscaleOpensAtLogin: null }, 'me')[1]).toContain('loginctl enable-linger me');
    expect(awayLines({ platform: 'linux', afterLogout: 'keeps', afterRestart: 'starts', sleepsAfterMinutes: null, tailscaleOpensAtLogin: null }, 'me')).toEqual(['登出、重新開機後也能連線：Hestia 會自己再執行。']);
    expect(awayLines(null, 'me')).toEqual([]);
  });

  function deps(state: { on: boolean; away?: RemoteAway | null } | null, over: Partial<RemoteControlAskDeps> = {}) {
    const out: string[] = [];
    const asked: string[] = [];
    const d: RemoteControlAskDeps = {
      read: async () => state,
      turnOn: async () => ({ on: true }),
      interactive: true,
      ask: async (question) => { asked.push(question); return 'y'; },
      out: (line) => out.push(line),
      err: (line) => out.push(line),
      commandName: 'hestia',
      user: 'me',
      ...over,
    };
    return { d, out, asked };
  }

  it('before the question while it is off, and before the QR code while it is on', async () => {
    const off = deps({ on: false, away: QUASAR });
    expect(await ensureRemoteControl(off.d, 'ask')).toBe(true);
    expect(off.out[0]).toContain('以下情況手機會無法連線到它');
    expect(off.asked).toHaveLength(1);
    const on = deps({ on: true, away: QUASAR });
    expect(await ensureRemoteControl(on.d, 'ask')).toBe(true);
    expect(on.out.join('\n')).toContain('FileVault');
  });

  it('not again when the installer just said it, not for a program (turnOn), nothing from an older host', async () => {
    expect((await (async () => { const x = deps({ on: true, away: QUASAR }, { sayAway: false }); await ensureRemoteControl(x.d, 'ask'); return x.out; })())).toEqual([]);
    expect((await (async () => { const x = deps({ on: false, away: QUASAR }); await ensureRemoteControl(x.d, 'turnOn'); return x.out; })())).toEqual([]);
    expect((await (async () => { const x = deps({ on: true }); await ensureRemoteControl(x.d, 'ask'); return x.out; })())).toEqual([]);
  });
});
