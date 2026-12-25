# 帳號狀態（用量 / 5 小時 / 7 天額度）

- 更新：2026-12-24
- 英文版：[account-status.en.md](account-status.en.md)

實作在 `api/src/account-status/`。要實機檢查，可以跑 `cd api && npm run probe-account-status`：它會立刻重查一次、把結果寫進快照檔，並印出結果。

## 快照檔與更新時機
所有查詢結果都寫在同一個檔案 `STATE_DIR/account-status.json`（狀態資料夾見 `docs/guides/install.md`，預設 `~/.config/madera/hestia/account-status.json`）。
**讀取只讀這個檔，永遠不會等 CLI。**

| 觸發 | 時機 | 行為 |
|---|---|---|
| `schedule` | 每小時的 :00 / :15 / :30 / :45（API 程序內的 `setTimeout`，對齊整刻） | 重查全部帳號 |
| `startup` | API 啟動時，快照檔不存在或超過 15 分鐘 | 重查全部帳號 |
| `view` | 前端打開 sidebar（`POST /refresh {force:false}`） | 只有快照超過 5 分鐘才重查 |
| `manual` | 前端按 ↻（`POST /refresh`，預設 force） | 一律重查 |

- 同一時間只會跑一次 sweep，晚到的呼叫會共用正在跑的那次。帳號逐一查詢，不會同時開多個 CLI。
- 寫檔用 tmp + rename，讀的人不會讀到寫一半的內容。
- `POST /refresh` 不等 sweep 跑完：它會立刻回傳目前的快照，加上 `sweeping: true`，HTTP 狀態 202。前端之後照 `sweeping` 輪詢 `GET`：查詢中每 3 秒讀一次，平常每 30 秒讀一次（只在 sidebar 開著時）。所以排程跑完的結果也會自己出現在畫面上。
- **登入成功之後**（貼驗證碼或 Codex 裝置登入）：先只查這一個帳號，合併進快照（其他帳號照舊；快照裡還沒有的新帳號加在最後），再照舊排一次全部的 sweep。查這個帳號的期間，它的 id 在報告的 `checking`（只在記憶體）；登入成功的回應送出前就已經在裡面。前端等到這個帳號不在 `checking`、而且它自己的 `fetchedAt` 變新，才顯示新狀態。寫快照一次一個，任何讀數都不會蓋掉比它新的（進行中的 sweep 在登入前讀到的「需要登入」不會覆蓋登入後的結果）。等著開始的 sweep 也算 `sweeping`，兩個 sweep 之間不會短暫變成 false。
- **單一帳號暫時失敗**（`error`）時，保留上次成功的數字，並設 `stale: true`，同時記下 `error` 和 `lastSuccessAt`。畫面上顯示「N 分鐘前的資料」。
- **明確的結果**（未登入、未安裝、不支援）則直接取代舊資料。
- 成本：每次 sweep，每個 Claude 帳號都會真的啟動一次 CLI（約 2–5 秒，不花額度），不留下對話。

## 帳號來源
帳號由核心的帳號來源提供（`api/src/accounts/`，ADR 0044），每個帳號照它的來源平常的啟動方式查詢（跟開工作階段一樣）：
`source: native` 是每個 CLI 自己的預設帳號（claude/codex/gemini，gemini 的是 Agy 的），位置由各 runtime 決定，直接跑 CLI；
Janus 擴充（`api/src/extensions/janus/`）讀 `janus manage list`（舊版 Janus 退回 `paths --json`＋`list --json`），帳號用 `janus run <name>` 啟動，`janus` 每次都用現在找到的那一個。
沒有 Janus（沒裝，或擴充被拿掉）就只有原生預設帳號，這不算問題；有來源該回答卻沒回答時，報告的 `sourcesComplete` 是 false。
原生帳號會清掉繼承來的 `CLAUDE_CONFIG_DIR`，避免父行程的設定把查詢導到別的帳號。

## 各 provider 方案（原則：官方 API > 官方 CLI；不讀 token、不打非公開端點；唯一例外見「登入到期與重新登入」）

