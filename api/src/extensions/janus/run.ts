import type { CommandRunner } from '../../module-host/types.js';

export const TIMEOUT_MS = 5_000;

export type JanusErrorCode = 'not_found' | 'command_failed' | 'timeout' | 'invalid_output';

/** A janus run that exited non-zero, timed out or printed something else than JSON. */
export class JanusRunError extends Error {
  constructor(readonly code: Exclude<JanusErrorCode, 'not_found'>, readonly stdout = '') { super(code); }
}

/** Runs janus through the host's runner (ModuleHost platform.run: Hestia's own environment without its secrets); its JSON. */
export async function runJanus(run: CommandRunner, executable: string, args: string[], timeoutMs = TIMEOUT_MS): Promise<unknown> {
  let stdout: string;
  try {
    stdout = await run(executable, args, { timeoutMs });
  } catch (error) {
    const failed = error as Error & { killed?: boolean; stdout?: string };
    throw new JanusRunError(failed.killed ? 'timeout' : 'command_failed', typeof failed.stdout === 'string' ? failed.stdout : '');
  }
  try { return JSON.parse(stdout) as unknown; } catch { throw new JanusRunError('invalid_output'); }
}
