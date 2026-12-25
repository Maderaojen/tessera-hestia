import { describe, expect, it } from 'vitest';
import { buildCodexResume, codexCliRuntime } from '../src/runtimes/codex-cli.js';

const SID = '01a10a0a-577d-78f0-b390-d594bfdf9eac';

describe('codexCliRuntime resume', () => {
  it('resumes in place, without the shared daemon, in the session folder', () => {
    expect(codexCliRuntime.resume).toEqual({ kind: 'in_place' });
    expect(buildCodexResume(SID, '/work/p')).toEqual({
      argv: ['codex', 'resume', '--no-daemon', '-C', '/work/p', SID], providerSessionId: SID,
    });
  });

  it('refuses anything but a thread id and an absolute folder', () => {
    expect(() => buildCodexResume('--last', '/work/p')).toThrow();
    expect(() => buildCodexResume(SID, 'relative')).toThrow();
  });

});
