// 遠端控制 (src/remote-control/) for the commands that pair another device
// (`connect`, `pair`, `ssh-authorize`): a code works only while it is on.
// 'ask': in a terminal, 「遠端控制關著，要打開嗎？[Y/n]」 (Enter is yes) —
// false on a no, or with nobody to ask (said why); 'turnOn': turned on
// without asking (`pair --json`, the program that installed Hestia here to
// control it). True on an older backend without it, or one that can't be
// asked: the command goes on as before and says what fails itself.
import type { RemoteControlResponse } from '../contract/remoteControl.js';
import { t } from '../i18n/index.js';
import { awayLines } from './away.js';

export type RemoteControlAskDeps = {
  /** GET /remote-control; null when it can't be read. */
  read(): Promise<Pick<RemoteControlResponse, 'on' | 'away'> | null>;
  /** PUT /remote-control { on: true }; null when it can't be written. */
  turnOn(): Promise<{ on: boolean } | null>;
  interactive: boolean;
  ask(question: string): Promise<string>;
  out(line: string): void;
  err(line: string): void;
  commandName: string;
  /** This user's name, for 什麼時候連不到's Linux line. */
  user: string;
  /** False when the installer said 什麼時候連不到 just before (HESTIA_AWAY_SAID). */
  sayAway?: boolean;
  /** How the question and the done line look (bold, green), plain by default. */
  paint?: { question?: (text: string) => string; done?: (text: string) => string };
};

export async function ensureRemoteControl(deps: RemoteControlAskDeps, mode: 'ask' | 'turnOn'): Promise<boolean> {
  const state = await deps.read().catch(() => null);
  // 什麼時候連不到, where another device is about to be paired: before the
  // question while it is off, before the QR code while it is on.
  if (state && mode === 'ask' && deps.sayAway !== false) {
    const lines = awayLines(state.away, deps.user);
    if (lines.length) deps.out(['', ...lines.map((line) => `  ${line}`), ''].join('\n'));
  }
  if (!state || state.on) return true;
  if (mode === 'ask') {
    if (!deps.interactive) {
      deps.err(`  ${t('cli.remoteControl.offNoTerminal', { command: deps.commandName })}`);
      return false;
    }
    const question = t('cli.remoteControl.ask');
    const answer = (await deps.ask(`  ${deps.paint?.question?.(question) ?? question} `).catch(() => 'n')).trim().toLowerCase();
    if (answer && !answer.startsWith('y')) {
      deps.out(`  ${t('cli.remoteControl.stayedOff')}`);
      return false;
    }
  }
  const turned = await deps.turnOn().catch(() => null);
  if (!turned?.on) {
    deps.err(`  ${t('cli.remoteControl.notTurnedOn')}`);
    return false;
  }
  const done = t('cli.remoteControl.on');
  if (mode === 'ask') deps.out(`  ${deps.paint?.done?.(done) ?? done}`);
  return true;
}
