// Reading what a tmux control client prints (ADR 0111 decision 6, 11): a
// pure parser, fed what the client wrote and giving back what happened.
// Tested on recorded transcripts of each tmux version
// (test/fixtures/tmux-control/).
//
// tmux control mode (tmux(1) "CONTROL MODE"): every command's result comes
// between `%begin <time> <number> <flags>` and `%end` (or `%error`) with the
// same three; notifications are lines starting with `%` outside those
// blocks. A pane's output (`%output`, `%extended-output`) is escaped (bytes
// under 0x20 and `\` as octal), so a pane can't print a line of its own;
// a command's result is not: a captured screen comes as it is, and may hold
// a line that looks like tmux's. So the pane's text is never trusted:
// notifications count only outside a block, a block ends only on the
// `%end` with its own time, number and flags, and anything else outside a
// block (text, an `%end` with no `%begin`) is a desync: the caller drops
// the client and polls (control.ts). Seen on tmux 3.4: the `%pause` and
// `%continue` a `refresh-client -A` causes come inside that command's block
// (3.8: after it); they are handed back as the block's lines, and the
// caller, which knows which command the block answers, reads them there.

export type ControlEvent =
  /** The pane printed (`%output`, `%extended-output`). */
  | { kind: 'output'; pane: string }
  /** tmux stopped sending the pane's output (pause-after, or asked to). */
  | { kind: 'pause'; pane: string }
  | { kind: 'continue'; pane: string }
  /** The window's size or panes changed (`%layout-change`), another pane became active (`%window-pane-changed`), a pane entered or left a mode (`%pane-mode-changed`). */
  | { kind: 'layout' }
  /** The client is done (`%exit`). `%client-detached` is said of any client leaving the session, so it isn't one. */
  | { kind: 'exit' }
  /** A command's result: `ok` false for `%error`. */
  | { kind: 'reply'; ok: boolean; lines: string[] }
  /** A line that can't be tmux's here: nothing after it is read. */
  | { kind: 'desync'; line: string };

const PANE_ID = /^%\d+$/;
const BEGIN = /^%begin (\d+) (\d+) (\d+)$/;
const NOTIFICATION = /^%([a-z][a-z-]*)(?: (.*))?$/;

/** Feed it what the client printed, in any chunks; each call gives the events of the lines it completed. */
export class ControlParser {
  private rest = '';
  private block: { end: string; error: string; lines: string[] } | null = null;
  private desynced = false;

  feed(text: string): ControlEvent[] {
    const events: ControlEvent[] = [];
    this.rest += text;
    let at: number;
    while (!this.desynced && (at = this.rest.indexOf('\n')) >= 0) {
      const line = this.rest.slice(0, at);
      this.rest = this.rest.slice(at + 1);
      const event = this.line(line);
      if (event) events.push(event);
    }
    if (this.desynced) this.rest = '';
    return events;
  }

  private line(line: string): ControlEvent | null {
    if (this.block) {
      if (line === this.block.end || line === this.block.error) {
        const reply: ControlEvent = { kind: 'reply', ok: line === this.block.end, lines: this.block.lines };
        this.block = null;
        return reply;
      }
      this.block.lines.push(line);
      return null;
    }
    const begin = BEGIN.exec(line);
    if (begin) {
      const stamp = `${begin[1]} ${begin[2]} ${begin[3]}`;
      this.block = { end: `%end ${stamp}`, error: `%error ${stamp}`, lines: [] };
      return null;
    }
    const notification = NOTIFICATION.exec(line);
    if (!notification) return this.lost(line);
    const [, name, rest = ''] = notification;
    const first = rest.split(' ', 1)[0] ?? '';
    switch (name) {
      case 'output':
      case 'extended-output':
        return PANE_ID.test(first) ? { kind: 'output', pane: first } : this.lost(line);
      case 'pause':
      case 'continue':
        return PANE_ID.test(first) ? { kind: name, pane: first } : this.lost(line);
      case 'layout-change':
      case 'window-pane-changed':
      case 'pane-mode-changed':
        return { kind: 'layout' };
      case 'exit':
        return { kind: 'exit' };
      case 'begin':
      case 'end':
      case 'error':
        return this.lost(line);
      default:
        // Every other notification (windows renamed, sessions changed, a
        // newer tmux's own) says nothing of the screen.
        return null;
    }
  }

  private lost(line: string): ControlEvent {
    this.desynced = true;
    this.block = null;
    return { kind: 'desync', line: line.slice(0, 120) };
  }
}
