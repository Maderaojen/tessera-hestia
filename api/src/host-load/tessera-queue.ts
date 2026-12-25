import { findProgram } from '../programs/command-path.js';
import { failureReason, runProgram } from '../programs/run-program.js';
import { probePath } from '../programs/probe-path.js';
import { mainCheckoutFor } from '../git/main-checkout.js';

// The one adapter to tessera-fleet's programs, heavy-run, fleet and
// tessera-approvals (the tessera-fleet repo, named tessera-queue until
// 2026-12-12, hence this file's name; its run and stuck records are
// read in heavy-jobs.ts): where they are, the command lines Hestia runs,
// and what their output means, turned into Hestia's own types here.
// Nothing else names their flags or reads their output, so a change on
// their side is fixed here. A host without them: the finders say null and
// callers do nothing.
//
// - `heavy-run guard --hook`: Claude Code's PreToolUse hook (queue-guard.ts).
// - `HEAVY_RUN_SESSION=<cli>:<session id>`: set on every CLI Hestia launches
//   (runtimes/launch.ts), so heavy-run and fleet can record which work
//   session sent a job (heavyRunSessionEnv).
// - `heavy-run sweep --worktree <folder> --apply --json`: what a removed
//   worktree left (worktree-leftovers.ts); only its exit is read.
// - `tessera-approvals approve --source ledger --commit <sha>` in the
//   worktree: the person's 通過 as an approval (ModuleHost approvals;
//   app-previews). It prints `approval / <name>` for each approval written,
//   else says it had nothing to approve and exits 0.
// - `fleet health --all --json`: every registry host's needs-human records
//   (tessera-fleet ADR 0018 §5; its README `fleet health`), read into
//   FleetNeedsHuman. A record of another version or with a field missing
//   is skipped and named in `skipped` (a code, never a crash); a host
//   fleet couldn't reach is in `unread`, so its records are "can't tell".
//
// The old names, for a host whose tessera-fleet is older (temporary):
// sweep and approve were `fleet sweep` and `fleet approve` until
// tessera-fleet ADR 0020 step 6 (its PR #163, 2026-12-12) moved them to
// heavy-run and tessera-approvals; the old names now forward there. A host
// is on its own version of tessera-fleet (each pulls it on its own, and a
// new program is on PATH only after its `install` runs again), so the
// finders take the new command when this host has it, else the old name.
// Not by trying: an older heavy-run takes `sweep` as a command to queue
// and run, so `heavy-run --help` is asked whether it lists `heavy-run
// sweep`; tessera-approvals is new, so being on PATH is enough. Remove the
// fallbacks (findSweep's and findApprove's `fleet` branch) when every host
// running Hestia has tessera-fleet #163 or later and tessera-approvals
// linked (host-config's bootstrap runs its install): the same removal
// tessera-fleet's fleet/lib/forward.py waits for.

export type QueueTool = 'heavy-run' | 'fleet' | 'tessera-approvals';

/** A tessera-fleet program on this host's PATH (and the user's program folder), or null. */
export function findQueueTool(name: QueueTool, searchPath = probePath()): string | null {
  return findProgram(name, searchPath);
}

/** How a command line starts: the program, and its subcommand words before the arguments. */
export type QueueCommand = { program: string; words: string[] };

const HELP_TIMEOUT_MS = 10_000;

/** Whether this heavy-run's usage lists `heavy-run <subcommand>` (an older one would queue it as a command instead). */
async function heavyRunLists(heavyRun: string, subcommand: string): Promise<boolean> {
  try {
    const { stdout } = await runProgram(heavyRun, ['--help'], { timeoutMs: HELP_TIMEOUT_MS });
    return new RegExp(`^\\s*heavy-run ${subcommand}\\b`, 'm').test(stdout);
  } catch {
    return false;
  }
}

/** `heavy-run sweep`, else (an older tessera-fleet) `fleet sweep`, else null. */
export async function findSweep(searchPath = probePath()): Promise<QueueCommand | null> {
  const heavyRun = findQueueTool('heavy-run', searchPath);
  if (heavyRun && await heavyRunLists(heavyRun, 'sweep')) return { program: heavyRun, words: ['sweep'] };
  const fleet = findQueueTool('fleet', searchPath);
  return fleet ? { program: fleet, words: ['sweep'] } : null;
}

/** `tessera-approvals approve`, else (an older tessera-fleet, or its install not run again) `fleet approve`, else null. */
export function findApprove(searchPath = probePath()): QueueCommand | null {
  const approvals = findQueueTool('tessera-approvals', searchPath);
  if (approvals) return { program: approvals, words: ['approve'] };
  const fleet = findQueueTool('fleet', searchPath);
  return fleet ? { program: fleet, words: ['approve'] } : null;
}

/** Single quotes for the shell Claude Code runs a hook's command in. */
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The hook command that runs heavy-run's guard on a Bash call; never fails the call. */
export function heavyRunGuardCommand(heavyRun: string): string {
  return `${quote(heavyRun)} guard --hook || true`;
}

/**
 * The environment naming the Hestia work session a CLI runs in, for
 * heavy-run (and fleet, through it) to record who sent a job: the CLI's
 * runtime id and Hestia's session id, e.g. `codex-cli:3f…`.
 */
export function heavyRunSessionEnv(cli: string, sessionId: string): Record<string, string> {
  return { HEAVY_RUN_SESSION: `${cli}:${sessionId}` };
}

/** The longest a sweep may take before it is stopped. */
export const SWEEP_TIMEOUT_MS = 5 * 60_000;
const APPROVE_TIMEOUT_MS = 60_000;

export type SweepResult = { ok: true } | { ok: false; reason: string };

