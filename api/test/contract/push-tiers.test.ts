// 測試：推播分四級（ADR 0125，工單 Q-T1362）：每個事件的等級與手機沒抓到內容時的用字種類、各設定等級收哪幾級
import { describe, expect, it } from 'vitest';
import { PUSH_EVENTS, PUSH_LEVEL_TIERS } from '../../src/contract/pushTiers.js';

describe('push tiers', () => {
  it('puts each event in the tier the owner agreed to (使用者：「通知太頻繁」)', () => {
    const tiers = Object.fromEntries(Object.entries(PUSH_EVENTS).map(([event, { tier }]) => [event, tier]));
    expect(tiers).toEqual({
      'session.approval': 'needs_me',
      'session.stalled': 'needs_me',
      'session.finished': 'done',
      'ledger.ask': 'needs_me',
      'ledger.blocked': 'needs_me',
      'ledger.suggest_keep': 'needs_me',
      'ledger.suggest_withdraw': 'needs_me',
      'ledger.done': 'done',
      'ledger.delivery_wait': 'needs_me',
      'app_preview.ready': 'done',
      'delegation.needs_you': 'needs_me',
      'delegation.delivered': 'done',
      'delegation.progress': 'fyi',
      'fork.needs_you': 'needs_me',
      'fork.progress': 'fyi',
      'continuity.needs_you': 'needs_me',
      'continuity.progress': 'fyi',
      'session_mention.limit': 'needs_me',
      'device.added': 'needs_me',
      'host_status.alert': 'fyi',
      'host_maintenance.security': 'fyi',
    });
  });

  it('keeps the wording a phone falls back to for a conversation\'s own events', () => {
    expect(PUSH_EVENTS['session.approval'].kind).toBe('approval');
    expect(PUSH_EVENTS['session.stalled'].kind).toBe('stalled');
    expect(PUSH_EVENTS['session.finished'].kind).toBe('finished');
    expect(PUSH_EVENTS['continuity.needs_you'].kind).toBe('limit');
  });

  it('reads the settings stored before the tiers: 全部 is what needs you and what is done, 只有需要我的 only what needs you', () => {
    expect(PUSH_LEVEL_TIERS).toEqual({ all: ['needs_me', 'done'], needs_me: ['needs_me'], off: [] });
  });
});