| Provider | 方法 | 取得資料 | 驗證狀態（2026-09-24） |
|---|---|---|---|
| Codex | 官方 `codex app-server` JSON-RPC：`account/read`、`account/rateLimits/read` | 方案、5h/7d used%、重置時間、credits | ✅ codex-cli 0.156.1，3 個帳號（含未登入）實測 |
| Claude | 官方 CLI 的非互動模式：`claude -p /usage --output-format json --safe-mode --no-session-persistence`，在空資料夾執行 | 5h/7d（及分模型週額度）used%、重置時間；方案/Email 讀 `.claude.json` 的 `oauthAccount` | ✅ Claude Code 2.1.353、2.1.358，2026-12-24 原生與 Janus 帳號實測 |
| Claude（工作中） | 官方 CLI 交給狀態列的資料（`rate_limits`）：Hestia 開的 Claude 用 `--settings` 加上自己的狀態列，存下額度後照樣執行使用者自己的狀態列（`api/src/usage-statusline/`） | 5h/7d used%、準確的重置時間（沒有分模型週額度） | ⚠️ Claude Code 2.1.330，2026-11-22 原生帳號實測數字與 `/usage` 相同；2026-12-11 重驗同一個週額度差 12 點（87% 對 99%），以 `/usage` 為準，見下面「每個額度各自的讀取時間」 |
| Gemini（Agy） | 官方 CLI：`agy -p /usage --output-format json --print-timeout 30s` | 各組的 5h／週剩餘比例與重置時間 | ✅ Agy 1.5.3，2026-11-13 原生帳號實測（舊的 Gemini CLI 已於 2026-10-28 移除） |
| Copilot | 未實作 | — | 回報 `unsupported` |

### Claude 細節
- Anthropic 沒有公開的訂閱用量 API。`api.anthropic.com/api/oauth/usage` 是非公開端點（需 OAuth token，且有嚴格 rate limit），**刻意不用**。
- 官方文件的狀態列資料（statusLine 的輸入）有 `rate_limits`：`five_hour`、`seven_day` 各有 `used_percentage` 與 `resets_at`（Unix 秒），是伺服器的真實數字。2.1.330 實測：工作階段第一次回覆之前沒有，之後每次更新都帶著；沒有分模型的週額度。2026-11-22 起採用，見下面「工作中的帳號：狀態列」。
- 在 `STATE_DIR/usage-probe`（空目錄）執行。非互動模式不顯示任何畫面，所以不會問信任資料夾、首次設定或其他選單（2026-12-24 前是在隱藏的 tmux 裡打 `/usage` 讀畫面，CLI 每改一次畫面就可能讀不到；ADR 0136）。
- 用 `--safe-mode` 啟動，帳號設定的 hooks、plugins、MCP、CLAUDE.md 都不載入；否則每次查詢結束都會觸發使用者的 `SessionEnd` hook。
- `/usage` 是本地指令，不會發出模型請求（花費 $0）。沒登入時它不報錯，只回這次執行的花費；所以沒有讀到額度時，再問 `claude auth status --json` 是沒登入、用 API key，還是真的讀不到。
- API 以 systemd user service 執行時，PATH 只有系統預設值。查詢時會自己補上 `~/.local/bin` 和 service 所用 node 的 bin 目錄。
- 重置時間是文字（例如 `resets Dec 26, 6am (Asia/Taipei)`，也有 `Dec 24 at 6:50pm` 的寫法），依照其中的時區換算成 ISO；看不懂的格式則回傳 `resetsAt: null`，原文保留在 `resetsText`。
- 風險：`result` 裡的文字沒有文件，改版時可能變。樣本是真實擷取的輸出（`api/test/account-status/fixtures/claude-usage-print*`）；CLI 換版本時，`api/test/compat/claude-usage.test.ts` 會用裝好的那一版實際讀一次。讀不懂時帳號標成 `unreadable` 並記下 CLI 版本，不會默默少一個數字。

### 讀不到的原因

讀失敗的帳號帶 `problem: { code, cliVersion }`（`api/src/contract/accountStatus.ts`、`account-status/problem.ts`；三個 provider 都走同一處）。沿用舊數字時（`stale`）也帶著。舊版主機沒有這個欄位，前端改由 `state` 推。