/** The sweep (findSweep) for a removed worktree, applied. Never throws: a failure says why. */
export async function sweepWorktree(sweep: QueueCommand, worktree: string): Promise<SweepResult> {
  try {
    await runProgram(sweep.program, [...sweep.words, '--worktree', worktree, '--apply', '--json'], { timeoutMs: SWEEP_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}

/** What the approve did: wrote an approval, or found none this source may give. */
export type LedgerApproval = 'approved' | 'nothing';

/** The approve (findApprove) as the ledger for `commit`, in `folder`. Throws when it fails. */
export async function approveAsLedger(approve: QueueCommand, commit: string, folder: string): Promise<LedgerApproval> {
  const { stdout } = await runProgram(approve.program, [...approve.words, '--source', 'ledger', '--commit', commit], { cwd: folder, timeoutMs: APPROVE_TIMEOUT_MS });
  return /^approval \/ /m.test(stdout) ? 'approved' : 'nothing';
}

/**
 * The same, run in the main checkout of the repo the build's worktree
 * (`folder`) is in (ADR 0107): so a worktree parked since its build — gone
 * from disk, its branch kept — is approved all the same. Gone, the repo
 * among `projectFolders` that has the commit. Throws when none has it.
 */
export async function approveInRepo(approve: QueueCommand, commit: string, folder: string, projectFolders: () => Promise<readonly string[]>): Promise<LedgerApproval> {
  const checkout = await mainCheckoutFor(folder, commit, projectFolders);
  if (!checkout) throw new Error(`no repo of this host's projects has ${commit}`);
  return approveAsLedger(approve, commit, checkout);
}

/** The longest `fleet health --all` may take (it asks every registry host over ssh, 60 s each at most). */
export const HEALTH_TIMEOUT_MS = 5 * 60_000;

/** One needs-human record (fleet's `needs-human/<id>.json`, v 1), as Hestia reads it. */
export type FleetNeedsHuman = {
  /** The same problem on the same host and slot keeps its id; it comes back with a new `detectedAt`. */
  id: string;
  host: string;
  scope: 'host' | 'slot';
  slot: string | null;
  probe: string;
  detectedAt: string;
  updatedAt: string;
  /** What is wrong, in fleet's words. */
  what: string;
  /** What fleet tried itself. */
  tried: string[];
  /** What a person has to do. */
  do: string;
  /** When fleet's check passed again; null: still open. */
  resolvedAt: string | null;
};

/** A record or host fleet printed that couldn't be read: which, and the code. */
export type FleetHealthSkip = { host: string; code: 'FLEET_HEALTH_RECORD_INVALID' | 'FLEET_HEALTH_HOST_INVALID'; id: string | null };

/** What `fleet health --all --json` said: the records it read, the hosts it couldn't, and what was skipped. */
export type FleetHealth = { records: FleetNeedsHuman[]; unread: { host: string; reason: string }[]; skipped: FleetHealthSkip[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isTime = (value: unknown): value is string => isText(value) && !Number.isNaN(Date.parse(value));

function readRecord(raw: unknown): FleetNeedsHuman | null {
  if (!isObject(raw) || raw.v !== 1 || raw.kind !== 'needs-human') return null;
  const { id, host, scope, slot, probe, detectedAt, updatedAt, what, tried, resolvedAt } = raw;
  const todo = raw.do;
  if (!isText(id) || !isText(host) || (scope !== 'host' && scope !== 'slot') || !isText(probe) || !isTime(detectedAt) || !isTime(updatedAt)
    || typeof what !== 'string' || !isText(todo) || !Array.isArray(tried) || !tried.every((each) => typeof each === 'string')
    || (scope === 'slot' ? !isText(slot) : slot !== null && slot !== undefined) || (resolvedAt !== null && resolvedAt !== undefined && !isTime(resolvedAt))) return null;
  return { id, host, scope, slot: scope === 'slot' ? (slot as string) : null, probe, detectedAt, updatedAt, what, tried: [...tried] as string[], do: todo, resolvedAt: (resolvedAt as string | null | undefined) ?? null };
}

/** `fleet health --all --json`'s output in Hestia's types. Throws (FLEET_HEALTH_UNREADABLE) when it isn't that output at all. */
export function parseFleetHealth(stdout: string): FleetHealth {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    doc = null;
  }
  if (!isObject(doc) || doc.v !== 1 || !isObject(doc.hosts)) throw new Error('FLEET_HEALTH_UNREADABLE: not fleet health v1 output');
  const health: FleetHealth = { records: [], unread: [], skipped: [] };
  for (const [host, entry] of Object.entries(doc.hosts)) {
    if (isObject(entry) && typeof entry.error === 'string') {
      health.unread.push({ host, reason: entry.error });
      continue;
    }
    if (!isObject(entry) || (entry.records !== undefined && !Array.isArray(entry.records))) {
      health.skipped.push({ host, code: 'FLEET_HEALTH_HOST_INVALID', id: null });
      continue;
    }
    for (const raw of (entry.records ?? []) as unknown[]) {
      const record = readRecord(raw);
      if (record) health.records.push(record);
      else health.skipped.push({ host, code: 'FLEET_HEALTH_RECORD_INVALID', id: isObject(raw) && isText(raw.id) ? raw.id : null });
    }
  }
  return health;
}

/** `fleet health --all --json`, read. Throws when fleet fails or prints something else. */
export async function fleetHealth(fleet: string): Promise<FleetHealth> {
  const { stdout } = await runProgram(fleet, ['health', '--all', '--json'], { timeoutMs: HEALTH_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
  return parseFleetHealth(stdout);
}
