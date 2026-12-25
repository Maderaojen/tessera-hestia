import { runProgram } from '../programs/run-program.js';

// `sshd -T`: sshd's settings as it would run with them, for whether it lets
// a password in (deviceKeys.ts sshdPasswordAuth). It often needs root (the
// host's private keys), and then this is null and sshd_config is read
// instead; nothing waits on it for long. The same binary and flag on macOS
// and Linux, so no platform port.
export async function sshdTestOutput(binary = '/usr/sbin/sshd', timeoutMs = 3000): Promise<string | null> {
  try {
    return (await runProgram(binary, ['-T'], { timeoutMs, maxBuffer: 256 * 1024 })).stdout;
  } catch {
    return null;
  }
}
