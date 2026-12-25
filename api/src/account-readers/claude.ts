import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { HOME, USAGE_PROBE_DIR } from '../config.js';
import { runProgram, type ProgramFailure } from '../programs/run-program.js';
import { claudeLoginProtocol } from './claude-login.js';
import { accountEnv, failReading, failRun } from './problem.js';
import { parseResetText } from './reset-time.js';
import { baseStatus, usageWindow, type AccountRef, type AccountStatus, type UsageWindow } from './types.js';
import { t } from '../i18n/index.js';

// Anthropic has no documented API for subscription usage, so the official
// CLI is asked, in print mode (2026-12-24; Claude Code 2.1.281 to 2.1.358):
//   claude -p /usage --output-format json
// prints one JSON object whose `result` is what `/usage` says. A local
// command: no model request, no cost. Print mode shows no screens, so no
// trust prompt, first-run setup or new menu can stand in the way; it used
// to be typed into a hidden terminal, which every changed screen broke
// (docs/reference/account-status.md).
// Captures: test/account-status/fixtures/claude-usage-print*.
export const CLAUDE_USAGE_ARGS = [
  '-p', '/usage', '--output-format', 'json',
  // Leaves out the account's hooks, plugins, MCP servers and CLAUDE.md:
  // without it every reading fires the user's SessionEnd hooks (a diary
  // hook that commits and pushes ran ~650 times a day).
  '--safe-mode',
  // Leaves no conversation behind.
  '--no-session-persistence',
];
const TIMEOUT_MS = 45_000;

// ---------- reading what /usage says (pure) ----------

// One window a line since 2.1.353 at the latest:
//   Current week (all models): 43% used · day 6 of 7 · resets Dec 26, 6am (Asia/Taipei)
// and, as the CLI's own panel draws it, over three:
//   Current week (all models) / 43% used / Resets Dec 26, 6am (Asia/Taipei)
const HEADER_RE = /^Current (session|week(?:\s*\(([^)]+)\))?)\s*(?::\s*(.+))?$/i;
const USED_RE = /(\d+(?:\.\d+)?)\s*%\s*used/i;
const LEFT_RE = /(\d+(?:\.\d+)?)\s*%\s*left/i;
const RESET_RE = /^Resets\b/i;

function windowId(header: string, qualifier: string | undefined): { id: string; label: string; minutes: number | null } {
  if (/^session$/i.test(header)) return { id: 'five_hour', label: t('account.window.fiveHour'), minutes: 300 };
  if (!qualifier || /all models/i.test(qualifier)) return { id: 'seven_day', label: t('account.window.sevenDay'), minutes: 10080 };
  const slug = qualifier.toLowerCase().replace(/\bonly\b/g, '').trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return { id: `seven_day_${slug}`, label: t('account.window.sevenDayOf', { qualifier }), minutes: 10080 };
}

export function parseClaudeUsage(text: string, now: Date, defaultZone?: string): UsageWindow[] {
  const lines = text.split('\n').map((line) => line.trim());
  const windows: UsageWindow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = HEADER_RE.exec(lines[i]!);
    if (!header) continue;
    const parts = header[3] ? header[3].split('·').map((part) => part.trim()) : [];
    for (let j = i + 1; !header[3] && j < Math.min(lines.length, i + 5) && !HEADER_RE.test(lines[j]!); j++) parts.push(lines[j]!);
    let used: number | null = null;
    let resetsText: string | null = null;
    for (const part of parts) {
      const usedMatch = USED_RE.exec(part);
      const leftMatch = LEFT_RE.exec(part);
      if (used === null && usedMatch) used = Number(usedMatch[1]);
      else if (used === null && leftMatch) used = 100 - Number(leftMatch[1]);
      if (resetsText === null && RESET_RE.test(part)) resetsText = part;
    }
    if (used === null) continue;
    const { id, label, minutes } = windowId(header[1]!.startsWith('session') ? 'session' : 'week', header[2]);
    windows.push(usageWindow(id, label, used, minutes, resetsText ? parseResetText(resetsText, now, defaultZone) : null, resetsText));
  }
  return windows;
}

