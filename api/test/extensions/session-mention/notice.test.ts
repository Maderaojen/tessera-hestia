import { describe, expect, it } from 'vitest';
import { readHestiaNotice } from '../../../src/contract/hestiaNotice.js';
import typed from '../../../src/contract/prompts/typed.json' with { type: 'json' };
import sessionMention from '../../../src/i18n/prompts/sessionMention.json' with { type: 'json' };

// Another session's message typed before Hestia's notices were tagged, as
// the core reads it back (src/contract/hestiaNotice.ts): by a copy of this
// extension's template, kept the same. Until 2026-12-06 in the core's
// test/contract/hestiaNotice.test.ts, which read this extension's text file.
describe('a message from another session, typed before notices were tagged', () => {
  it('the core reads it by the very template it was typed from (the copy kept the same as the sender\'s)', () => {
    expect(typed['typed.notice.legacySessionMessage']).toBe(sessionMention['sessionMention.message.incoming']);
  });

  it('reads it as another session\'s message, with whose it is', () => {
    const line = sessionMention['sessionMention.message.incoming'].replace('{name}', '登入修正').replace('{id}', 's-1').replace('{file}', '/state/session-mention/m1.md');
    expect(readHestiaNotice(line)).toEqual({ kind: 'session.message', params: { name: '登入修正' }, body: line });
  });
});
