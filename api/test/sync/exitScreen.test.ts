import { describe, expect, it } from 'vitest';
import { EXIT_SCREEN_TUNING, exitScreenText } from '../../src/sync/exitScreen.js';

describe('exitScreenText', () => {
  it('keeps what is on the pane without the blank lines around it or trailing spaces', () => {
    expect(exitScreenText('\n\n  error: boom   \r\nResume this session with:\n\n')).toBe('  error: boom\nResume this session with:');
  });

  it('is nothing for an empty pane', () => {
    expect(exitScreenText('\n   \n')).toBeNull();
  });

  it('keeps the last lines, and no more characters than it may', () => {
    const many = Array.from({ length: EXIT_SCREEN_TUNING.lines + 50 }, (_, n) => `line ${n}`).join('\n');
    const kept = exitScreenText(many)!.split('\n');
    expect(kept).toHaveLength(EXIT_SCREEN_TUNING.lines);
    expect(kept.at(-1)).toBe(`line ${EXIT_SCREEN_TUNING.lines + 49}`);
    const wide = Array.from({ length: 50 }, () => 'x'.repeat(1000)).join('\n');
    expect(exitScreenText(wide)!.length).toBeLessThanOrEqual(EXIT_SCREEN_TUNING.chars);
  });
});
