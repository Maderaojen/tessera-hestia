# tmux control-mode transcripts

What a tmux control client (`tmux -C attach`) prints, recorded on real tmux
for the control-mode parser (ADR 0111 decision 11,
`src/multiplexer/tmux/control-parse.ts`). `test/tmux-control-parse.test.ts`
reads every file here.

Path: `<tmux version>/<what>.txt`, the version as `tmux -V` says it.

- `basic.txt` (`record-basic.sh`): the attach block, `%output` with its
  escapes (`\033`, `\015`, `\134`) and raw UTF-8, a reply block, a resize
  (`%layout-change`), a second pane (`%window-pane-changed`), kill-session
  (`%exit`).
- `pause-and-blocks.txt` (`record.mjs`): a capture whose screen holds a fake
  `%end`, `%begin` and `%exit`; a refused command (`%error`); a pause and a
  continue asked for; a stall while the pane floods, which tmux answers with
  a `%pause` of its own (pause-after); resize, a second pane, `%exit`. Only
  the first 40 `%output` lines are kept.

Seen in these: tmux 3.4 sends the `%pause`/`%continue` that
`refresh-client -A` causes inside that command's reply block; 3.8 after it.

When the installed tmux changes version (`docs/reference/cli-version-alignment.md`,
tmux), record both files on it into a new folder and run the tests.

User and host names in a prompt are replaced (`me@host`).
