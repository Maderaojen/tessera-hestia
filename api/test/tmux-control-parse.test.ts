import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ControlParser, type ControlEvent } from '../src/multiplexer/tmux/control-parse.js';

// 測試：讀 tmux 控制模式的輸出（ADR 0111 決策 6、11），用 quasar（3.8）與
// pulsar（3.4）真的錄下來的樣本（test/fixtures/tmux-control/）。

const FIXTURES = path.resolve(import.meta.dirname, 'fixtures', 'tmux-control');
const VERSIONS = ['3.4', '3.8'] as const;

function read(version: string, file: string): string {
  return readFileSync(path.join(FIXTURES, version, file), 'utf8');
}

function parse(text: string, chunk = 0): ControlEvent[] {
  const parser = new ControlParser();
  if (!chunk) return parser.feed(text);
  const events: ControlEvent[] = [];
  for (let at = 0; at < text.length; at += chunk) events.push(...parser.feed(text.slice(at, at + chunk)));
  return events;
}

/** The events, outputs folded into a count per pane run. */
function outline(events: ControlEvent[]): string[] {
  const lines: string[] = [];
  for (const event of events) {
    const line = event.kind === 'output' ? `output ${event.pane}`
      : event.kind === 'pause' || event.kind === 'continue' ? `${event.kind} ${event.pane}`
        : event.kind === 'reply' ? `reply ${event.ok ? 'ok' : 'error'} ${event.lines.length}`
          : event.kind === 'desync' ? `desync ${event.line}` : event.kind;
    if (line === lines.at(-1)) continue;
    lines.push(line);
  }
  return lines;
}

describe('the control-mode parser on recorded tmux', () => {
  it.each(VERSIONS)('tmux %s basic: the attach reply, output, a reply, resize, another pane, exit', (version) => {
    const events = parse(read(version, 'basic.txt'));
    expect(outline(events)).toEqual(version === '3.4'
      ? ['reply ok 0', 'reply ok 1', 'output %0', 'layout', 'output %0', 'layout', 'output %0', 'layout', 'output %1', 'exit']
      : ['reply ok 0', 'output %0', 'reply ok 1', 'output %0', 'layout', 'output %0', 'layout', 'output %0', 'layout', 'exit']);
    // A command's result as tmux printed it.
    expect(events.filter((event) => event.kind === 'reply')[1]).toEqual({ kind: 'reply', ok: true, lines: ['%0 100x30'] });
  });

  it.each(VERSIONS)('tmux %s basic reads the same in chunks of any size', (version) => {
    const text = read(version, 'basic.txt');
    for (const chunk of [1, 7, 64]) expect(parse(text, chunk)).toEqual(parse(text));
  });

  it.each(VERSIONS)('tmux %s: a screen holding a fake %%end, %%begin and %%exit stays the screen', (version) => {
    const replies = parse(read(version, 'pause-and-blocks.txt')).filter((event) => event.kind === 'reply');
    const screen = replies[1]!;
    expect(screen.kind === 'reply' && screen.ok).toBe(true);
    const lines = screen.kind === 'reply' ? screen.lines : [];
    expect(lines.slice(1, 5)).toEqual(['%end 0 0 1', '%begin 0 0 1', '%exit', 'plain']);
    expect(lines).toHaveLength(30); // the 30 rows, blank ones included
    expect(replies[2]).toEqual({ kind: 'reply', ok: true, lines: ['%0 100x30 0'] });
    // A refused command: %error, its message the block.
    expect(replies[3]).toEqual({ kind: 'reply', ok: false, lines: ["can't find pane: no-such-session"] });
  });

  it.each(VERSIONS)('tmux %s: a pause and continue asked for, and the pause tmux makes itself', (version) => {
    const events = parse(read(version, 'pause-and-blocks.txt'));
    const replies = events.filter((event) => event.kind === 'reply');
    // The refresh-client -A replies: 3.4 puts the %pause/%continue it causes
    // inside them, 3.8 after them.
    const asked = replies.slice(4).map((event) => (event.kind === 'reply' ? event.lines : []));
    expect(asked).toEqual(version === '3.4' ? [['%pause %0'], ['%continue %0'], ['%continue %0']] : [[], [], []]);
    const notified = events.filter((event) => event.kind === 'pause' || event.kind === 'continue').map((event) => `${event.kind} ${'pane' in event ? event.pane : ''}`);
    // The stall while the pane floods: tmux pauses it itself (pause-after=1), outside any block.
    expect(notified).toEqual(version === '3.4' ? ['pause %0'] : ['pause %0', 'continue %0', 'pause %0', 'continue %0']);
    expect(outline(events).slice(-3)).toEqual(version === '3.4' ? ['reply ok 1', 'layout', 'exit'] : ['continue %0', 'layout', 'exit']);
    expect(events.at(-1)).toEqual({ kind: 'exit' });
    expect(events.some((event) => event.kind === 'desync')).toBe(false);
  });
});

describe('the control-mode parser on what tmux would never print', () => {
  it('an %end with no %begin is a desync, and nothing after it is read', () => {
    expect(parse('%end 1 2 1\n%output %0 hi\n')).toEqual([{ kind: 'desync', line: '%end 1 2 1' }]);
  });

  it('a block ends only on the %end with its own time, number and flags', () => {
    const events = parse('%begin 10 5 1\n%end 10 5 0\n%end 10 6 1\n%error 10 5 1\n');
    expect(events).toEqual([{ kind: 'reply', ok: false, lines: ['%end 10 5 0', '%end 10 6 1'] }]);
  });

  it('text outside a block is a desync: the rest of a screen a fake %end cut short', () => {
    const events = parse('%begin 10 5 1\nscreen\n%end 10 5 1\nmore screen\n%exit\n');
    expect(events).toEqual([{ kind: 'reply', ok: true, lines: ['screen'] }, { kind: 'desync', line: 'more screen' }]);
  });

  it('an output whose pane is not a pane id is a desync', () => {
    expect(parse('%output 0 hi\n')).toEqual([{ kind: 'desync', line: '%output 0 hi' }]);
  });

  it('notifications it has no use for, and a newer tmux\'s own, say nothing', () => {
    expect(parse('%sessions-changed\n%window-renamed @0 zsh\n%client-detached /dev/ttys001\n%some-future-thing a b\n')).toEqual([]);
  });

  it('keeps a line that is not finished until it is', () => {
    const parser = new ControlParser();
    expect(parser.feed('%outp')).toEqual([]);
    expect(parser.feed('ut %3 x\n')).toEqual([{ kind: 'output', pane: '%3' }]);
  });
});