/** What `/usage` said, from print mode's JSON; null when it isn't that. */
function usageText(stdout: string): string | null {
  try {
    const { result } = JSON.parse(stdout) as { result?: unknown };
    return typeof result === 'string' ? result : null;
  } catch {
    return null;
  }
}

// ---------- identity from the account's own config (no tokens read) ----------

export async function readClaudeIdentity(account: AccountRef): Promise<{ email: string | null; plan: string | null }> {
  const file = account.source === 'native' ? path.join(HOME, '.claude.json') : path.join(account.home, '.claude.json');
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { oauthAccount?: Record<string, unknown> };
    const oauth = parsed.oauthAccount;
    if (!oauth) return { email: null, plan: null };
    const org = typeof oauth.organizationType === 'string' ? oauth.organizationType.replace(/^claude_/, '') : null;
    return { email: typeof oauth.emailAddress === 'string' ? oauth.emailAddress : null, plan: org };
  } catch {
    return { email: null, plan: null };
  }
}

// ---------- asking the CLI ----------

/** Runs the account's CLI with these arguments and gives its stdout, also when it exits non-zero having answered. */
export type ClaudeRun = (args: readonly string[]) => Promise<string>;

function claudeRun(account: AccountRef): ClaudeRun {
  return async (args) => {
    // A folder of the app's own, empty: nothing of a project's is read.
    await mkdir(USAGE_PROBE_DIR, { recursive: true });
    const env = { ...accountEnv(account), DISABLE_AUTOUPDATER: '1' };
    try {
      return (await runProgram(account.launch[0]!, [...account.launch.slice(1), ...args], { env, cwd: USAGE_PROBE_DIR, timeoutMs: TIMEOUT_MS })).stdout;
    } catch (error) {
      const { killed, stdout } = error as ProgramFailure;
      if (!killed && stdout?.trim().startsWith('{')) return stdout;
      throw error;
    }
  };
}

/** Whether the account is signed in with a subscription, as the CLI says; null when it doesn't. */
async function readSignIn(run: ClaudeRun): Promise<'subscription' | 'other' | 'none' | null> {
  try {
    const { loggedIn, authMethod } = JSON.parse(await run(claudeLoginProtocol.statusArgs)) as { loggedIn?: unknown; authMethod?: unknown };
    if (loggedIn === false) return 'none';
    if (loggedIn !== true || typeof authMethod !== 'string') return null;
    return authMethod === 'claude.ai' ? 'subscription' : 'other';
  } catch {
    return null;
  }
}

export async function probeClaude(account: AccountRef, { run = claudeRun(account), now = () => new Date(), defaultZone }: { run?: ClaudeRun; now?: () => Date; defaultZone?: string } = {}): Promise<AccountStatus> {
  const status: AccountStatus = { ...baseStatus(account, now()), method: 'claude-cli-usage', identity: await readClaudeIdentity(account) };
  try {
    const text = usageText(await run(CLAUDE_USAGE_ARGS));
    const windows = text === null ? [] : parseClaudeUsage(text, now(), defaultZone);
    // Only a model's own week, without the account's 5 hours or week, is a
    // reading that missed them (the hidden terminal did, 2.1.358).
    if (windows.some(({ id }) => id === 'five_hour' || id === 'seven_day')) return { ...status, state: 'ok', windows };
    // Nothing of the account's. Signed out, or with an API key, /usage still answers
    // (this run's cost, all zero), so the CLI is asked which it is.
    const signIn = await readSignIn(run);
    if (signIn === 'none') return failReading(status, 'signed_out', t('account.probe.loginRequired'));
    if (signIn === 'other') return failReading(status, 'no_quota', t('account.probe.unsupported'));
    // A subscription's answer with percentages in it is one we can't read; without any, it had none to give.
    return text === null || /\d\s*%/.test(text)
      ? failReading(status, 'unreadable', t('account.probe.claudeUnreadable'))
      : failReading(status, 'no_answer', t('account.probe.claudeNoAnswer'));
  } catch (error) {
    return failRun(status, error);
  }
}
