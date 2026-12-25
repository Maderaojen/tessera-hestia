import { describe, expect, it } from 'vitest';
import { literalKeys } from '../src/multiplexer/tmux/input.js';
import { THEN, tmuxArgv } from '../src/multiplexer/tmux/run.js';

// What tmux is handed so that no data argument reads as tmux's `;`
// (the real tmux behaviour is in test/multiplexer/contract.ts).
describe('tmux argv', () => {
  it('escapes a trailing ";" in data, keeps the separator, leaves the rest alone', () => {
    expect(tmuxArgv(['new-session', '-c', '/a;', THEN, 'set-option', ';', 'a;b', 'x\\'])).toEqual(['new-session', '-c', '/a\\;', ';', 'set-option', '\\;', 'a;b', 'x\\']);
  });

  it('refuses an argument ending in "\\;" rather than passing it changed', () => {
    expect(() => tmuxArgv(['-c', '/a\\;'])).toThrow(/tmux_argument_unsupported/);
  });

  it('types text ending in ";" with its last ";"s by their byte', () => {
    expect(literalKeys('t', 'find . -exec rm {} \\;;')).toEqual([
      ['send-keys', '-t', 't', '-l', '--', 'find . -exec rm {} \\'],
      ['send-keys', '-t', 't', '-H', '3b', '3b'],
    ]);
    expect(literalKeys('t', ';')).toEqual([['send-keys', '-t', 't', '-H', '3b']]);
    expect(literalKeys('t', 'plain')).toEqual([['send-keys', '-t', 't', '-l', '--', 'plain']]);
    expect(literalKeys('t', '')).toEqual([]);
  });
});
