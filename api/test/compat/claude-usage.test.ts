import { userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { probeClaude } from '../../src/account-readers/claude.js';
import type { AccountRef } from '../../src/account-readers/types.js';

// What `claude -p /usage` says is not a documented interface. When the
// installed Claude Code changes, scripts/cli-compat.mjs runs this with it:
// the account signed in here is read once, for real (a local command, no
// cost). Not signed in, or without a subscription, there is nothing to tell.
const VERSION = process.env.HESTIA_COMPAT_CLAUDE_VERSION;

// The person's own home: the tests' temp HOME has no sign-in.
const account: AccountRef = {
  id: 'native:claude:default', provider: 'claude', name: 'default', source: 'native',
  home: '/nonexistent/claude', launch: ['claude'], env: { HOME: userInfo().homedir }, unsetEnv: [],
};

describe.skipIf(!VERSION)(`the quota as Claude Code ${VERSION} says it`, () => {
  it('has the account\'s 5 hours and week, with when they reset', async (context) => {
    const status = await probeClaude(account);
    const code = status.problem?.code;
    if (code === 'signed_out' || code === 'no_quota') return context.skip();
    expect(status.problem, status.error ?? undefined).toBeNull();
    expect(status.windows.map((window) => window.id)).toEqual(expect.arrayContaining(['five_hour', 'seven_day']));
    // A window nothing was used of has no reset; one that says it resets must be understood.
    for (const window of status.windows) if (window.resetsText) expect(window.resetsAt, window.resetsText).not.toBeNull();
  }, 100_000); // slow: the real CLI runs up to twice, each with 45 s of its own to answer on a busy host
});