| `code` | 意思 | `state` |
|---|---|---|
| `signed_out` | CLI 沒有登入 | `unauthenticated` |
| `not_installed` | 主機上找不到 CLI | `not_installed` |
| `no_quota` | 這個帳號沒有額度可查（例如 API key） | `unsupported` |
| `timed_out` | 時間內沒有答完 | `error` |
| `no_answer` | 答了但沒有額度，或自己報錯 | `error` |
| `unreadable` | 有回答，但格式這一版 Hestia 看不懂 | `error` |

`error` 的三種會多問一次 CLI 版本，寫進 `cliVersion` 和紀錄（`quota.read-failed`）。前端把代碼變成文字只有一處（`web/src/lib/quota/accountProblem.ts`），側邊欄、手機額度卡、桌機狀態列都用 `QuotaProblemLine.vue` 顯示原因和「重試」；能從 App 登入的帳號由登入那一行處理。

### 工作中的帳號：狀態列

- Hestia 開的每個 Claude Code 都經 `--settings` 加上 Hestia 的狀態列（`api/src/usage-statusline/claude-statusline.ts`），不改任何設定檔。它把 `rate_limits` 存成 `STATE_DIR/usage-statusline/<設定資料夾的雜湊>.json`，再用同一份輸入執行使用者自己的狀態列（專案的 `settings.local.json`、專案的 `settings.json`、帳號的 `settings.json`，照 Claude Code 的順序），畫面和原本一樣。帳號以設定資料夾分（`CLAUDE_CONFIG_DIR`，沒有就是 `~/.claude`）。
- 數字是那個對話**最後一次回覆時**看到的，不是現在的：閒置的對話被重新整理狀態列時（接回、切權限模式、某個額度到重置時間…）還是交出上次的週額度（2026-12-11 quasar：閒置的 2.1.337 對話寫 45%、87%，`/usage` 是 99%）。所以紀錄的時間是對話紀錄檔裡最後一次回覆的時間（只讀那個時間），看不出來就不存；同一個帳號，較舊的紀錄不蓋掉較新的。
- 讀的時候（側邊欄、交接判斷）：比那個額度上次讀到的還新的 5 小時與每週數字就用它，其他的照舊；不寫回快照。
- 定時查詢：帳號在 15 分鐘內有狀態列資料，而且 `/usage` 一小時內答過一次，就不另外問 CLI，分模型的週額度沿用上次 `/usage` 的（還沒重置的）；否則照舊用 `/usage`。`method` 是 `claude-statusline`。手動更新（↻、重新登入之後）一律用 `/usage`。
- 只有 Hestia 開的 Claude 有：使用者自己在外面開的、或從別的 tmux 帶進來的，照舊用 `/usage`。使用者在啟動方式的參數裡自己帶了 `--settings` 的，也不加（不蓋掉他的）。
- 拿掉：移掉 `main.ts` 的 `registerUsageStatusline()`，一切回到只用 `/usage`。

### 每個額度各自的讀取時間（2026-12-11）

使用者：「現在顯示的使用量好像數據很常會出錯，我不確定主機資訊是否正確。幫我檢查是不是延遲更新反而出先 bug，還是主機太忙導致的？」。查到的原因不是主機忙：同一個帳號、同一個週額度（重置時間相同），狀態列的 `rate_limits` 寫 87%，一分鐘後 `/usage` 是 99%，兩個來源輪流蓋過對方；狀態列沒給 5 小時時，舊的 5 小時被標上狀態列的新時間；過了重置時間的額度還顯示舊的百分比（`docs/reference/cli-version-alignment.md`）。決定（`api/src/account-status/windows.ts`）：

