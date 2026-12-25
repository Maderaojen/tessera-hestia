import { describe, expect, it } from 'vitest';
import { afterSessionEnd, isDraftSession } from '../src/session-end/policy.js';

// What follows a session's end, by its kind (session-end/policy.ts, ADR 0062).
const conversation = { draftLaunch: undefined, conversations: [], sessionKind: undefined };
const terminal = { ...conversation, sessionKind: 'terminal' as const };
const draft = { ...conversation, draftLaunch: { createdProject: false } };

describe('what follows a session end', () => {
  it("trashes a terminal session whose own shell exited, and keeps it when it ended any other way", () => {
    expect(afterSessionEnd(terminal, { what: 'tmux', endedBy: 'exit' })).toBe('trash');
    expect(afterSessionEnd(terminal, { what: 'tmux', endedBy: 'lost' })).toBe('keep');
    expect(afterSessionEnd(terminal, { what: 'tmux', endedBy: 'app' })).toBe('keep');
    expect(afterSessionEnd(terminal, { what: 'tmux', endedBy: null })).toBe('keep');
  });

  it('keeps a conversation session however its tmux ended: it has its history', () => {
    for (const endedBy of ['exit', 'lost', 'app', null] as const) expect(afterSessionEnd(conversation, { what: 'tmux', endedBy })).toBe('keep');
    expect(afterSessionEnd(conversation, { what: 'first_launch' })).toBe('keep');
  });

  it("discards a draft's session however it ends, before its first CLI is confirmed", () => {
    expect(afterSessionEnd(draft, { what: 'tmux', endedBy: 'exit' })).toBe('discard');
    expect(afterSessionEnd(draft, { what: 'first_launch' })).toBe('discard');
    expect(afterSessionEnd(draft, { what: 'delete' })).toBe('discard');
    // Once it has a conversation, it is one for good.
    const confirmed = { ...draft, conversations: [{}] as never[] };
    expect(isDraftSession(confirmed)).toBe(false);
    expect(afterSessionEnd(confirmed, { what: 'delete' })).toBe('trash');
  });

  it("trashes on the app's delete", () => {
    expect(afterSessionEnd(conversation, { what: 'delete' })).toBe('trash');
    expect(afterSessionEnd(terminal, { what: 'delete' })).toBe('trash');
  });

  it("keeps a branch line's or a delegate's session the app closed (收掉, 清理): only its record is left", () => {
    const child = { ...conversation, conversations: [{}] as never[] };
    expect(afterSessionEnd(child, { what: 'tmux', endedBy: 'app' })).toBe('keep');
  });
});
