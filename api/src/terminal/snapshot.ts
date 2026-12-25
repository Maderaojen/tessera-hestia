import { nudge, subscribe } from '../streams/pane-stream.js';
import * as multiplexer from '../multiplexer/index.js';
import type { TerminalTransport } from './transport.js';

// The snapshot terminal (ADR 0055, ADR 0060): the pane captured whole on a
// beat (streams/pane-stream.ts, shared by every viewer of the same view) and input
// put in with tmux — typed with send-keys, several lines or a long text as
// one paste (paste-buffer), keys by tmux's names. The screen is the pane's
// own size; scrolling back reads tmux's history (or, for a full-screen
// CLI, the history collected by sync/paneScroll.ts).

/** Line breaks as a terminal sends them, and none at the end: Enter is the input's own. */
export function normalizeTerminalText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
}

export const snapshotTransport: TerminalTransport = {
  id: 'snapshot',
  capabilities: { output: 'snapshot', input: 'events', resize: false, scrollback: 'tmux' },
  output: subscribe,
  async input(tmuxName, input) {
    if (input.type === 'key') {
      // `q` is the letter: typed, not a key name.
      if (input.key === 'q') await multiplexer.typeText(tmuxName, 'q');
      else await multiplexer.sendKey(tmuxName, input.key);
    } else {
      const text = normalizeTerminalText(input.text);
      if (text.includes('\n') || Buffer.byteLength(text) > multiplexer.maxTypedBytes()) await multiplexer.pasteText(tmuxName, text);
      else if (text.length > 0) await multiplexer.typeText(tmuxName, text);
      if (input.enter) await multiplexer.sendKey(tmuxName, 'Enter');
    }
    // What it printed shows without waiting for the stream's next beat.
    nudge(tmuxName);
  },
};