- 每個額度（`UsageWindow`）各自帶 `observedAt`（什麼時候讀到）和 `source`（哪一種讀法：`claude-cli-usage`、`claude-statusline`…），合併時一個一個比新舊。從舊讀數帶過來的額度保留自己的時間，不會變成新的。舊的快照沒有這兩個欄位，用帳號的 `lastSuccessAt` 補。
- 兩個來源還沒確認是同一個數字之前：同一個額度、同一期（重置時間相差一小時以內），狀態列和 `/usage` 差超過 `QUOTA_WINDOW_TUNING.sourceMismatchPoints`（5 點）時，留 `/usage` 的；定時查詢這時改開 `/usage` 重讀，並記 `quota.source-mismatch`（provider、哪個額度、兩邊的值與時間，不記帳號）。同一組值只記一次。
- 過了重置時間的額度：回應裡標 `resetPassed`、`usedPercent` 0，畫面寫「已重置」、不顯示舊的百分比。沒有重置時間的（`resetsAt` 是 null）當成不知道：讀到之後過了一整個額度長度（5 小時、7 天）就當成已重置，不當成永遠有效。
- 讀取失敗：照舊留著上次的數字，但每個額度保留自己讀到的時間（帳號的 `fetchedAt` 是這次嘗試的時間）。失敗記 `quota.read-failed`（provider、方法、花多久、主機的 load），`/usage` 逾時另記 `quota.read-timeout`（卡在 CLI 沒起來，還是 `/usage` 沒回應），之後可以分出是不是主機太忙。

### Gemini（Agy）細節
- Agy 的 `/usage`（別名 `/quota`）在 print 模式加 `--output-format json` 會印一個 JSON：`command.data.groups[]` 每一組（Gemini Models、Claude and GPT models、Gemini 4 Argon…）有幾個 bucket，各自有 `window`（`5h`／`weekly`）、`remaining_fraction`（0～1）、`reset_time`（ISO）。同一組的模型共用額度，週額度用完時 5 小時的不會再恢復。
- 「Gemini Models」組當作帳號的 `five_hour`／`seven_day`（交接挑帳號時看的就是這兩個）；其他組是 `five_hour_<組>`／`seven_day_<組>`，不認得的 window 是 `agy_<bucket id>`。限制：預設模型若是有獨立額度的（例如 Pro 方案的 Gemini 4 Argon），交接時看的仍是 Gemini 組。
- 不會開新的對話（`conversations/` 不會多一個資料庫），在不信任的資料夾也能跑；probe 在系統暫存目錄執行。不需要模型請求，每次約 2 秒。
- 沒登入時 Agy 會印「Authentication required」和登入網址，然後等 60 秒；probe 一看到就停止，回報 `unauthenticated`。登入要使用者自己在終端機跑 `agy`。
- 樣本：`api/test/account-status/fixtures/agy-usage*`。

## 登入到期與重新登入（Claude，capability `account_login`）

### 讀登入到期時間：「不碰 token」唯一的例外
Claude CLI 只在剩不到 3 天時才在對話畫面提醒「Your login expires in N day(s) · run /login to renew」，沒有官方方式提早查詢。所以 Hestia 讀每個 Claude 帳號設定目錄下 `.credentials.json` 裡**唯一一個欄位** `claudeAiOauth.refreshTokenExpiresAt`（毫秒時間戳），決策見 ADR 0028。

- 設定目錄就是帳號的 `home`（帳號來源給的；原生預設是 `~/.claude`，Janus 帳號是 Janus 給的 home，例如 `~/.config/madera/janus/profiles/<name>`），不另外寫死路徑。
- 規則（`account-status/login-expiry.ts`）：讀檔、解析 JSON、只取出這個數字；其他欄位（token、權限範圍、方案）不保留、不記錄、不回傳、不寫進快照。讀不到檔案或欄位（例如 macOS 存在 Keychain）、內容壞掉，一律回「未知」，不記錯誤訊息（JSON 解析錯誤的訊息會引用檔案內容）。
- 換發 access token 不會延長它，只有重新登入會（Claude Code 2.1.296）。過期後，CLI 會在下一次 access token（約 8 小時）用完時要求登入；Hestia 不讀 access token 的到期時間，過了就直接報「已過期」。
- 每次 sweep 都會讀（就算 CLI 沒裝或查詢失敗），快照存 `login: { expiresAt, state }`。`state` 在每次讀取時依現在時間重算：`ok`、`expiring`（3 天內，和 CLI 一樣）、`expired`、`unknown`。不支援的 provider 是 `login: null`。查詢暫時失敗而沿用舊數字時，`login` 仍用這次讀到的。

