# Product terminology

- Status: Accepted
- Updated: 2026-12-17 (Lineage, Decision item); 2026-12-03 (Project mark); 2026-12-02 (the session list by project only, Pinned in place of Groups, recent only in ⌘K); 2026-12-02 (the sidebar's Files tab: Changes, Full file, Outside the project; All Files dropped); 2026-11-22 (settings copy: workspace, ways to connect, needs you, update, this device); 2026-11-16 (not spoken Chinese: 關著／開著); 2026-11-16 (pairing and connecting words); 2026-11-08
- 中文：[產品名詞](terminology.md)

## Definitions

| Traditional Chinese | English | Definition |
|---|---|---|
| 專案 | Project | Groups working paths and sessions. |
| 根目錄 | Root folder | The one folder a project has; a new session starts there by default (2026-12-19). Replaces the old term 「主要資料夾」 (primary folder); the banned-words check stops both. |
| 關聯資料夾 | Related folder | Other folders the project's work also changes, none or several. Replaces 「其他資料夾」 (a project's other folders) and 「加入資料夾到專案」 (now 「新增關聯資料夾」, add related folder). |
| 工作位置 | Work location | The folder this session starts in: the root, a related folder, or a folder outside the project (which isn't added to it). |
| 專案資訊 | Project info | The page that shows and changes a project's root and related folders. |
| 工作階段 | Session | One tmux session managed by Hestia, containing multiple conversations. Its name and history can remain after it ends. |
| 對話 | Conversation | One independent AI CLI conversation within a session, with its own messages, history, and recap. |
| 收件匣 | Inbox | Where sessions in no project go. Always there; can't be renamed or deleted. The app names it in the interface language; the name isn't stored. |
| 側邊欄 | Sidebar | The area on the left listing hosts, projects and sessions. Collapsed to a narrow strip it is the collapsed sidebar (收合的側邊欄). |
| 主機 | Host | One Hestia on the machine running its backend; what the sidebar's hosts section lists. The interface, the `hestia` command's output and the docs call it a host, not a computer or machine (2026-10-24); the device in hand is "this computer" (see Pairing and connecting). |
| SSH 伺服器 | SSH server | The connection details of a machine reached over SSH (address, user, key, host key), under Settings › Security › SSH servers. One SSH server can run more than one Hestia. |
| 工單 | Ticket | One thing the user asked for, done and reviewed on its own. The LLM marks it handled when it has dealt with it; it passes only when the user reviews it. It can be sent back, always with a reason, and that starts a new round. One of them is a ticket; all of a project's tickets (the tickets page, this session's tickets) are also called Tickets as a whole; the progress timeline is a tab of the tickets page. The actions stay plain: pass, send back, answer, drop (2026-11-06, ADR 0064). |
| 脈絡 | Lineage | How one goal (or something still growing) came to be: a chain of decision items from the earliest to now. It belongs to the project, not to one conversation; a conversation shows its own part of it. Drawn, it is the lineage map (脈絡圖); the interface never says tree or main line, and avoids words with line in them in Chinese (支線, the branch line, already has one) (2026-12-17). |
| 決議事項 | Decision item | One node of a lineage, like a resolution in meeting minutes: product direction and decisions only, of four kinds: decision, need, dropped, and not decided yet (written as a question). Only the user's decision counts as a decision; what the AI suggests is not decided yet. How it was done technically goes in its log, not on the lineage (2026-12-17). |
| 個人輪廓 | Profile | The set of preferences that describes the user as a person. It follows the person, not a project or host; only preferences the user has confirmed reach an LLM (ADR 0065). Not the same as 啟動方式, which the English interface also calls a profile; write personal profile where the two could be confused. |
| 偏好 | Preference | One sentence in a profile: what the user likes, or what they don't want (what to avoid and what to do instead). It has a scope, such as only apps for children. |

Hierarchy: **Project → Session → Conversation**. A session can retain multiple conversations but runs only one CLI at a time. A CLI's native session ID identifies a conversation, not a Hestia session. What a CLI itself calls a session (Claude Code's or Codex's, such as those `/resume` lists) is a **conversation** in Hestia; what Claude Code calls a fork corresponds to Hestia's **branch line** (支線). When Hestia launches Claude Code it tells the LLM this mapping; finding a session by its name is `hestia session find` (2026-11-08).

