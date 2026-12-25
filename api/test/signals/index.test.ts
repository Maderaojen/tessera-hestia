import { describe, expect, it, vi } from 'vitest';
import { emitSignal, onSignal, paneSample, sendFacts, sendStageChanges, type Signal } from '../../src/signals/index.js';
import type { OutgoingSend } from '../../src/records/types.js';

// The core's signals: built only when heard, a listener's failure kept
// from the core, and a send's stages read off two reconciles.

const signal: Signal = { type: 'transcript', at: '2026-12-14T00:00:00.000Z', sessionId: 's1', conversationId: 'c1', from: 'pending', to: 'resolved' };

describe('signals', () => {
  it('builds nothing while nobody listens', () => {
    const build = vi.fn(() => signal);
    emitSignal(build);
    expect(build).not.toHaveBeenCalled();
  });

  it('tells every listener, and a throwing one stops nothing', () => {
    const heard: Signal[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const offBad = onSignal(() => { throw new Error('boom'); });
    const off = onSignal((one) => heard.push(one));
    expect(() => emitSignal(() => signal)).not.toThrow();
    expect(heard).toEqual([signal]);
    off();
    offBad();
    emitSignal(() => signal);
    expect(heard).toHaveLength(1);
    error.mockRestore();
  });

  it('keeps a pane\'s last lines as its sample', () => {
    const pane = `${Array.from({ length: 60 }, (_, i) => `line ${i}   `).join('\n')}\n\n\n`;
    const sample = paneSample(pane);
    expect(sample.split('\n')).toHaveLength(40);
    expect(sample.endsWith('line 59')).toBe(true);
  });

  it('says what a send is', () => {
    expect(sendFacts('!ls')).toEqual({ text: '!ls', bang: true, slash: false });
    expect(sendFacts(' /status')).toEqual({ text: ' /status', bang: false, slash: true });
  });

  it('reads each send\'s stage off two reconciles', () => {
    const a: OutgoingSend = { text: 'hello there', at: '2026-12-14T00:00:00.000Z', flagged: false };
    const b: OutgoingSend = { text: '!ls', at: '2026-12-14T00:00:01.000Z', flagged: true };
    const c: OutgoingSend = { text: 'later', at: '2026-12-14T00:00:02.000Z', flagged: true, midReply: true };
    const d: OutgoingSend = { text: 'queued', at: '2026-12-14T00:00:03.000Z', flagged: false };
    const after = [{ ...c, flagged: false }, { ...d, receivedAt: '2026-12-14T00:00:04.000Z', flagged: true }];
    expect(sendStageChanges([a, b, c, d], after, false).map((change) => [change.send.text, change.stage])).toEqual([
      ['hello there', 'confirmed'], ['!ls', 'confirmed'], ['later', 'unflagged'], ['queued', 'received'], ['queued', 'flagged'],
    ]);
    expect(sendStageChanges([b], [], true).map((change) => change.stage)).toEqual(['dropped']);
    expect(sendStageChanges([{ ...b, cancelled: true }], [], false)).toEqual([]);
  });
});
