import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { childEnv } from '../programs/child-env.js';
import { configDirOf, lastReplyAt, recordOf, writeRecord } from './record.js';
import { isMainModule } from '../programs/entry-point.js';

// The status line Claude Code runs for every launch Hestia starts (settings.ts
// adds it through --settings): Claude Code hands it its documented status
// line input on stdin, it keeps the account's rate limits in a file
// (record.ts), then runs the status line the person set up themselves with
// the same input, so what they see under the input box doesn't change. Run
// as `node claude-statusline.js <dir>`. Whatever goes wrong it prints only
// what their own status line prints (or nothing) and exits 0: a status line
// must never get in the way of the session.

// What Hestia's own status line command holds (built or from source): never run as the person's own.
const OWN_MARK = `usage-statusline${path.sep}claude-statusline`;
/** Claude Code replaces a slow status line anyway; one of theirs that hangs is stopped here. */
const OWN_LIMIT_MS = 10_000;
const INPUT_LIMIT = 1024 * 1024;

type StatusLineSetting = { type?: unknown; command?: unknown };

function settingOf(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { statusLine?: StatusLineSetting };
    const line = parsed.statusLine;
    return line && line.type === 'command' && typeof line.command === 'string' && line.command.trim() ? line.command : null;
  } catch {
    return null;
  }
}

/**
 * The person's own status line command, as Claude Code would have picked it
 * without Hestia's: the project's local settings, then the project's, then
 * the account's (Claude Code's precedence below the command line); never
 * this one.
 */
export function ownStatusLine(input: unknown, configDir: string, read: (file: string) => string | null = settingOf): string | null {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const workspace = (raw.workspace && typeof raw.workspace === 'object' ? raw.workspace : {}) as Record<string, unknown>;
  const project = typeof workspace.project_dir === 'string' ? workspace.project_dir : typeof raw.cwd === 'string' ? raw.cwd : null;
  const files = [
    ...(project ? [path.join(project, '.claude', 'settings.local.json'), path.join(project, '.claude', 'settings.json')] : []),
    path.join(configDir, 'settings.json'),
  ];
  for (const file of files) {
    const command = read(file);
    if (command && !command.includes(OWN_MARK)) return command;
  }
  return null;
}

function runOwn(command: string, input: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { stdio: ['pipe', 'inherit', 'inherit'], env: childEnv() });
    const timer = setTimeout(() => child.kill('SIGKILL'), OWN_LIMIT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(); });
    child.on('close', () => { clearTimeout(timer); resolve(); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

async function main(): Promise<void> {
  const dir = process.argv[2];
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk as string;
    if (text.length > INPUT_LIMIT) break;
  }
  let input: unknown = null;
  try { input = JSON.parse(text); } catch { input = null; }
  const configDir = configDirOf(process.env);
  if (dir && input) {
    // Dated by the session's last reply, when it got the numbers; kept only when that can be told (record.ts).
    const transcript = (input as { transcript_path?: unknown }).transcript_path;
    const at = await lastReplyAt(typeof transcript === 'string' ? transcript : null);
    const record = at ? recordOf(input, configDir, at) : null;
    if (record) await writeRecord(dir, record).catch(() => undefined);
  }
  const own = input ? ownStatusLine(input, configDir) : null;
  if (own) await runOwn(own, text);
}

if (isMainModule(import.meta.url)) {
  main().catch(() => undefined).finally(() => process.exit(0));
}
