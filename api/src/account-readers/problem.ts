import type { AccountProblemCode, AccountState, AccountStatus } from '../contract/accountStatus.js';
import { runProgram, type ProgramFailure } from '../programs/run-program.js';
import { probePath } from '../programs/probe-path.js';
import type { AccountRef } from './types.js';

// Why an account's usage couldn't be read, as one of the contract's fixed
// codes: the app says it in words and offers what to do about it. Every
// provider's reading fails through here, so none ends as a bare error.

const STATE: Record<AccountProblemCode, AccountState> = {
  signed_out: 'unauthenticated',
  not_installed: 'not_installed',
  no_quota: 'unsupported',
  timed_out: 'error',
  no_answer: 'error',
  unreadable: 'error',
};

/** `status` as a reading that failed: its state follows from the code. `error` is the host's own wording, for its log and older apps. */
export function failReading(status: AccountStatus, code: AccountProblemCode, error: string): AccountStatus {
  return { ...status, state: STATE[code], problem: { code, cliVersion: null }, error };
}

/** The CLI had all its time and didn't finish. */
export class ReadingTimeout extends Error {}

/** `status` for a run that threw: not there, out of time, or ended with an error of its own. */
export function failRun(status: AccountStatus, error: unknown): AccountStatus {
  const failure = error as ProgramFailure;
  // The program's own last words; execFile's message quotes the whole command.
  const said = failure.stderr?.trim().split('\n').at(-1)?.trim() || failure.message;
  if (failure.code === 'ENOENT' || /command not found|No such file/i.test(said)) return failReading(status, 'not_installed', said);
  if (error instanceof ReadingTimeout || failure.killed) return failReading(status, 'timed_out', failure.message);
  return failReading(status, 'no_answer', said);
}

/** The environment a CLI is asked in as this account. */
export function accountEnv(account: AccountRef): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: probePath(), ...account.env };
  for (const name of account.unsetEnv) delete env[name];
  return env;
}

/** The account's CLI version ("2.1.358"), or null when it doesn't say. */
export async function readCliVersion(account: AccountRef): Promise<string | null> {
  try {
    const { stdout } = await runProgram(account.launch[0]!, [...account.launch.slice(1), '--version'], { env: accountEnv(account), timeoutMs: 10_000 });
    return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null;
  } catch {
    return null;
  }
}