### 前端
- 側邊欄「額度」：帳號名稱下面一行「登入 N 天後到期」（不到一天時寫小時）或「登入已過期」，旁邊有「重新登入」；CLI 要求登入（未登入）的帳號也有這個按鈕。
- 對話頁的工作階段額度：桌機摘要的標題前有提示點（將到期黃、已過期或未登入紅），展開後多一行說明，卡片旁有「重新登入」。
- 原生預設帳號和某個 Janus 帳號是同一個人時原本會隱藏；但兩者的登入各自到期，所以這個預設帳號的登入需要處理時仍然顯示。

### 從 App 重新登入
後端用帳號平常的啟動方式執行 CLI 自己的登入指令：Janus 是 `janus run <name> auth login --claudeai [--email <已知 email>]`，原生是 `claude auth login --claudeai [--email …]` 並清掉 `CLAUDE_CONFIG_DIR`。用 pipe（自己的 process group、`BROWSER=true` 不開瀏覽器），讀出 CLI 印的登入網址給 App，使用者在任何裝置打開、登入後把頁面上的驗證碼貼回 App，後端寫進 CLI 的 stdin。交換與儲存憑證都是 CLI 自己做的，Hestia 看不到 token。網址是官方的手動驗證碼頁（`redirect_uri` 為 `platform.claude.com/oauth/code/callback`，不是 localhost），所以可以在手機上完成。

| 方法 | 路徑 | 回應 |
|---|---|---|
| POST | `/account-status/:accountId/login` | 201 `{ loginId, url, state: 'awaiting_code', expectedEmail }`；同一帳號已在登入中 409 `login_in_progress`；provider 不支援 400 `login_unsupported`；CLI 30 秒內沒給網址 502 `login_start_failed` |
| POST | `/account-status/logins/:loginId/code` `{ code }` | `{ state: 'succeeded' \| 'invalid_code' \| 'failed', email, emailMatches }`；`invalid_code` 時可以再送；正在確認上一個時 409 |
| DELETE | `/account-status/logins/:loginId` | 204；取消並結束 CLI |

- 只收使用者自己的登入（`requireLogin`）：本機工具 token（任何 tmux 裡的 LLM 都拿得到）一律 403 `login_required`，LLM 不能換掉帳號的憑證。
- 每個帳號同時只有一個；10 分鐘沒完成、取消、失敗或成功都會結束整個 process group。登入流程只在記憶體裡。
- 驗證碼先檢查形狀（`code#state`），不對就直接回 `invalid_code`，不送給 CLI。
- 成功後用同樣的啟動方式跑 `auth status --json` 只取 `email`，和登入前已知的 email 比對（`emailMatches`；不一致時 App 提醒），然後在背景重查額度（等正在跑的 sweep 結束後再開一次）。
- 安全規則：CLI 的輸出只拿來比對關鍵字、取網址；驗證碼寫進 stdin 就丟掉。記錄只寫帳號 id 與結果（started、succeeded、failed、cancelled、timed out），錯誤訊息是固定文字，不帶 CLI 的輸出或使用者輸入。
- 還沒驗證：完整登入沒有對真實帳號跑過（會換掉憑證，只用假 CLI 測過協定）；手機上完成登入頁的流程；已經在執行的 CLI 會不會自己讀到新的憑證（App 目前只提示「如果還是要求登入，請重新啟動它的 CLI」）。

## 前端顯示

