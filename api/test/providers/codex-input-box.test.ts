import { describe, expect, it } from 'vitest';
import { findCodexInputBox } from '../../src/providers/codex-input-box.js';

describe('findCodexInputBox', () => {
  const footer = '  gpt-5 · ~/work · ? for shortcuts';

  it('finds the box above its footer, ignoring blank lines at the end', () => {
    expect(findCodexInputBox(['• Done.', '', '› hello', '', footer, '', ''])).toEqual({ at: 2, end: 5 });
    expect(findCodexInputBox(['›', '', footer])).toEqual({ at: 0, end: 3 });
  });

  it('is null for a numbered menu, and for a prompt further up the screen', () => {
    expect(findCodexInputBox(['Do you trust this folder?', '› 1. Yes', '  2. No'])).toBeNull();
    expect(findCodexInputBox(['› an earlier message', '1', '2', '3', '4', '5', '6'])).toBeNull();
    expect(findCodexInputBox([])).toBeNull();
  });
});
