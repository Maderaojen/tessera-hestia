import { describe, expect, it } from 'vitest';
import { countFound, findNeedle, findPlaces, foldFindChar, foldedMatches, foldForFind, foldText, hasEveryWord, markdownAsShown } from '../../src/contract/textFind.js';

describe('find folding', () => {
  it('folds width, case and white space runs', () => {
    expect(foldForFind('ＡＰＩ  Call\n\tNow')).toBe('api call now');
    expect(findNeedle('  Ｈｅｌｌｏ  ')).toBe('hello');
    expect(countFound('Api, API, ａｐｉ', findNeedle('api'))).toBe(3);
  });

  it('takes the query as text, never a pattern', () => {
    expect(countFound('a.b axb (x)', findNeedle('a.b'))).toBe(1);
    expect(countFound('a.b axb (x)', findNeedle('(x)'))).toBe(1);
  });

  it('maps what is found back to the characters it came from', () => {
    const text = '😀 Ｂｉｇ  deal';
    const ranges = foldedMatches(foldText(text, foldFindChar, { collapseSpaces: true }), findNeedle('big deal'));
    expect(ranges.map(([start, end]) => text.slice(start, end))).toEqual(['Ｂｉｇ  deal']);
  });

  it('wants every word somewhere for a filter', () => {
    expect(hasEveryWord('alpha  BETA', ['Alpha project', 'beta'])).toBe(true);
    expect(hasEveryWord('alpha gamma', ['Alpha project', 'beta'])).toBe(false);
    expect(hasEveryWord('  ', ['x'])).toBe(true);
  });
});

describe('a reply as shown', () => {
  const shown = (markdown: string) => foldForFind(markdownAsShown(markdown)).trim();
  it.each([
    ['See [the guide](https://example.com/a_(b)) now', 'see the guide now'],
    ['This is **very** _really_ ~~gone~~ *it*', 'this is very really gone it'],
    ['snake_case_name and 2 * 3 * 4', 'snake_case_name and 2 * 3 * 4'],
    ['Run `npm **ci**` first', 'run npm **ci** first'],
    ['# Steps\n\n- one\n- [x] two\n\n1. three\n> quoted', 'steps one two three quoted'],
    ['```js\nconst a = 1;\n```', 'const a = 1;'],
    ['| a | b |\n|---|:-:|\n| c | d |', 'a b c d'],
    ['Escaped \\*star\\* &amp; <b>tag</b> <https://x.dev>', 'escaped *star* & tag https://x.dev'],
    ['![alt text](https://x/p.png)', ''],
  ])('%s', (markdown, text) => {
    expect(shown(markdown)).toBe(text);
  });
});

describe('places', () => {
  it('lists each message where the words are, how many times, in order', () => {
    const turns = [{ index: 4, user: { text: 'deploy it' }, followUps: [{ text: 'and deploy again' }], assistant: { text: 'Deployed: **deploy** done, [deploy](http://deploy)' } }];
    expect(findPlaces([{ id: 'c1', turns }], findNeedle('Deploy'))).toEqual([
      { conversationId: 'c1', turnIndex: 4, part: 'user', followUpIndex: null, count: 1 },
      { conversationId: 'c1', turnIndex: 4, part: 'followUp', followUpIndex: 0, count: 1 },
      { conversationId: 'c1', turnIndex: 4, part: 'assistant', followUpIndex: null, count: 3 },
    ]);
  });
});