- **側邊欄「額度」區**：列出所有可讀取額度的帳號。
- **一律顯示剩餘百分比**：所有額度數字（側邊欄每個帳號的 5h／7d 排「5h 剩 82%」、桌機 v2 的摘要與側欄圓環、手機標題列下緣的額度線與卡片、開始對話面板）都是剩下多少（`100 − used%`，`quotaRows` 的 `percent`），長條與圓圈也畫剩下的部分：剛重置時是滿的，用掉多少就少多少。警示顏色仍照用量算（`usageTone`）：用掉 80%（剩 20%）以下變黃、用掉 95%（剩 5%）以下變紅。CLI 回報的是 used%，換算只在前端做。
- **讀得太久的數字**（2026-12-11）：每個額度看自己的 `observedAt`，超過 `QUOTA_TUNING.staleAfterMs`（30 分鐘，兩次定時查詢）就在數字後面寫「舊」（「7d 37% 舊」、卡片重置時間前的「舊 ·」），卡片的「幾分鐘前更新」看這個帳號 5h／7d 裡最舊的讀取時間，不是整批查詢的時間。一個額度的寫法只有一個（`quotaWindowText`：「5h 58%」「7d 37% 舊」「5h 已重置」），狀態列、其他帳號的那一行都用它。
- **沒有開著的對話時顯示哪個帳號**（2026-12-11）：只有一條規則 `primaryQuota`：側邊欄列出、讀得到的帳號裡剩最少的那個。桌機狀態列在首頁寫出帳號名稱（「claude-mad 5h 58% · 7d 37%」，空間不夠時只留剩最少的那一格）。
- **對話頁的工作階段額度**：只在 CLI 執行中顯示，內容是這個工作階段用的帳號與 provider、5h／7d 剩餘額度與重置時間。設定裡可關閉（「設定 › 一般 › 額度顯示 › 在標題列顯示額度線」，預設開啟；只影響這台裝置）。
  - **手機版**（2026-11-07 起，取代浮動的額度圓球）：對話頁標題區最下緣的分隔線就是額度線（`shell/quotaLine/`；2026-12-14 起在標題下資料夾那一列的下面，不在兩列中間；首頁不再有額度線）：綠色那段是 5 小時還剩的部分、灰色是用掉的，滿的時候整條綠；剩 20% 以下變黃、5% 以下變紅，並從 1px 變 2px（長度本身就看得出多少，不只靠顏色）。跟的是這個工作階段的帳號。重新讀取時線上跑一道亮光，讀完綠色從左邊長回去；標題列自己的同步線出現時，額度線先讓開。點線的上下約 16px（不蓋標題列的按鈕，資料夾那一列底部那一小段歸額度線；底下有面板展開時只剩上半）會從線往下展開卡片：帳號、5h 與 7d 各一條同樣綠灰的長條、百分比與重置時間、登入快到期的提示與「重新登入」、摺起來的其他帳號。點別處（那一下不會點到底下的東西）、往上滑、Esc 或再點線收起；終端機或 Git 面板打開時卡片收起。
  - **桌機版**：header 終端機按鈕左邊三排淡色小字，點一下疊出清楚的卡片，不推動版面。
  - 帳號、標題、5h／7d 各排與說明的算法兩邊共用 `useSessionQuota.ts`；桌機用 `SessionQuotaContent.vue` 畫。
- **帳號對應**：後端公開欄位 `quotaAccountId` 由工作階段的啟動設定推出，只給 id、不含路徑：其他來源的帳號是 `<來源>:<provider>:<名稱>`（Janus：`janus:<provider>:<profileName>`），原生啟動是 `native:<provider>:default`；客戶端不拆這個 id，要顯示的名稱讀 `accountName`。Agy 的工作階段對到它的原生帳號 `native:gemini:default`（2026-11-13 起；之前沒有額度來源，卡片顯示「暫不支援額度查詢」）。
- **更新**：側邊欄或任何一張工作階段卡片在畫面上時，前端每 30 秒讀一次快照（`quotaState.ts` 的多觀看者輪詢）；每個新出現的觀看者只會要求一次 `refresh {force:false}`，真正去查 CLI 仍受 5 分鐘下限約束，不會因為這個顯示多耗額度。
- **額度條的「port」**：`QuotaMeterProps = { percent: number | null; tone }` 是所有樣式都要實作的介面，`percent` 是剩下的比例；`QUOTA_METERS` 把設定裡的樣式對應到元件和它要保留的寬度。目前有 `bar`（長條，預設）與 `ring`（圓圈）。新增樣式只要寫一個符合這組 props 的元件並登記，`quotaMeter.spec.ts` 會自動用同一份合約檢查它。側邊欄與工作階段卡片都只透過 `QuotaMeter` 使用，切換設定兩處一起換。
