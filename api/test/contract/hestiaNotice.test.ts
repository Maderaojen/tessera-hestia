import { describe, expect, it } from 'vitest';
import { hestiaNoticeText, readHestiaNotice } from '../../src/contract/hestiaNotice.js';

// The failed-checks message as the user saw it in the chat (2026-11-22), typed before notices were tagged.
const SCREENSHOT = '工單「工單清單和標記更清楚：一眼看到哪裡需要我、位置不跳、按了有回應」（01a1fe0f-368b-7004-a15b-b551e9c14de8）送上去合併的分支 ticket/b551e9c14de8-list-polish，自動檢查沒過：pr / checks、pr / checks 2/2 (quasar)。這張工單回到進行中：在它的工作區修好、跑過相關的檢查，再跑一次 scripts/land.sh。修不好或需要使用者決定時，在這一輪的 block 用 blocked 說明原因。';

// What Hestia itself sends into a conversation, as the CLI gets it and as
// a client reads it back from the transcript (the chat's notice row).
describe('hestia notices', () => {
  const body = '工單「改標題」（t-1）送上去合併的分支 ticket/t-1，自動檢查沒過：pr / checks。再跑一次 scripts/land.sh。';

  it('gives the CLI the whole instruction on one line, tagged and saying no one typed it', () => {
    const text = hestiaNoticeText({ kind: 'checks.failed', pr: 176 }, body);
    expect(text).toBe(`[Hestia 自動通知 checks.failed pr=176] ${body}（這是 Hestia 自動送的通知，不是使用者打的字）`);
    expect(text).not.toContain('\n');
  });

  it('reads back its kind, its values and the instruction', () => {
    expect(readHestiaNotice(hestiaNoticeText({ kind: 'checks.failed', pr: 176 }, body))).toEqual({ kind: 'checks.failed', params: { pr: '176' }, body });
    expect(readHestiaNotice(hestiaNoticeText({ kind: 'checks.failed' }, body))).toEqual({ kind: 'checks.failed', params: {}, body });
  });

  it('keeps values with spaces and brackets whole', () => {
    const text = hestiaNoticeText({ kind: 'session.message', name: 'Hestia #3 [dev] a=b' }, '請讀 /tmp/x.md');
    expect(readHestiaNotice(text)).toEqual({ kind: 'session.message', params: { name: 'Hestia #3 [dev] a=b' }, body: '請讀 /tmp/x.md' });
  });

  it('reads it back however the CLI wrapped it', () => {
    const text = hestiaNoticeText({ kind: 'checks.failed', pr: 9 }, body);
    const wrapped = `  ${text.slice(0, 12)}\n${text.slice(12, 60)}\n  ${text.slice(60, -8)}\n${text.slice(-8)}\n`;
    const read = readHestiaNotice(wrapped);
    expect(read?.kind).toBe('checks.failed');
    expect(read?.params).toEqual({ pr: '9' });
    expect(read?.body.replace(/\s+/g, '')).toBe(body.replace(/\s+/g, ''));
  });

  it('is null for the user\'s own words and for lines typed before notices were tagged', () => {
    expect(readHestiaNotice('幫我看一下 PR #176')).toBeNull();
    expect(readHestiaNotice(body)).toBeNull();
    expect(readHestiaNotice('[Hestia 指派 d-1] 被指派者已交付')).toBeNull();
    expect(readHestiaNotice('我打了 [Hestia 自動通知 checks.failed] 這幾個字')).toBeNull();
    expect(readHestiaNotice('[Hestia 自動通知 Bad_Kind] x')).toBeNull();
    expect(readHestiaNotice('[Hestia 自動通知 checks.failed pr] x')).toBeNull();
  });

  it('makes a multi-line instruction one line', () => {
    expect(hestiaNoticeText({ kind: 'checks.failed' }, 'a\n  b')).toContain('] a b（');
  });

  describe('typed before notices were tagged', () => {
    // The templates they were typed from are checked against their copies by
    // their senders' own tests: the ledger's,
    // session-mention's (test/extensions/session-mention/notice.test.ts).
    it('reads the failed-checks message the user saw as a notice, with no pull request number in it', () => {
      expect(readHestiaNotice(SCREENSHOT)).toEqual({ kind: 'checks.failed', params: {}, body: SCREENSHOT });
      // However the CLI wrapped it.
      expect(readHestiaNotice(`${SCREENSHOT.slice(0, 40)}\n  ${SCREENSHOT.slice(40)}\n`)?.kind).toBe('checks.failed');
    });

    it('is not the user quoting part of one', () => {
      expect(readHestiaNotice(`為什麼${SCREENSHOT}`)).toBeNull();
      expect(readHestiaNotice(SCREENSHOT.slice(0, 80))).toBeNull();
      expect(readHestiaNotice('自動檢查沒過：pr / checks')).toBeNull();
    });
  });
});
