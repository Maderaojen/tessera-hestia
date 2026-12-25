import { describe, expect, it, vi } from 'vitest';
import type { RecapScheduler } from '../../../src/extensions/recap/scheduler.js';
import { watchSessions } from '../../../src/extensions/recap/wiring.js';
import type { ModuleConversationsChange } from '../../../src/module-host/types.js';

// The session changes as the host's port tells them (ModuleHost.conversations.onChanged).

type Seen = { replying?: string | null; fingerprints?: Record<string, string> };
const FINGERPRINTS = { c1: 'a', c2: 'b' };

describe('watchSessions', () => {
  function setUp() {
    let observer: ((change: ModuleConversationsChange) => void) | null = null;
    const scheduler = {
      conversationChanged: vi.fn(async () => {}), sessionChanged: vi.fn(async () => {}), sessionRemoved: vi.fn(),
    } as unknown as RecapScheduler;
    watchSessions(scheduler, (fn) => {
      observer = fn;
      return () => {};
    });
    const emit = (change: ModuleConversationsChange) => observer!(change);
    const changeOf = (type: 'update' | 'restored', seen: Seen = {}): ModuleConversationsChange => ({
      sessionId: 's1', type, activeConversationId: 'c2', replyingConversationId: seen.replying ?? null, fingerprints: seen.fingerprints ?? FINGERPRINTS,
    });
    const update = (seen: Seen = {}) => emit(changeOf('update', seen));
    return { scheduler, emit, update, changeOf };
  }

  it('a conversation whose turns changed starts its wait over; nothing else does', () => {
    const { scheduler, update } = setUp();
    update();
    expect(scheduler.conversationChanged).toHaveBeenCalledWith('s1', 'c2');
    vi.mocked(scheduler.conversationChanged).mockClear();
    update();
    expect(scheduler.conversationChanged).not.toHaveBeenCalled();
    update({ fingerprints: { ...FINGERPRINTS, c2: 'c' } });
    expect(scheduler.conversationChanged).toHaveBeenCalledWith('s1', 'c2');
    expect(scheduler.sessionChanged).not.toHaveBeenCalled();
  });

  it('a reply starting or finishing has the plans worked out again', () => {
    const { scheduler, update } = setUp();
    update();
    update({ replying: 'c2' });
    update();
    expect(scheduler.sessionChanged).toHaveBeenCalledTimes(2);
  });

  it('a deleted session leaves the queue; a restored one is planned again', () => {
    const { scheduler, emit, update, changeOf } = setUp();
    update();
    emit({ sessionId: 's1', type: 'deleted' });
    expect(scheduler.sessionRemoved).toHaveBeenCalledWith('s1');
    emit(changeOf('restored'));
    expect(scheduler.sessionChanged).toHaveBeenCalledWith('s1');
  });
});
