// What a fake tmux prints for `list-panes -a -F <format>`: the format the
// call asked for (src/multiplexer/tmux/panes.ts PANES_FORMAT), filled in
// from each pane, so the fake's lines change with the real format. A
// field the format asks for that this fake doesn't know throws: the test
// then learns of the new field instead of parsing a line tmux wouldn't print.

export type ListedPane = {
  session: string;
  command: string;
  pid: number;
  /** /dev path; null when the pane has none (`-` in the line). */
  tty: string | null;
  /** tmux's id for the pane, `%3`. */
  id: string;
  /** The window's last output, whole seconds. */
  activity: number;
  /** The active pane of the active window: what `-t <session>` picks. Default true. */
  active?: boolean;
  cols?: number;
  rows?: number;
  alternate?: boolean;
  history?: number;
  cursorX?: number;
  cursorY?: number;
};

function fieldOf(pane: ListedPane, name: string): string {
  const active = pane.active ?? true;
  switch (name) {
    case 'window_active': return '1';
    case 'pane_active': return active ? '1' : '0';
    case 'pane_pid': return String(pane.pid);
    case 'pane_tty': return pane.tty ?? '';
    case 'pane_id': return pane.id;
    case 'window_activity': return String(pane.activity);
    case 'pane_width': return String(pane.cols ?? 80);
    case 'pane_height': return String(pane.rows ?? 24);
    case 'alternate_on': return pane.alternate ? '1' : '0';
    case 'history_size': return String(pane.history ?? 0);
    case 'cursor_x': return String(pane.cursorX ?? 0);
    case 'cursor_y': return String(pane.cursorY ?? 0);
    case 'session_name': return pane.session;
    case 'pane_current_command': return pane.command;
    default: throw new Error(`fake tmux: list-panes field #{${name}} not known`);
  }
}

/** One pane's line in the format: `#{name}` and tmux's `#{?name,#{name},else}`. */
export function listPanesLine(format: string, pane: ListedPane): string {
  return format
    .replace(/#\{\?(\w+),#\{(\w+)\},([^}]*)\}/g, (_, test: string, value: string, otherwise: string) => fieldOf(pane, test) ? fieldOf(pane, value) : otherwise)
    .replace(/#\{(\w+)\}/g, (_, name: string) => fieldOf(pane, name));
}

/** What `tmux list-panes … -F <format>` prints for `panes`, the format taken from the call's own arguments. */
export function listPanesOutput(args: readonly string[], panes: readonly ListedPane[]): string {
  const at = args.indexOf('-F');
  if (at < 0) throw new Error('fake tmux: list-panes without -F');
  return panes.map((pane) => `${listPanesLine(args[at + 1]!, pane)}\n`).join('');
}
