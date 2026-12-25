import path from 'node:path';
import type { CommandRunner, ListenerProcess, ListeningSocket, ListeningSockets } from './types.js';

// Who listens on a TCP port on this machine (the dev-servers built-in
// module), read without root and turned into
// our own types at once: nothing past this file sees lsof's or ss's text.
// Both programs only name the processes of the user the backend runs as;
// another user's (or root's) socket comes with no process (ss still gives
// its uid; lsof on macOS leaves it out altogether).
//
// Outputs these parsers take are captured from real machines and kept as
// compatibility samples (api/test/fixtures/listening/, tested in
// api/test/host-platform-listening.test.ts): lsof 4.91 on macOS 26.7.1 and
// ss from iproute2-6.1.0 on Ubuntu 24.04, 2026-11-11. Neither format is a
// documented interface beyond lsof's -F fields; a newer version that
// changes them shows up as a failing sample, not a silent empty list.

const LIST_TIMEOUT_MS = 5_000;
const C_LOCALE = { LC_ALL: 'C' };

/** `[::1]:5173`, `127.0.0.53%lo:53`, `*:3000` → the address (without brackets), its interface and port. */
export function splitAddress(name: string): { address: string; interface: string | null; port: number } | null {
  const match = /^(.*):(\d+)$/.exec(name.trim());
  if (!match) return null;
  let host = match[1]!;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  let iface: string | null = null;
  const percent = host.indexOf('%');
  if (percent >= 0) {
    iface = host.slice(percent + 1) || null;
    host = host.slice(0, percent);
  }
  const port = Number(match[2]);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { address: host, interface: iface, port };
}

/**
 * `lsof -nP -iTCP -sTCP:LISTEN -F pcuRtn`: a `p` line starts each process
 * (then R its parent, c its name, u its uid), an `f` line each descriptor
 * (then t IPv4/IPv6, n local address). One socket per descriptor; the
 * same port on IPv4 and IPv6 stays two (the module groups them).
 */
export function parseLsofListening(output: string): ListeningSocket[] {
  const sockets: ListeningSocket[] = [];
  let proc: { pid: number; command: string | null; uid: number | null } | null = null;
  for (const line of output.split('\n')) {
    const field = line[0];
    const value = line.slice(1).trim();
    if (field === 'p') proc = { pid: Number(value), command: null, uid: null };
    else if (!proc) continue;
    else if (field === 'c') proc.command = value || null;
    else if (field === 'u') proc.uid = /^\d+$/.test(value) ? Number(value) : null;
    else if (field === 'n') {
      const where = splitAddress(value);
      if (where && Number.isSafeInteger(proc.pid) && proc.pid > 0) sockets.push({ pid: proc.pid, command: proc.command, uid: proc.uid, ...where });
    }
  }
  return sockets;
}

/**
 * `ss -ltnpHe`: one line per listening socket — state, queues, local and
 * peer address, then `users:(("node",pid=1,fd=3),…)` when the process is
 * the user's, `uid:N` (left out for root) and more. A socket shared by
 * several processes (a forked server) is one socket each.
 */
export function parseSsListening(output: string): ListeningSocket[] {
  const sockets: ListeningSocket[] = [];
  for (const line of output.split('\n')) {
    const columns = line.trim().split(/\s+/);
    if (columns[0] !== 'LISTEN' || columns.length < 5) continue;
    const where = splitAddress(columns[3]!);
    if (!where) continue;
    const rest = columns.slice(5).join(' ');
    const uidMatch = /(?:^|\s)uid:(\d+)/.exec(rest);
    // ss prints uid only when it isn't 0.
    const uid = uidMatch ? Number(uidMatch[1]) : 0;
    const users = [...rest.matchAll(/\("((?:[^"\\]|\\.)*)",pid=(\d+),fd=\d+\)/g)].map((user) => ({ command: user[1]!, pid: Number(user[2]) }));
    if (users.length === 0) sockets.push({ pid: null, command: null, uid, ...where });
    const seen = new Set<number>();
    for (const user of users) {
      if (seen.has(user.pid)) continue;
      seen.add(user.pid);
      sockets.push({ pid: user.pid, command: user.command || null, uid, ...where });
    }
  }
  return sockets;
}

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** `ps -o pid=,lstart=` in the C locale ("Wed Nov 11 10:24:43 2026", the machine's own time) → pid → ISO time. */
export function parsePsStartTimes(output: string): Map<number, string> {
  const times = new Map<number, string>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d\d):(\d\d):(\d\d)\s+(\d{4})\s*$/.exec(line);
    if (!match) continue;
    const month = MONTHS[match[2]!];
    if (month === undefined) continue;
    const date = new Date(Number(match[7]), month, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
    if (!Number.isNaN(date.getTime())) times.set(Number(match[1]), date.toISOString());
  }
  return times;
}

/** `lsof -a -d cwd -Fn -p <pids>`: pid → its working folder. */
export function parseLsofCwds(output: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid: number | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null && path.isAbsolute(line.slice(1))) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

const validPids = (pids: readonly number[]) => [...new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 1))];

async function startTimes(run: CommandRunner, pids: number[]): Promise<Map<number, string>> {
  // ps exits non-zero when one of them is gone: what it printed is still right.
  return parsePsStartTimes(await run('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { env: C_LOCALE }).catch(() => ''));
}

function combine(pids: number[], started: Map<number, string>, cwds: Map<number, string>): Map<number, ListenerProcess> {
  return new Map(pids.map((pid) => [pid, { pid, startedAt: started.get(pid) ?? null, cwd: cwds.get(pid) ?? null }]));
}

/** macOS: lsof for the sockets and the folders, BSD ps for start times. */
export function darwinListening(run: CommandRunner): ListeningSockets {
  return {
    async list() {
      try {
        return parseLsofListening(await run('lsof', ['-nP', '-w', '-iTCP', '-sTCP:LISTEN', '-F', 'pcuRtn'], { timeoutMs: LIST_TIMEOUT_MS }));
      } catch (error) {
        // lsof exits 1 when nothing matched: no listener at all.
        if ((error as { code?: unknown }).code === 1 && !(error as { stderr?: string }).stderr) return [];
        throw error;
      }
    },
    async details(pids) {
      const wanted = validPids(pids);
      if (!wanted.length) return new Map();
      const [started, cwds] = await Promise.all([
        startTimes(run, wanted),
        run('lsof', ['-a', '-w', '-d', 'cwd', '-Fn', '-p', wanted.join(',')], { timeoutMs: LIST_TIMEOUT_MS }).then(parseLsofCwds, () => new Map<number, string>()),
      ]);
      return combine(wanted, started, cwds);
    },
  };
}

/** Linux: ss for the sockets, /proc/<pid>/cwd for the folders, procps ps for start times. */
export function linuxListening(run: CommandRunner, readlink: (file: string) => Promise<string>): ListeningSockets {
  return {
    async list() {
      return parseSsListening(await run('ss', ['-ltnpHe'], { timeoutMs: LIST_TIMEOUT_MS }));
    },
    async details(pids) {
      const wanted = validPids(pids);
      if (!wanted.length) return new Map();
      const [started, cwdList] = await Promise.all([
        startTimes(run, wanted),
        Promise.all(wanted.map(async (pid) => [pid, await readlink(`/proc/${pid}/cwd`).catch(() => null)] as const)),
      ]);
      const cwds = new Map(cwdList.filter((entry): entry is readonly [number, string] => entry[1] !== null));
      return combine(wanted, started, cwds);
    },
  };
}