The session list (工作階段清單) lists sessions (the sidebar and the phone's list); Tickets (工單) list what the user asked for. Don't mix the two. The session list has one form: by project, in a fixed order (2026-12-02, spec `docs/specs/session-list.md`); there are no Recent, By project or Groups views to speak of any more.

## Interface labels

| Traditional Chinese | English | Scope and result |
|---|---|---|
| 新增工作階段 | New session | Creates another tmux session; choose a CLI and account to start a conversation. |
| 在此專案新增工作階段 | New session in this project | Creates a session at a selected working path in an existing project. |
| 在這裡新增工作階段 | New session here | Creates a session in that folder (every folder in the Files tab has it). |
| 檔案（側邊欄分頁） | Files (sidebar tab) | The desktop sidebar's tab beside Sessions, with a Changes / Files switch on top, following the conversation in view (2026-12-02). Replaces the Projects and All Files tabs; "All Files" stays only on the phone's folder pages, to change later. |
| 變更 | Changes | The files changed in a scope: Turn N, This conversation, Not committed, This branch. "Seen n/N" counts those opened in the viewer from that scope and not changed since. |
| 全文 | Full file | A file's whole text in the viewer, switched with Changes (replaces "Content"). |
| 專案外 | Outside the project | Shown when the Files tree climbs above the project, beside "Back to project". |
| 加成專案 | Add as project | Makes a folder outside the project a new project. |
| 專案標記 | Project mark | The mark before each project's name in the session list, one for the whole list, changed from a project heading's ⋯: Initial tile (字首方塊, the default), Folder icon (資料夾圖示), Diamond (菱形色塊), Side bar (色條貫穿), Name chip (名稱色塊) (2026-12-03). |
| 釘選 | Pin / Pinned | Puts a session in Pinned at the top of the session list, in the order pinned; undone by Unpin (取消釘選). Replaces Groups (2026-12-02). A folder's pin is the same action and word. |
| 等你（收合的專案） | need you | On a folded project's head, "2 need you": how many of its sessions wait on you. Each row keeps its own words (Needs your OK, Needs your answer, and so on). |
| 新增專案與工作階段 | New project and session | Creates a project and its first session. |
| 建立新對話 | New conversation | Ends the current CLI and starts a fresh conversation in the current session, keeping older conversations. |
| 切換對話 | Switch conversation | Selects a conversation to view; use Continue conversation to run it again. |
| 繼續對話 | Continue conversation | Resumes a saved conversation, restarting the CLI and rebuilding tmux when supported and needed. |
| 結束工作階段 | End session | Stops the CLI and tmux while keeping the session in the list for viewing. |
| 重新命名工作階段 | Rename session | Changes the session's display name, not a CLI conversation's name. |
| 刪除工作階段 | Delete session | Ends tmux and removes the list item, including all its conversations. It can be restored when trash is supported. |
| 還原工作階段 | Restore session | Returns a session from trash to the list without starting the CLI. |
| 永久刪除工作階段 | Permanently delete session | Removes a session from trash without restoration; conversation archive files on the host are unaffected. |
| 查看摘要 | View recap | Shows recaps of the session's conversations. |
| 壓縮摘要 | Compaction summary | The summary a CLI writes when it compacts a conversation; afterwards the AI knows what came before only from it. Not the conversation recap of "View recap". The line in the chat reads "Conversation compacted". |
| 分工 | Division of work | Handoff, delegation, and branch lines together: who works on this. Started from the composer's "Who works on it", taking the composer's text as the task. |
| 交接 | Handoff | Another LLM takes over the same work: the current CLI stops, and another account or CLI carries on in the same session. |
| 指派 | Delegate | Hands out a piece of work: done in a new session and workspace (工作區), delivered back, and accepted by you. |
| 支線 | Branch line | Opens a separate line with the current memory: runs at the same time in a new session and workspace (工作區), without reporting back. |
| 封存 | Archive | Ends a branch line's or delegate's session and removes its workspace (its branch only if merged), keeping only its record; hidden in the list unless shown, and never run again. Replaces the old 收掉 and the delegation's 清理. |
| 相關工作 | Related work | The delegations, branch lines, and handoffs of this session; what is going on is summed up in one line above the composer, and all of it opens in a tabbed panel from the title menu's "Related work…". |
| 額度不夠時 | When usage runs low or out | What this session does when its usage runs low or out (nothing, carry on after the reset, or hand over to another account). |
| 段 | Part | One conversation within a session (part N). The parts run on as one timeline in the chat, with a divider between them saying whether memory carried over: a part a handoff started only read the brief; any other new part carries nothing over. |

## Session states (2026-10-24)

The session list, the status lights' legend, the terminal button and the desktop rail use one set of words (`common.state.session.*`):

| Chinese | English | When |
|---|---|---|
| 可輸入 | Ready | The CLI is ready for your input. With background work still going, it's "Ready · …". |
| 回覆中 | Replying | The message was sent and the CLI is replying. |
| 等你確認 | Needs you | The CLI is waiting for your confirmation (a tool permission, say). |
| 可能卡住 | May be stuck | Replying, with no sign of progress for a while. |
| 已結束 | Ended | The session has ended; its conversation history is still there. |

Outside the set: 啟動中 (Starting) and 尚未啟動 (Not started); the desktop rail folds a project's sessions into one dot, so its 執行中 (Running) covers replying, starting and background work, and 有問題 (Has a problem) covers a stuck session and one with an error to show.

## Pairing and connecting (2026-11-16)

One noun and one verb: **host** and **pair**. `npm run i18n:check` (one rule list for web and api) checks the words below; each exception is listed in `ALLOWED_WORDING`.

| Chinese | English | Meaning | Not |
|---|---|---|---|
| 主機 | Host | The computer running Hestia, one entry in the list | server, SSH host, backend |
| 裝置 | Device | A phone, computer or browser that controls a host | client |
| 配對 | Pair | Let a device control a host | sign in, authorize, approve, invite, share a connection, let a new device sign in |
| 加一台裝置 | Add a device | The button that makes a pairing QR code | show QR code, let a new device sign in |
| 已配對的裝置 | Paired devices | The devices that can control this host | signed-in devices |
| 移除 | Remove | Stop a device from controlling the host | revoke, revoke sign-in |
| 需要重新配對 | Needs pairing again | The device's pairing no longer works (host list, connection state) | signed out, sign-in expired, token expired |
| 本機／內網／Tailscale／外網 | This device／Local network／Tailscale／Internet | The four ways to a host (`host.connection.way.*`) | localhost, 127.0.0.1, LAN, tailnet |
| 連線方式 | Ways to connect | Each way to one host | routes |
| QR code、配對連結 | QR code, pairing link | What carries the one-time pairing | pairing code, invite code, connection link |
| 這支手機／這台電腦／這個瀏覽器 | this phone／this computer／this browser | The device in hand, by its kind, not its system | this Mac, this Windows PC, this app |

- "Computer" is only "this computer" and telling someone to do something on that machine; otherwise it is the host.
- A system's name appears only where the step is that system's alone, such as macOS's System Settings › General › Sharing › Remote Login, each platform's download link, or that only the phone and Mac apps can confirm it's you.
- Never in the interface: tailnet, token, tunnel, approve, authorize, revoke, pairing code, localhost (except an address the person types).
- Connection states are only: Connected, Switching, Connecting, Can't connect, Not connected.
- An LLM account's sign-in is not this: Claude and Codex accounts still sign in and out; a delegation is still approved.

## Wording (2026-10-13)

Taiwan usage, written but plain; one wording per meaning. In Chinese: 封存 (not 收掉, or 清理 for delegations; the git panel's 清理 of a workspace stays), 恢復 (not 接回), 收合／展開 (not 收起、收折、縮起), 側邊欄 (not 側欄、側邊選單), 開啟 (not 打開), 無法 (not 沒辦法), 已達額度上限 (not 撞到額度上限), 自行繼續 for the CLI carrying on by itself vs 自動繼續 scheduled by the app, 停止等待 (not 不等了), 查看… (not 看…), 讀取／修改／執行 in a turn's tool summary with 個檔案, 產生 (not 生成), 繪製 for charts (not 渲染), 連接埠 (not 埠、連線埠), 模型 (not model) and 啟動方式 (not profile) for settings, subagent kept as is (not 子代理), a spaced · as the inline separator and • followed by a space for a bulleted line (not ・), and since 2026-10-19 主機設定／沿用主機設定 for settings kept on the host and shared by every device connected to it (not 全域／跟隨全域), 便箋 (not 便簽), and 自動整理 for automatic note sorting (not 自動模式). Since 2026-10-23: 請到終端機確認 (not 請檢查 tmux; the `hestia` command's output and technical diagnostics keep tmux), 無法載入… when data doesn't load (not 讀取失敗、載入失敗、讀不到、無法取得; 無法讀取 only for actually reading a file or key; since 2026-11-13 a part of a screen that didn't load says 「X沒有載入：原因」 where that part would be, with 重試, never also a toast — `notLoadedText` in `web/src/lib/util/loadRetry.ts` — and a short label such as an account row says 沒讀到額度, with the reason under it (`quota.problem.*`)), 載入中… (not 讀取中…), 重新整理 for the action a person takes (not 重新載入、重新讀取; 重試 for trying again after a failure), and accessible labels that say what a control does instead of 點擊. Since 2026-10-24: 主機 for the machine Hestia runs on (not 電腦、機器, the first-connection screens included); 工作階段 for a session (not 工作 on its own, which is kept for a piece of work: 相關工作, 分出的工作, 指派工作, 進行中的工作); and `{command} connect` as the only command a person is taught (not `hestia pair` or `hestia ssh-authorize`): `hestia connect`, `hestia-dev connect` on dev, with `--no-ssh` for the address alone, `--no-url` for SSH alone and `--public-key` for a pasted key. pair and ssh-authorize still run (the installer uses pair; old habits) but don't appear in `--help`, the interface, the command's output or the guides. 主機上的 Hestia or 主機 (not 後端, nor 伺服器 for the host's own errors); 後端 only in the hint of the setting that is the backend's address.

Since 2026-11-22 (the settings' copy review): 工作區 / workspace for a git worktree (not worktree or 工作目錄 in the interface; a command or flag in backticks keeps its name); 連線方式 / ways to connect (not 能從哪裡連, 這條路, 連到主機的方式); 未開啟 / Off as a switch's state (not 已關閉; 關閉 is only the action); 等你確認 / needs you for notifications and states (not 需要你時, 需要我時, 等待確認); 更新 / update for Hestia's and the app's versions (not 升級, 降版, upgrade); 這台裝置的暫存資料 and 只能在這台電腦使用的帳號 (not 本機快取, 限本機使用: 本機 is one of the four ways to connect); SSH 伺服器 / SSH server (not SSH 主機; the SSH host key keeps its name); 由 Hestia 整理 / Hestia writes it for a handoff brief (not 由系統整理, the app); 重新上鎖, 睡眠, 無法變更, 套用 (not 再鎖, 睡著, 沒改成, 寫入設定檔). Part of these rules is checked by `WORDING_RULES` in `web/scripts/check-i18n.mjs` and `api/scripts/check-i18n.mjs` (`npm run i18n:check`, and the pull request's checks); a new rule goes into both.

## English wording (2026-10-23)

English is the same product in another language, not a word-for-word translation: sentence case, no Title Case, no "please" (use the imperative), and only `…` as the ellipsis.

| Use | Not | Notes |
|---|---|---|
| usage (what is used) / usage limit (the cap) | quota | 額度剩 N% is "N% of its usage limit left"; 額度已用完 is "has hit its usage limit". |
| Sign in / Sign out | Log in / Log out | The noun is sign-in. macOS's login password and Remote Login are system names, kept as is. |
| Try again | Retry | An automatic retry's status may say Retrying in…. |
| Refresh | Reload | Reload the page only for the browser reloading the page. |
| host | computer, machine | 主機 (2026-10-24, as below). |
| Hestia on the host, the host | backend, on the server | 主機上的 Hestia: "Update Hestia on the host", "Something went wrong on the host". backend stays only where a setting is the backend's address (the SSH form's remote API address hint, `login.sshHost.remoteApiHint`). SSH server (the connection record) and the update server (where the app downloads updates) are real servers and keep the word. |
| session | work session, work (as the session noun) | 工作階段. |
| conversation history | record, conversation record | 對話紀錄. |
| original transcript | conversation record | 原始紀錄: the CLI's own record files; transcript alone where the context makes it clear. The setting 原始紀錄保留 is Original transcript retention (2026-10-24). |

## Tone (2026-10-27)

The interface is the product speaking, not a chat: plain and written, not spoken, and it doesn't show how the product is being built.

- No development status or roadmap: lines like "still a trial; it may go, or become a regular feature" don't appear in the interface. A feature on trial sits in the Experimental category, and its hint says only what it does.
- Not spoken Chinese: 連不上／連不到 → 無法連線到; 讀不到 → 無法載入, 無法得知 (無法讀取 only when actually reading a file or key); 不見了 → 已遺失, 已不存在; 一直發生的話 → 如果持續發生; 撞到 → 達到; 看不懂 → 無法辨識; 不對 → 錯誤, 不正確; 還在試 → 仍在嘗試; 時間到了 → 已逾時; 關著／開著 → 未開啟／已開啟 (a switch), 仍在執行, 開啟中 (a program, a tab).
- States use 尚未 and 已: 還沒合併 → 尚未合併; 交付了 → 已交付; 審過了 → 已審查通過. An empty state's 還沒有… (還沒有工單) stays: it speaks to the person rather than reporting a state.
- Clear subjects, nothing personified: 你停止了它 → 已由你停止; 它讀任務開始做 → 讀取任務並開始處理.
- Buttons and options name the action: 關掉 → 關閉; 先留著 → 保留; 改用一行 → 單行輸入.
- Examples don't use real host or account names: myhost, me@myhost, claude-work.
- A settings row's hint fits one line on a phone (about 24 Chinese characters wide; `settingsRegistry.spec.ts` checks it); check it when rewording.

## Sentences (2026-10-23)

- Don't build sentences from fragments: the word order breaks in the other language. When the text varies, split it into keys that are each a whole sentence (for example `host.switch.incompatibleUpdateApp` / `incompatibleUpdateBackend`).
- Don't point to places that differ by platform ("in the account menu", "top left", "the sidebar's…"); write a path that is the same everywhere (Settings › category › section), or put a button that goes there.
- An error says what happened and what can be done now, and that action is available on that screen.

`web/scripts/check-i18n.mjs` and `api/scripts/check-i18n.mjs` enforce what can be checked mechanically in the Wording, Tone and English wording sections (打開, 沒辦法, 看…, port, model, ・, 檢查 tmux, 點擊, 側欄, 收起, 電腦／機器, 工作 used for a session, 後端 and 伺服器錯誤, 連不上, 關著／開著, 讀不到, 不見了, 不等了, 一直發生的話, 撞到, 還在試用／之後可能拿掉, and in English please, log in, Retry, quota, `...`, computer／machine, work session, backend, and `hestia pair`／`ssh-authorize` in either language); a real exception goes into the file's `ALLOWED_WORDING` with its reason. The `hestia` command's output (`cli.*`) is exempt from the tmux rule; the internal architecture page's 工作清單 (`internal.*`, its work items) is exempt from the session rule; the command rule reads the text as written (`` `hestia pair` `` counts), and the web check also flags code that builds a command like `${…} ssh-authorize`. Of the install scripts' text (`api/scripts/i18n/`) only the command and backend rules are checked so far. The iOS permission text (`InfoPlist.strings`) isn't checked.

Interface text lives in the locale files under `web/src/i18n/locales/`; code names only the key (for example `t('settings.locale.hint')`). To revise existing copy, change that key's value in `zh-TW/` and the English in the file of the same name in `en-US/`, together; the code stays as it is. The backend's text for people (notifications, status, the `hestia` command's output) is in the files of the same name under `api/src/i18n/locales/`, both languages changed together; the briefs, prompts and records written for LLMs are in `api/src/i18n/prompts/`, Chinese only, and these terms don't apply to them (changing them changes what the LLMs are told).

## Language and scope

- Traditional Chinese is the default. Chinese interfaces use 專案／工作階段／對話; Project／Session／Conversation appear when English is selected.
- Entry points, shortcut help, the command palette, forms, accessible labels, notifications, errors, states, trash, and usage analytics follow these definitions.
- Session shortcuts act on the currently open session, regardless of pointer position, list filtering, collapse state, or focus on another row.
- Searching sessions finds sessions; searching conversations finds conversation text. Recaps and CLI conversation counts refer to Conversations.
- General product copy uses Session. Brands, native tmux commands, code/API identifiers, raw errors, CLI output, paths, user names, and user content retain their original text. Technical diagnostics may name tmux when describing tmux itself.
- Existing identifiers such as `ManagedSession`, `Conversation`, `tmuxName`, URLs, fields, and storage keys are unchanged by localization.
- Historical requests, decisions, and observations retain their original wording. Current product documents and new interface copy follow this document.
