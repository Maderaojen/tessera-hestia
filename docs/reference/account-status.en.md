# Account status (usage / 5-hour / 7-day quota)

- Updated: 2026-12-24
- 中文: [account-status.md](account-status.md)

Implemented in `api/src/account-status/`. To check it on a real machine, run `cd api && npm run probe-account-status`: it queries again right away, writes the result to the snapshot file, and prints it.

## The snapshot file and when it updates
Every query result is written to one file, `STATE_DIR/account-status.json` (for the state folder see `docs/guides/install.en.md`; default `~/.config/madera/hestia/account-status.json`).
**Reads only ever read this file; they never wait for a CLI.**

| Trigger | When | What happens |
|---|---|---|
| `schedule` | At :00 / :15 / :30 / :45 every hour (a `setTimeout` inside the API process, aligned to the quarter hour) | All accounts are queried again |
| `startup` | When the API starts and the snapshot file is missing or older than 15 minutes | All accounts are queried again |
| `view` | The frontend opens the sidebar (`POST /refresh {force:false}`) | Queried again only if the snapshot is older than 5 minutes |
| `manual` | The frontend's ↻ button (`POST /refresh`, force by default) | Always queried again |

- Only one sweep runs at a time; calls arriving later share the one in progress. Accounts are queried one after another, never several CLIs at once.
- The file is written to a temp file and renamed, so a reader never sees half-written content.
- `POST /refresh` doesn't wait for the sweep: it returns the current snapshot at once, with `sweeping: true` and HTTP status 202. The frontend then polls `GET` according to `sweeping`: every 3 seconds while a sweep runs, otherwise every 30 seconds (only while the sidebar is open). So results from a scheduled sweep show up on screen by themselves too.
- **After a login succeeds** (a pasted code or a Codex device login): that one account is checked first and merged into the snapshot (the other accounts as they were; a new account not in the snapshot yet is added at the end), then a whole sweep is queued as before. While that account is checked, its id is in the report's `checking` (in memory only); it is there before the successful login's response goes out. The frontend shows the new state once the account has left `checking` and its own `fetchedAt` is newer. Snapshot writes happen one at a time, and no reading replaces a newer one (a "needs login" a running sweep read before the login doesn't overwrite the result after it). A sweep waiting to start counts as `sweeping` too, so it doesn't flicker to false between two sweeps.
- **When one account fails temporarily** (`error`), its last successful numbers are kept and marked `stale: true`, with `error` and `lastSuccessAt` recorded. The screen shows "data from N minutes ago".
- **A definite result** (not signed in, not installed, unsupported) replaces the old data outright.
- Cost: each sweep really starts the CLI once for every Claude account (about 2–5 seconds, using no quota) and leaves no conversation behind.

## Where accounts come from
Accounts come from the core's account sources (`api/src/accounts/`, ADR 0044), and each is queried the way its source normally starts it (the same as opening a session):
`source: native` is each CLI's own default account (claude/codex/gemini, gemini's being Agy's), located by its runtime, run as the bare CLI;
the Janus extension (`api/src/extensions/janus/`) reads `janus manage list` (falling back to `paths --json` + `list --json` for an older Janus), and its accounts start with `janus run <name>`, always with the `janus` found now.
Without Janus (not installed, or the extension removed) there are only the native defaults, which is not a problem; when a source should have answered and didn't, the report's `sourcesComplete` is false.
Native accounts clear any inherited `CLAUDE_CONFIG_DIR`, so the parent process's settings can't steer a query to a different account.

## Per provider (principle: official API > official CLI; never read tokens, never call non-public endpoints; the one exception is under "Login expiry and logging in again")

| Provider | Method | Data | Verified (2026-09-24) |
|---|---|---|---|
| Codex | The official `codex app-server` JSON-RPC: `account/read`, `account/rateLimits/read` | Plan, 5h/7d used %, reset times, credits | ✅ codex-cli 0.156.1, tested with 3 accounts (one not signed in) |
| Claude | The official CLI's print mode: `claude -p /usage --output-format json --safe-mode --no-session-persistence`, run in an empty folder | 5h/7d (and per-model weekly) used %, reset times; plan and email from `oauthAccount` in `.claude.json` | ✅ Claude Code 2.1.353 and 2.1.358, tested on a native and a Janus account 2026-12-24 |
| Claude (while working) | What the official CLI hands its status line (`rate_limits`): every Claude Hestia starts gets Hestia's status line through `--settings`, which keeps the numbers and then runs the user's own status line (`api/src/usage-statusline/`) | 5h/7d used %, exact reset times (no per-model weekly window) | ⚠️ Claude Code 2.1.330, tested on the native account 2026-11-22, same numbers as `/usage`; rechecked 2026-12-11, the same weekly window 12 points apart (87% vs 99%), `/usage` wins: see "Each window's own read time" below |
| Gemini (Agy) | Official CLI: `agy -p /usage --output-format json --print-timeout 30s` | Each group's 5h / weekly remaining fraction and reset time | ✅ Agy 1.5.3, tested on the native account 2026-11-13 (the old Gemini CLI was removed on 2026-10-28) |
| Copilot | Not implemented | — | Reports `unsupported` |

### Claude details
- Anthropic has no public API for subscription usage. `api.anthropic.com/api/oauth/usage` is a non-public endpoint (it needs an OAuth token and has a strict rate limit), and is **deliberately not used**.
- The status line input in the official docs has `rate_limits`: `five_hour` and `seven_day`, each with `used_percentage` and `resets_at` (Unix seconds), the server's real numbers. Checked with 2.1.330: absent before the session's first reply, there on every update after it; no per-model weekly window. Used since 2026-11-22, see "Accounts at work: the status line" below.
- It runs in `STATE_DIR/usage-probe` (an empty folder). Print mode shows no screens, so nothing asks to trust the folder, for first-run setup or any other menu (until 2026-12-24 `/usage` was typed into a hidden tmux and the screen read, which any changed screen could break; ADR 0136).
- It starts with `--safe-mode`, so the account's hooks, plugins, MCP servers and CLAUDE.md are not loaded; otherwise every query would run the user's `SessionEnd` hooks when it ends.
- `/usage` is a local command and sends no model request (cost $0). Signed out, it reports no error, only that run's cost; so when no quota was read, `claude auth status --json` is asked whether the account is signed out, uses an API key, or really couldn't be read.
- When the API runs as a systemd user service, PATH only has the system defaults. The query adds `~/.local/bin` and the bin folder of the service's node itself.
- Reset times are text (for example `resets Dec 26, 6am (Asia/Taipei)`, also written `Dec 24 at 6:50pm`), converted to ISO using the time zone in it; a format it can't read gives `resetsAt: null`, with the original text kept in `resetsText`.
- Risk: the text in `result` is undocumented and may change. The fixtures are real captured output (`api/test/account-status/fixtures/claude-usage-print*`); when the CLI's version changes, `api/test/compat/claude-usage.test.ts` reads once with the installed one. An answer Hestia can't read marks the account `unreadable` with the CLI's version; no number goes missing silently.

### Why a reading failed

An account whose reading failed carries `problem: { code, cliVersion }` (`api/src/contract/accountStatus.ts`, `account-status/problem.ts`; all three providers go through it), also while older numbers are kept (`stale`). An older host has no such field; the frontend then goes by `state`.

| `code` | Meaning | `state` |
|---|---|---|
| `signed_out` | The CLI isn't signed in | `unauthenticated` |
| `not_installed` | The CLI isn't on the host | `not_installed` |
| `no_quota` | The account has no quota to read (an API key, say) | `unsupported` |
| `timed_out` | It didn't finish in time | `error` |
| `no_answer` | It answered without a quota, or failed with an error of its own | `error` |
| `unreadable` | It answered in a form this Hestia can't read | `error` |

For the three `error` ones the CLI is also asked its version, kept in `cliVersion` and the log (`quota.read-failed`). The codes become words in one place in the frontend (`web/src/lib/quota/accountProblem.ts`); the sidebar, the phone's quota card and the desktop status bar show the reason with Retry through `QuotaProblemLine.vue`. An account that can sign in from the app is left to its login line.

### Accounts at work: the status line

- Every Claude Code Hestia starts gets Hestia's status line through `--settings` (`api/src/usage-statusline/claude-statusline.ts`); no settings file is changed. It keeps `rate_limits` in `STATE_DIR/usage-statusline/<hash of the config folder>.json`, then runs the user's own status line with the same input (the project's `settings.local.json`, the project's `settings.json`, the account's `settings.json`, in Claude Code's order), so the screen looks as before. Accounts are told apart by config folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`).
- The numbers are what that conversation saw at its **last reply**, not current ones: an idle conversation whose status line runs again (a resume, a permission mode change, a window reaching its reset…) still hands over the week it last saw (quasar 2026-12-11: idle 2.1.337 conversations wrote 45% and 87%, `/usage` said 99%). So a record is dated by the last reply in the conversation's transcript (only that time is read), and isn't kept when that can't be told; for one account an older record never replaces a newer one.
- When read (the sidebar, a handoff's check): five-hour and weekly numbers newer than that window's last reading stand in for it, the rest as they were; nothing is written back to the snapshot.
- Scheduled queries: an account with status line numbers from the last 15 minutes, whose `/usage` answered within the hour, isn't asked again; its per-model weekly windows are the last `/usage` ones (while not yet reset). Otherwise `/usage` as before. `method` is `claude-statusline`. A refresh the user asks for (↻, after a login) always uses `/usage`.
- Only Claude that Hestia starts has it: one the user started outside, or brought in from another tmux, is queried with `/usage` as before. A launch whose own arguments already pass `--settings` doesn't get it either (theirs isn't replaced).
- Removing it: take `registerUsageStatusline()` out of `main.ts`; everything goes back to `/usage` alone.

### Each window's own read time (2026-12-11)

The user: 「現在顯示的使用量好像數據很常會出錯，我不確定主機資訊是否正確。幫我檢查是不是延遲更新反而出先 bug，還是主機太忙導致的？」 (the usage shown often seems wrong; is it the delayed updates or a busy host?). The cause found wasn't a busy host: for one account and the same weekly window (same reset), the status line's `rate_limits` said 87% and `/usage` a minute later 99%, and the two took turns replacing each other; with no five-hour window from the status line, the old five-hour number got the status line's new time; a window past its reset still showed its old share (`docs/reference/cli-version-alignment.md`). Decided (`api/src/account-status/windows.ts`):

- Each window (`UsageWindow`) carries `observedAt` (when it was read) and `source` (which reading: `claude-cli-usage`, `claude-statusline`, …), and readings merge window by window by that time. A window carried over from an older reading keeps its own time and never passes for new. A snapshot from before has neither field; the account's `lastSuccessAt` stands in.
- Until the two sources are known to give the same number: for the same window and period (resets within an hour of each other), when the status line differs from `/usage` by more than `QUOTA_WINDOW_TUNING.sourceMismatchPoints` (5 points), `/usage` stays; a scheduled query then asks `/usage` again, and `quota.source-mismatch` is logged (provider, window, both values and times; no account). The same pair of values is logged once.
- A window past its reset: the report marks it `resetPassed` with `usedPercent` 0, and the app says it reset instead of showing the old share. One with no reset time (`resetsAt` null) counts as unknown: a whole window's length (5 hours, 7 days) after it was read, it counts as reset, never as valid for good.
- A failed read: the last numbers stay, each window keeping when it was itself read (the account's `fetchedAt` is the attempt's time). A failure logs `quota.read-failed` (provider, method, how long, the host's load); a `/usage` timeout also logs `quota.read-timeout` (stuck before the CLI was up, or `/usage` never answered), so a busy host can be told apart later.

### Gemini (Agy) details
- Agy's `/usage` (alias `/quota`) in print mode with `--output-format json` prints one JSON object: each group in `command.data.groups[]` (Gemini Models, Claude and GPT models, Gemini 4 Argon…) has buckets, each with `window` (`5h` / `weekly`), `remaining_fraction` (0–1) and `reset_time` (ISO). Models in a group share its quota; once the weekly one runs out, the 5-hour one doesn't come back.
- The "Gemini Models" group is the account's `five_hour` / `seven_day` (what a handoff weighs when picking an account); other groups are `five_hour_<group>` / `seven_day_<group>`, and an unknown window is `agy_<bucket id>`. Limitation: when the default model has a quota of its own (e.g. Gemini 4 Argon on the Pro plan), a handoff still weighs the Gemini group.
- It starts no conversation (no new database under `conversations/`) and runs in an untrusted folder; the probe runs in the system temp folder. No model request; about 2 s each.
- Signed out, Agy prints "Authentication required" with a sign-in URL and waits 60 s; the probe stops it as soon as it sees that and reports `unauthenticated`. Signing in is the user's, by running `agy` in a terminal.
- Captures: `api/test/account-status/fixtures/agy-usage*`.

## Login expiry and logging in again (Claude, capability `account_login`)

### Reading when a login expires: the one exception to "never read tokens"
The Claude CLI only warns "Your login expires in N day(s) · run /login to renew" in a conversation once fewer than 3 days are left, and there is no official way to ask earlier. So Hestia reads **exactly one field** from `.credentials.json` in each Claude account's config dir: `claudeAiOauth.refreshTokenExpiresAt` (ms timestamp). The decision is ADR 0028.

- The config dir is the account's `home` (from its account source; `~/.claude` for the native default, the home Janus gives for a Janus account, e.g. `~/.config/madera/janus/profiles/<name>`), not a hardcoded path.
- Rules (`account-status/login-expiry.ts`): read the file, parse the JSON, take out only this number; every other field (tokens, scopes, plan) is never kept, logged, returned or written to the snapshot. A missing file or field (e.g. macOS keeps it in the Keychain) or broken content is "unknown", with no error message logged (a JSON parse error's message quotes the file).
- Refreshing the access token does not extend it; only a new login does (Claude Code 2.1.296). Once it has passed, the CLI asks for a login when the access token (about 8 hours) runs out; Hestia doesn't read the access token's expiry and simply reports "expired".
- Every sweep reads it (even when the CLI isn't installed or the query fails); the snapshot keeps `login: { expiresAt, state }`. `state` is worked out again from the current time on every read: `ok`, `expiring` (within 3 days, as the CLI), `expired`, `unknown`. Unsupported providers have `login: null`. When a temporary failure keeps old numbers, `login` is still this sweep's reading.

### Frontend
- Sidebar quota: under the account's name, "Login expires in N d" (hours when less than a day) or "Login expired", with "Sign in again" beside it; an account the CLI asks to sign in (not signed in) gets the button too.
- A session's quota on the chat page: a dot before the desktop summary's heading (yellow when expiring, red when expired or signed out); the open card has a line about it and "Sign in again" beside it.
- A native default account that is the same person as a Janus account is normally hidden; but their logins expire separately, so it stays visible while its own login needs attention.

### Logging in again from the app
The backend runs the CLI's own login the way the account is normally started: Janus `janus run <name> auth login --claudeai [--email <known email>]`, native `claude auth login --claudeai [--email …]` with `CLAUDE_CONFIG_DIR` cleared. Over pipes (its own process group, `BROWSER=true` so no browser opens), it reads the sign-in URL the CLI prints and hands it to the app; the user opens it on any device, signs in, and pastes the code the page shows back into the app, which the backend writes to the CLI's stdin. Exchanging and storing the credentials is done by the CLI itself; Hestia never sees a token. The URL is the official manual-code page (`redirect_uri` `platform.claude.com/oauth/code/callback`, not localhost), so it can be finished on a phone.

| Method | Path | Response |
|---|---|---|
| POST | `/account-status/:accountId/login` | 201 `{ loginId, url, state: 'awaiting_code', expectedEmail }`; 409 `login_in_progress` when the account is already signing in; 400 `login_unsupported` for a provider that can't; 502 `login_start_failed` when the CLI gives no URL within 30 seconds |
| POST | `/account-status/logins/:loginId/code` `{ code }` | `{ state: 'succeeded' \| 'invalid_code' \| 'failed', email, emailMatches }`; after `invalid_code` another code can be sent; 409 while the previous one is being checked |
| DELETE | `/account-status/logins/:loginId` | 204; cancels and ends the CLI |

- Only the user's own login (`requireLogin`): the local tool token (which any LLM in a tmux has) always gets 403 `login_required`, so an LLM can't replace an account's credentials.
- One per account at a time; 10 minutes without finishing, cancelling, failure or success ends the whole process group. Logins live in memory only.
- The code's shape (`code#state`) is checked first; one that doesn't fit is answered `invalid_code` without reaching the CLI.
- After success it runs `auth status --json` the same way, takes only `email`, and compares it with the email known before (`emailMatches`; the app warns on a mismatch), then re-reads quota in the background (a new sweep after any one already running).
- Security rules: the CLI's output is only matched against keywords and for the URL; the code is written to stdin and forgotten. Logs carry the account id and an outcome (started, succeeded, failed, cancelled, timed out) only; error messages are fixed texts, never the CLI's output or what the user typed.
- Not yet verified: a full login has not been run against a real account (it would replace its credentials; the protocol is tested with a fake CLI); finishing the sign-in page on a phone; whether a running CLI picks up the new credentials by itself (for now the app only suggests restarting that CLI if it still asks to sign in).

## How the frontend shows it

- **The sidebar's "Quota" section**: every account whose quota can be read.
- **Always the percent left**: every quota number (each account's 5h/7d rows in the sidebar, "5h Left 82%"; desktop v2's summary and its rail ring; the phone header's quota line and card; the new-conversation panel) is what is left (`100 − used%`, `percent` in `quotaRows`), and bars and rings draw what is left too: full right after a reset, shrinking as it is used. The warning colours still go by usage (`usageTone`): amber once 80% is used (20% left), red once 95% is used (5% left). CLIs report used %; only the frontend turns it around.
- **Numbers read too long ago** (2026-12-11): each window goes by its own `observedAt`; past `QUOTA_TUNING.staleAfterMs` (30 minutes, two scheduled queries) the number says "old" ("7d 37% old", "old ·" before the reset time on a card), and a card's "updated … ago" goes by the oldest of the account's 5h/7d readings, not by when the whole query ran. A window is written one way only (`quotaWindowText`: "5h 58%", "7d 37% old", "5h reset"), on the status bar and the other accounts' lines alike.
- **Which account shows with no conversation open** (2026-12-11): one rule, `primaryQuota`: of the accounts the sidebar lists that were read, the one with the least left. On Home the desktop status bar names it ("claude-mad 5h 58% · 7d 37%"; short of room, only the window with the least left).
- **The session quota on the chat page**: shown only while the CLI is running: the account and provider this session uses, 5h/7d quota left and reset times. It can be turned off in settings (Settings › General › Usage display › Show the usage line in the header, on by default; this device only).
  - **Phone** (since 2026-11-07, in place of the floating quota orb): in a chat, the bottom border of the whole header is the quota line (`shell/quotaLine/`; since 2026-12-14 under the folder row below the title, not between the two rows; Home no longer has one): the green part is what is left of the 5 hours, grey what was used; full, the whole line is green. Yellow from 20% left and red from 5%, and 2px instead of 1px (its length says how much either way, not the colour alone). It follows the session's account. While the numbers are read again a highlight runs along it, then the green grows back from the left; while the header's own sync line shows, the quota line steps aside. A tap within about 16px of the line (never on the header's buttons; the folder row's bottom few pixels belong to the line; only the upper half while a panel hangs below) drops a card down from it: the account, 5h and 7d on the same green and grey bars, percent and reset time, a login running out and "Sign in again", the other accounts folded. A tap elsewhere (which does nothing else), a swipe up, Esc or the line again folds it; the terminal or git panel opening folds it too.
  - **Desktop**: three lines of faint small text left of the header's terminal button; a click lays a clear card over them without shifting the layout.
  - Both share how the account, title, 5h/7d rows and notes are worked out (`useSessionQuota.ts`); the desktop draws them with `SessionQuotaContent.vue`.
- **Account mapping**: the backend's public field `quotaAccountId` is derived from the session's launch settings and holds only an id, never a path: `<source>:<provider>:<name>` for another source's account (Janus: `janus:<provider>:<profileName>`), `native:<provider>:default` for a native launch; clients don't split this id and read `accountName` for the name to show. An Agy session maps to its native account `native:gemini:default` (since 2026-11-13; before, it had no quota source and the card said quota lookup isn't supported yet).
- **Updates**: while the sidebar or any session card is on screen, the frontend reads the snapshot every 30 seconds (the multi-viewer polling in `quotaState.ts`); each new viewer asks for `refresh {force:false}` only once, and actually querying the CLI is still bounded by the 5-minute minimum, so showing it costs no extra quota.
- **The quota meter's "port"**: `QuotaMeterProps = { percent: number | null; tone }` is the interface every style implements, `percent` being the share left; `QUOTA_METERS` maps the style chosen in settings to its component and the width it reserves. There are `bar` (a bar, the default) and `ring` (a circle). A new style is one component taking these props, registered there, and `quotaMeter.spec.ts` checks it against the same contract automatically. The sidebar and the session card only use it through `QuotaMeter`, so changing the setting switches both.

Product terms follow [Product terminology](terminology.en.md).
