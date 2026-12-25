import { describe, expect, it } from 'vitest';
import { WIDE_CHAR } from '../../src/contract/wideChars.js';

describe('WIDE_CHAR', () => {
  it('Chinese, Japanese and Korean, with their punctuation, full-width forms and Bopomofo', () => {
    expect([...'專𠮷あア한ㄅ。「Ａ'].filter((char) => !WIDE_CHAR.test(char))).toEqual([]);
  });

  it('nothing else', () => {
    expect([...'aé1 -…→🙂'].filter((char) => WIDE_CHAR.test(char))).toEqual([]);
  });
});
