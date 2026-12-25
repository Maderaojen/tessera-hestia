# Interaction prompt captures

Claude Code 2.1.284 prompts that wait on the user — tool permissions and
AskUserQuestion — captured from a real pane (`tmux capture-pane -p`) in an
isolated tmux server under `/tmp/aqt`, 2026-09-29. Panes are 120 columns
wide, except `*-narrow` (56). `test/providers/claude-interaction.test.ts`
reads every file here; see `docs/reference/human-in-the-loop.md` for what each key
does on these screens.

File name: `claude.<screen>.<version>.txt`

| Screen | Shows |
|---|---|
| `perm-write` | Write permission, cursor on 1. Yes, "Tab to amend" |
| `perm-write-tab` | after Tab: row 1 open for a note |
| `perm-write-amend` | a note typed on row 1 |
| `perm-bash` / `perm-bash-narrow` | Bash permission with a tip, four options (long rows wrap when narrow) |
| `perm-bash-cursor-no` | cursor moved to 4. No |
| `perm-bash-no-amend` | a note typed on 4. No |
| `q-single` / `q-single-narrow` | a single question (long descriptions wrap when narrow) |
| `q-multi-q1` / `q-multi-q1-typed` | first of three questions; text typed on its free-text row |
| `q-multi-q2` | a multi-select question |
| `q-ms-toggled` / `q-ms-typed` / `q-ms-next` | a box ticked; text typed (ticks it); cursor on Next |
| `q-multi-q3` | the last question |
| `q-review` | the review of all answers before submitting |
| `q-narrow-wrapped-footer` / `q-narrow-wrapped-typed` | 56 columns, cursor on the free-text row: the key hints wrap onto a second line; long typed text wraps |
| `idle-after` / `idle-after-question` | back at the input box once answered: no prompt |

Claude Code 2.1.312 (`*.2.1.312.txt`), macOS, isolated tmux `-L hcapw` in a
temp folder, `--model haiku --permission-mode default`, 2026-10-28: the
screens above again (its single question only narrow), plus:

| Screen | Shows |
|---|---|
| `perm-edit` | Edit permission ("⏺ Update(a.txt)", a diff in the box) |
| `perm-read` | Read of a file outside the folder ("Read(/etc/hosts)" in the box) |
| `perm-fetch` / `perm-fetch-cursor-no` | WebFetch permission, no key hints under it; row 3 ends "(esc)" |
| `plan-approve` / `plan-approve-narrow` | plan-mode approval (ExitPlanMode): the plan between dashed lines, three rows; narrow: title and key hints wrap |
| `plan-approve-feedback-row` / `plan-approve-feedback-typed` | cursor on "Tell Claude what to change"; feedback typed on it |
| `busy-running` | a Bash command running: "esc to interrupt" under the input box |

Codex CLI 0.164.0 (`codex.*.0.164.0.txt`), isolated tmux `-L hcapx`, read-only
sandbox, `-a on-request`: `perm-exec`, `perm-exec-cursor-no`,
`perm-exec-narrow` (56 columns), `idle-after` (declined).

`agy.*.1.5.3.txt` — Agy 1.5.3, isolated tmux and HOME (2026-11-13; e-mail
and paths replaced), no permission flag: `perm-command` (`touch`),
`perm-curl`, `perm-command-accept-edits` (`--mode accept-edits` still asks
for commands), `perm-file-write` (a diff and "Allow creation of this
file?"), `idle-after-approved`, `idle-after-denied` ("No, cancel"),
`busy-after-approved` (the command running after "1").

`agy.perm-curl-long.1.5.20.txt` — Agy 1.5.20, a live session (2026-11-29; its path replaced): a long `curl … | node -e` command whose rows wrap to the left edge, unindented.

When a Claude Code version changes these screens, add its captures here and
update `docs/reference/cli-version-alignment.md`.
