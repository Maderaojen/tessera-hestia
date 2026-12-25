# API 契約 v1

- 更新：2026-12-15
- 英文版：[api-contract-v1.en.md](api-contract-v1.en.md)

## 目標

前後端對「API 長什麼樣子」只有一份定義，公開前端面對不同版本的後端時可以協商，錯誤與狀態不再用 zh-TW 字串表示。

## 契約放在哪裡

`api/src/contract/`，純 TypeScript，沒有任何執行期依賴，也不 import 這個目錄以外的東西（`api/test/contract.test.ts` 會檢查）。

可選模組（`api/modules/*`，見[架構](architecture.md)）有自己的契約，放在模組自己的資料夾裡，不在這份文件，也不在公開版。

| 檔案 | 內容 |
|---|---|
| `runtimes.ts` | `Provider`、`RuntimeId`、各 runtime 的顯示名稱表、runtime 能力名稱 |
| `sessions.ts` | 工作階段／對話／turn 的 DTO、`SessionListEvent`、舊版欄位（`LegacySessionDto`） |
| `projects.ts` | 收件匣的 id（名稱由 App 依 id 用自己的語言顯示）、project DTO |
| `attachments.ts` | 附件、上傳回應、訊息裡的附件範圍 |
| `errors.ts` | 錯誤碼與錯誤回應的形狀 |
| `meta.ts` | 契約版本、API 功能名稱、`GET /api/health` 與 `GET /api/meta` 的形狀、啟動選項 |
| `pairing.ts` | `hestia connect` 的配對連結格式（網頁連結與 App 深層連結）與解析 |
| `repo.ts` | 專案的檔案與 git（唯讀）：專案路徑的 git 狀態、未 commit 的檔案、未 push 的 commit、diff、commit 詳情、檔案樹與檔案內容、本機分支的歷史 |
| `endpoints.ts` | 端點表：每個端點的方法與 `/api` 底下的路徑，API 依它註冊路由、App 依它組網址（`endpointPath`）。逐區收進來，目前是 `/sessions` 的工作階段本身那一組；其他端點的路徑照舊寫在各自的路由裡 |

**為什麼放在 `api/` 底下，而不是 repo 根目錄的 `contract/` 套件**：API 用 `tsc` 編譯，`rootDir` 是 `api/`，輸出的 `dist/src/main.js` 寫死在 systemd unit、installer 和 `bin/hestia` 裡。放在 `api/` 以外，編譯輸出的目錄結構就會改變；做成獨立套件，則每次部署都要先 build 套件再 `npm install`。放在 `api/src/contract/`，API 的 build 完全不變；前端直接引用同一份原始碼一起打包，不需要額外的建置步驟。

- API 端的 `toSessionDto`、`toPublicManagedSession`、`toPublicConversation` 都以契約的型別為回傳型別，欄位有出入時會直接編譯失敗。
- 前端 `api.ts` 的 `ManagedSession`、`Turn`、`NoteRecord` 等名稱沿用，但型別都來自契約。
- 收進端點表的端點，API 的路由從表註冊（`api/test/endpoints.test.ts` 檢查路由和表一致），App 也不另外寫它的路徑（前端的模組邊界檢查 `api-path-from-contract`）。

## `GET /api/health`

不需要登入。回傳 `{ "ok": true, "name": "hestia" }`：`name` 是這套安裝的指令名稱（`install.sh --command-name`，例如正式版 `hestia`、dev `hestia-dev`），讓 App 在登入任何一套之前，就能列出一台 SSH 伺服器上有哪幾套 Hestia。指令名稱不是機密：打得到這個路徑的人本來就連得到後端。比這個欄位舊的後端只回 `{ "ok": true }`，App 以 port 稱呼它（「Hestia（port 4791）」）。

## `GET /api/meta`

需要登入（和其他 API 一樣）。回傳：

```json
{
  "apiVersion": "0.1.0",
  "contractVersion": 1,
  "capabilities": ["error_codes", "interrupted_flag", "session_list_stream", "attachments", "conversation_clear", "repo_view"],
  "modules": [],
  "runtimes": [{ "id": "claude-code", "provider": "claude", "label": "Claude Code", "capabilities": ["resume", "clear", "interrupt", "startup_prompt", "quota", "account_homes", "janus", "subagents"] }],
  "nativeLaunchOptions": [{ "id": "native:claude", "provider": "claude", "runtimeId": "claude-code", "label": "Claude (原生)", "source": "native" }]
}
```

- `runtimes` 由 runtime driver 產生：顯示名稱是 driver 的 `label`，能力由 driver 宣告的內容推導（`resume` 能力、驗證過的退出方式、中斷鍵、啟動提示辨識、額度、在帳號自己的 home 裡啟動 `account_homes`（舊名 `janus` 照送）、subagent）。
- 2026-10-28 起沒有 `gemini-cli` 這個 runtime（舊的 Gemini CLI 已移除），`GET /external-tmux` 的 `kind` 也沒有 `'gemini'`（跑 `gemini` 的 pane 是 `'other'`）。客戶端遇到不認得的 runtime id 或 pane 種類，照一般的不認得處理。
- `nativeLaunchOptions` 不含執行檔路徑與參數。
- `modules` 是這個後端啟動時載入的可選模組的 id（`api/modules/*`，沒有載入任何模組時是空陣列）。`capabilities` 是 Hestia 本身的功能（`API_CAPABILITIES`），加上已載入的模組各自宣告的 capability；模組的 capability 寫在它自己的契約裡。比 `modules` 舊的後端沒有這個欄位，當成沒有載入任何模組。
- `contractVersion` 只在不相容的改變時才加一；新增欄位、端點、錯誤碼或功能時不變，改由 `capabilities` 宣告。前端遇到不認得的 capability 一律當成沒有。

### 前端怎麼用

網頁前端依主機 id 把 meta 快取在記憶體中，登入確認後（`shell/authState.ts`、`LoginView`）載入一次，畫面渲染時只讀取、不發請求。

| 用途 | 有 meta | 沒有 meta（舊後端回 404，或還沒載入） |
|---|---|---|
| runtime 顯示名稱 | 後端的 `label` | 契約的名稱表，再不行就顯示 provider |
| 啟動面板的備用選項（catalog 載入失敗時） | `nativeLaunchOptions` | 不提供選項，錯誤訊息改成「無法載入啟動選項」 |
| subagent 泡泡 | 只問有 `subagents` 能力的 runtime | 一律詢問（後端對沒有 subagent 的 CLI 回空清單） |
| 首頁列表 | 有 `session_list_stream` 時改用串流 | 維持每 5 秒輪詢 |
| 對話標題選單的「建立新對話」 | 後端有 `conversation_clear`（`POST /sessions/:id/clear`；舊 CLI 逾時未退出時 `clearPending.phase` 為 `awaiting_force`，可 `POST …/clear/force` 或 `…/clear/cancel`）且該 runtime 有 `clear` 時才顯示 | 不顯示（仍可在輸入框送 `/clear`） |
| iOS／Android App 的通知 | 後端有 `native_push` 時可以開啟（見下方「App 的推播訂閱」） | 「設定 › 通知」說明主機版本太舊，開關停用 |
| 「設定 › 通知」的等級與「只在長任務完成時通知」 | 後端有 `push_preferences` 時顯示（見下方「通知等級與正在看的對話」） | 不顯示，這台主機照舊每則都送 |
| 正在看的對話不推播 | 後端有 `push_presence` 時，對話畫面在前景時定期回報 | 不回報，照舊推播 |
| 通知只帶提醒 | 後端有 `push_reminders` 時，App 收到提醒就向主機拿內容（見下方「通知只帶提醒」） | 舊後端照舊送完整內容 |
| 背景先拿內容 | 後端有 `push_notice_keys` 時，App 訂閱時帶 `appFetches`，拿到只能讀通知的金鑰（見下方「背景先拿內容」） | App 改送舊的 `reminders: 2`；沒拿到金鑰時背景顯示一般文字 |
| 從通知直接回覆 | 後端有 `push_notice_actions` 時，App 訂閱時多帶 `appActs`，拿到回覆用的金鑰；通知上有允許／拒絕／回覆（見下方「從通知直接回覆」） | 不要回覆用的金鑰，通知上沒有按鈕 |
| 專案的「變更與 Git」 | 後端有 `repo_view` 時，對話標題列、專案的 ⋯ 選單與桌面版工具窗格才有入口（見下方「專案的檔案與 Git」） | 不顯示入口 |
| 刪除工作階段與「垃圾桶」 | 後端有 `session_trash` 時，刪除的確認文字說明會移到垃圾桶；側邊欄有所有專案的「垃圾桶」，專案的 ⋯ 選單有這個專案的（見下方「工作階段垃圾桶」） | 沿用「刪除後無法找回」的確認文字，不顯示垃圾桶 |
| 對話摘要 | 後端有 `recap` 時，「設定 › 主機與自動化」有「對話摘要」區塊，工作階段列的 ⋯ 選單有「查看摘要」，兩條工作階段串流的網址加 `include=recap`（見下方「對話摘要」） | 不顯示任何摘要入口與設定 |

原本寫死在前端的四筆備用啟動選項已刪除。

## 帳號來源與啟動選項

帳號由「帳號來源」提供（ADR 0044）：`native` 是每個 CLI 自己的預設帳號，其他來源由後端的擴充提供（目前只有 Janus，來源 id 是 `janus`）。客戶端只比對 `native`，其他值都當成不透明的字串；帳號 id（`<來源>:<provider>:<名稱>`，例如 `janus:claude:claude-mad`）由後端產生，客戶端不拆、不組。

- `LaunchOption.source`、對話與工作階段的 `launchProfile.source`、`RetentionAccount.source`、使用分析的 `accounts[].source`、`ProviderProfile.source`：`'native'` 或來源 id。
- `LaunchOption` 與 `launchProfile` 多 `accountId`（這個啟動用的帳號，和帳號狀態的 id 相同）與 `accountName`（帳號在來源裡的名稱，原生是 `default`）。舊後端沒有這兩個欄位：用 `provider`＋`profileName` 對照。
- `GET /launch-profiles` 多 `accountDiscovery: { complete, problems: [{ source, code, message }] }`：哪些來源應該回答卻沒回答（`message` 是 API 自己的文字）。來源在這台主機沒有設定（例如沒裝 Janus）不算問題。舊欄位 `janus` 由它算出：`available` 是有原生以外的來源可用而且沒有問題，`error` 是第一個問題。
- `GET /account-status` 多 `sourcesComplete`（每個來源都回答了；舊快照當成完整）與 `checking`（登入成功後正在單獨重新確認的帳號 id，見[帳號狀態](account-status.md)）；`janusAvailable` 照送。
- `GET /providers`（capability `provider_management`，由帳號管理模組宣告，見 `contract/providers.ts`；`HESTIA_PROVIDER_MANAGEMENT=0` 時沒有這個模組，`/providers` 是 404）多 `multiAccount: { state: 'unavailable' | 'available' | 'ready' | 'needs_update', canEnable }`：能不能新增帳號；舊欄位 `janus` 由它算出（沒有能新增帳號的來源時是 `{ state: 'missing', canInstall: false }`）。失敗原因 `params.reason` 改成和來源無關的 `multi_account_unavailable`、`source_failed`。
- runtime capability `account_homes`：這個 CLI 可以在帳號自己的 home 裡啟動；舊名 `janus` 照送。
- 錯誤碼 `account_source_unavailable`：對話的帳號來自這個後端已經沒有的來源（擴充被拿掉了），換一個帳號啟動；接回、`/clear`、交接也一樣。

## 配對連結

`hestia connect` 印出（並放進 QR code）的連結，格式定義在 `contract/pairing.ts`：

| 種類 | 格式 | 誰打開 |
|---|---|---|
| `web` | `https://<網頁前端>/login?mode=add&url=<後端網址>#pair=<配對碼>` | 網頁前端的 `LoginView` |
| `app` | `hestia://pair?url=<後端網址>#code=<配對碼>` | native app（註冊 `hestia` scheme） |

- 後端網址在 query（`encodeURIComponent`），一次性配對碼在 `#` 後面：瀏覽器不會把 fragment 送給任何伺服器。
- 用配對碼換 token 的端點仍是 `POST /auth/pair`。body 可以多帶選用的 `device`（字串，最多 200 字，後端只留可列印字元的前 80 字），是這台裝置的名稱，讓 `hestia connect` 顯示誰用了配對碼，也記在換到的登入上（登入裝置清單的 `device`）；舊的後端會忽略它。
- 配對碼 3 分鐘內有效（2026-10-03 前是 10 分鐘）、只能用一次。
- `hestia connect` 印出 QR code 後會等配對碼被使用，靠這幾個只給本機 CLI 的端點（和 `POST /auth/pairing-code` 一樣，要 local tool token、而且是本機直接連線）：
  - `POST /auth/pairing-code/status`，body `{ code }` → `{ status: 'pending', expiresInMs }`、`{ status: 'used', usedAt, device }`（`device` 可能是 `null`）或 `{ status: 'expired' }`（不認得的碼也回 `expired`）。
  - `POST /auth/pairing-code/revoke`，body `{ code }` → `{ ok: true, revoked }`：登出這組配對碼換到的那個登入（用過的碼記 1 小時）。
  - `POST /auth/pairing-code/cancel`，body `{ code }` → `{ ok: true, cancelled }`：讓一組還沒用過的配對碼立刻失效（`hestia connect` 在手機改走 SSH 或指令提前結束時用）；用過的碼不受影響。
- **打開連結不能直接配對**：先顯示後端的完整 origin，使用者按確認後才呼叫 `POST /auth/pair`，取消就丟掉配對碼（網頁版已經這樣做；App 必須保留同一個確認步驟）。任何人都能傳這種連結，自動配對等於讓對方把你加到他的後端。
- `parsePairingLink()` 兩種都認得，App 內建的掃描器兩種都接受：`hestia connect` 預設印的是 App 深層連結。App 在「新增主機」掃到的連結一樣先走確認畫面；在 SSH 主機的「登入 Hestia」掃到的只取配對碼、直接經 tunnel 配對（忽略連結裡的網址）。
- **從已登入的裝置分享**（capability `device_invite`，可選的內建功能，預設關閉）：使用者自己的登入（不收本機工具 token；限本機使用的帳號不行）可以在主機上開啟後要一組同樣的配對碼，讓另一支手機掃描。`GET`／`PUT /device-invite`（`{ enabled, backendUrl }`，`backendUrl` 是 `HESTIA_PUBLIC_URL`，沒有時是 `null`）；`POST /device-invite/code`（body 可帶選用的 `device`：這台裝置的名稱，只在它的登入沒有記名稱時使用）→ `{ code, backendUrl, expiresInMs }`，同一時間只有一組（只有能再驗證的 App——手機或 Mac、裝置有密碼——提供開啟與顯示 QR code，是 App 的規則，主機無法確認）；用這組碼換到的登入記下是哪一次登入邀請的（登入裝置清單的 `grantedBy`，`kind: 'invite'`）；`POST /device-invite/code/status`、`/cancel`、`/revoke`，body `{ code }`，只接受這裡發出的碼。`POST /device-invite/code` 的 body 帶 `ssh`（`{ addresses?, sshPort? }`）時，回應多 `ssh`（一次性的 SSH 連線資料，無法提供時是 `null`）；沒有時附上原因 `sshProblemCode`（`DEVICE_INVITE_SSH_PROBLEM_CODES`：`root`、`other_keys_file`、`sshd_unreachable`、`sshd_too_old`、`no_host_keys`、`no_address`、`key_file`、`unexpected` 等，2026-11-12 起，由用戶端自己說明）與同一件事的主機語言文字 `sshProblem`（給還不認得代碼的舊版 App，contract v2 拿掉）；內部錯誤的細節只留在主機的紀錄，不送給用戶端。錯誤碼 `device_invite_off`、`device_invite_local_only`、`device_invite_no_address`、`device_invite_unknown_code` 是這個功能自己的，不在 `ERROR_CODES` 裡。
- **用已登入的裝置核准另一台裝置的登入**（capability `device_approval`，可選的內建功能，預設關閉，開關獨立於分享連線；desktop-connect.md §3）：不用登入的三個端點（開關關著時，回應和不存在的路徑一樣，也就是 `requireAuth` 的 401）：`POST /device-approval/requests`，body `{ device? }` → `{ requestId, secret, expiresInMs, pollMs }`；`POST /device-approval/requests/status`，body `{ requestId, secret }` → `{ status: 'pending', expiresInMs }`、`{ status: 'approved', code, expiresInMs }`（`code` 是一般的配對碼，只給一次，之後是 `done`）、`denied` 或 `expired`（錯的 `secret` 或不認得的請求也回 `expired`，並算一次登入失敗）；`POST /device-approval/requests/cancel`。使用者自己的登入（不收本機工具 token；限本機使用的帳號不能開啟或核准）：`GET`／`PUT /device-approval`（`{ enabled }`）；`POST /device-approval/lookup`（`{ device, platform, createdAt, expiresInMs, source }`）、`/approve`、`/deny`、`/status`（`pending`、`approved`、`used`＋`usedAt`／`device`、`denied`、`expired`）、`/revoke`，body `{ requestId }`；`/approve` 可多帶選用的 `device`（核准的裝置的名稱，只在它的登入沒有記名稱時使用），換到的登入記下是哪一次登入核准的（登入裝置清單的 `grantedBy`，`kind: 'approval'`）。主機不分裝置種類：任何使用者自己的完整登入都能核准；只有能再驗證的 App（手機、Mac）提供「允許」與開啟開關是 App 的規則，主機無法確認（desktop-connect.md §3）。限制：同一個來源同時一個、全部同時 3 個、每 10 分鐘 20 個（超過 429）。錯誤碼 `device_approval_off`、`device_approval_local_only`、`device_approval_unknown`、`device_approval_decided`、`device_approval_busy` 是這個功能自己的。QR code 是 `hestia://approve?url=<backend>&r=<requestId>`（`approvalLink`／`parseApprovalLink`），不含秘密。
- **把主機的連線傳給只顯示 QR code 的裝置**（capability `connect_push`，可選的擴充，預設關閉；connect-push.md）：主機**只發碼、不往外送任何東西**。使用者自己的登入（不收本機工具 token；限本機使用的帳號不行）：`GET`／`PUT /connect-push`（`{ enabled, backendUrl }`，`backendUrl` 是 `HESTIA_PUBLIC_URL`，只有 `https://` 的才算）；`POST /connect-push/code`（body 可帶選用的 `device`）→ `{ code, backendUrl, expiresInMs }`，同一時間只有一組；換到的登入記下是哪一次登入傳送的（`grantedBy`，`kind: 'push'`）；`POST /connect-push/code/status`、`/cancel`、`/revoke`，body `{ code }`，只接受這裡發出的碼。App 只在使用者輸入了被掃裝置畫面上的 6 位比對碼之後才要碼，再自己加密送到那台裝置（App 的規則，主機無法確認）。錯誤碼 `connect_push_off`、`connect_push_local_only`、`connect_push_no_address`、`connect_push_unknown_code` 是這個功能自己的。被掃裝置的 QR code 是 `hestia://receive?v=1&h=<MagicDNS 名稱>&p=<port>&i=<receiveId>&k=<P-256 公鑰>&n=<裝置名稱>`（`receiveLink`／`parseReceiveLink`），不含比對碼或任何秘密；裝置之間的協定見 connect-push.md §6。
- **另一台主機只讀這台的狀態**（capability `host_peers`，可選的擴充）：使用者自己的登入（不收本機工具 token；限本機使用的帳號不行）用 `POST /host-peers` `{ label }` 發一把權杖（201 `{ peer, token }`，權杖只出現這一次）、`GET /host-peers` 列出（不含權杖）、`DELETE /host-peers/:id` 撤銷（204）。另一台主機帶 `Authorization: Bearer <token>` 只能讀 `GET /host-peers/status`（`{ v: 1, name, peer, at }`）；這把權杖不是登入，其他路由一律 401 `not_authenticated`，在 `/status` 用 GET 以外的方法是 405 `host_peer_read_only`；撤銷後下一個請求就是 401 `host_peer_token_invalid`。`host_peer_token_invalid`、`host_peer_read_only`、`host_peer_unknown`、`host_peer_local_only` 是這個功能自己的錯誤碼（host-peers.md）。
- **另一台主機的腳本把回報送進這台的工單**：這台的 `hestia report-token` 指令（`GET`、`POST /report-tokens` `{ name, host, folder, days }`、`DELETE /report-tokens/:id`；只收本機工具 token）發一把綁一個專案、會到期的 token（`POST` 回 201 `{ reportToken, token }`，token 只出現這一次）。帶著它只能 `POST /ledger/cli` 送主機的回報（`nightly`、`deploy`、`taps stuck|nightly|verify`、`browser known`）與問 `taps open`；`cwd` 一律換成 token 的資料夾，也不會當成工作階段。其他路由與指令是 403 `login_required`（登入前就開放的路由照舊，它在那裡不算登入），過期或撤銷是 401 `not_authenticated`。每個回報要有 `Idempotency-Key`（沒有是 400 `invalid_request`）：同一個編號 9 天內只記一次，重送得到第一次的回答，還在收時是 409 `idempotency_key_in_progress`；工單拒收的不記，可以再送。
- **把 Hestia 以外的 tmux 移進來**（capability `external_tmux`，內建功能）：只有使用者自己的登入（不收本機工具 token）。`GET /external-tmux`（`?refresh=1` 不用 3 秒快取）→ `{ panes, socketDir, scannedAt }`，每個 pane 有 `server`、`paneId`、`panePid`、`tmuxSession`、`kind`、`activity`、`conversation`、`account`、`adopt`、`permissionFlags`、`permissionMode`、`projectSuggestion`、`adoptedInto`；`POST /external-tmux/adopt`（`{ server, paneId, panePid, providerSessionId, exit: 'hestia'|'user', stopBackgroundWork?, projectId | projectName }`；pane 的 `backgroundWork` 不是 null 時，`exit: 'hestia'` 要帶 `stopBackgroundWork: true`，否則 `adopt_background_work`）→ 202 移入作業 `{ id, step, sessionId, error }`，`GET /external-tmux/adoptions/:id`、`POST …/:id/cancel`；`POST /external-tmux/open-here`（`{ server, paneId, panePid, projectId | projectName }`）→ 201 `{ sessionId }`；`POST /external-tmux/close`（`{ server, paneId, panePid }`）→ `{ ok: true }`，只限移進來過的 pane（其他回 403 `external_pane_not_adopted`）、前景是 shell 時。每段對話的 `heldElsewhere` 說它是不是被 pane 的 CLI 以外的行程開著。錯誤碼 `adopt_*`、`external_pane_busy`、`external_pane_hestia`、`external_pane_not_adopted`、`adopt_background_work`、`adopt_exit_menu_unknown`、`adopt_pane_not_restored`、`adoption_not_found` 是這個功能自己的（`EXTERNAL_TMUX_ERROR_CODES`），不在 `ERROR_CODES` 裡。移進來的對話 `startReason` 是 `adopted`，工作階段的 `adoptedFrom` 是 `{ server, tmuxSession }`（沒有這個能力的舊後端沒有這個欄位）。
- **回報捲動問題**（capability `scroll_report`，可選的內建功能，`contract/scrollReport.ts`）：只收使用者自己的登入。`POST /scroll-reports`，body `{ id, at, sessionId, trigger, data }`（`id` 是 uuid，`trigger` 是 `detected` 或 `asked`，`data` 帶格式版本 `v`，不含對話文字）→ 201 `{ id }`；同一個 `id` 和 `at` 再送一次只留一份；格式不對回 400 `invalid_request`，沒有這個工作階段回 404 `not_found`。
- **工作階段的顏色**（capability `session_colors`，可選的內建功能，`contract/sessionColors.ts`）：使用者替卡片挑的顏色，只是裝飾。`GET /session-colors` → `{ colors: { [sessionId]: color } }`；`PUT /session-colors/:sessionId`，body `{ color }`（`SESSION_COLORS` 的八個名稱之一，或 `null` 拿掉）→ `{ sessionId, color }`；不是這八個名稱（例如色碼）回 400 `invalid_request`，沒有這個工作階段回 404 `not_found`（垃圾桶裡的還在，永久刪除後顏色跟著清掉）。存在主機的 `session-colors.json`，不在工作階段的紀錄裡；之後新增的顏色名稱，舊的 App 不認得就不顯示。沒有這個 capability 的主機，App 不提供顏色。
- **釘選**（capability `pins`，可選的內建功能，`contract/pins.ts`，ADR 0128）：對話列表與檔案分頁的釘選，同一台主機在每台裝置一致。`GET /pins` → `{ sessions: string[], files: { project, path }[] }`（各自照順序）；`POST /pins/sessions`、`POST /pins/files`，body `{ pin, before? }`（`pin` 是工作階段 id，或檔案 `{ project, path }`：專案裡的用相對路徑、不在專案裡的 `project: null` 用完整路徑；有 `before` 放在那一個前面，否則放最後；已經釘了就移過去）；`DELETE /pins/sessions/:sessionId`、`DELETE /pins/files?path=&project=`（不在專案裡的不帶 `project`）；每個都回整份 `{ sessions, files }`，一次改一筆、主機排隊寫，兩台裝置同時改都留得下。釘選的工作階段主機要有紀錄（否則 404 `not_found`；垃圾桶裡的還在，永久刪除後跟著清掉）；每種最多 `PINS_MAX` 個，再多回 409 `pins_full`（`limit`）；不是釘選回 400 `invalid_request`。存在主機的 `pins.json`；不在專案裡的檔案在搬資料夾時跟著改路徑。沒有這個 capability 的主機，App 把釘選存在各裝置。
- **專案的重要連結**（capability `project_links`，可選的內建功能，`contract/projectLinks.ts`）：每個專案自己的一份連結（收件匣也有），每台主機各存一份（`project-links.json`，`version: 1`）。`GET /project-links/:projectId` → `{ version, projectId, links }`（釘選的在前）；`POST …/links`，body `{ title, url, note?, pinned?, position?, suggestion? }` → 201 `{ link }`；`PATCH …/links/:linkId` → `{ link }`；`DELETE …/links/:linkId` → `{ link, position }`（復原時用 `position` 加回原位）；`PUT …/order`，body `{ ids }`。網址只收 http／https（否則 400 `project_link_invalid_url`），一個專案最多 100 個（409 `project_links_full`），沒有這個連結 404 `project_link_not_found`，沒有這個專案 404 `not_found`。`GET …/suggestions` → `{ version, suggestions, dismissed }`：主機從專案的資料夾找到的建議（git 遠端的網頁、`sideload.json` 的安裝頁〔要設定 `HESTIA_SIDELOAD_SITE`〕、`package.json` 的 `homepage`、`cloudflare.json` 的網站），已經加過（同一個網址）或略過的不列，從不自動存；`POST …/suggestions/dismissed`，body `{ key }` → `{ dismissed }`。沒有這個 capability 的主機，App 不提供重要連結。
- **Hestia 自己的用量**（capability `host_upkeep`，可選的內建功能，`contract/upkeep.ts`）：`GET /upkeep` → `{ budget, samples, over, journal }`：預算、最近 15 分鐘每 10 秒一筆的取樣（由舊到新）、最新一筆超過預算的項目、最近 20 筆自動清理（新的在前）。App 的「主機狀態」頁顯示在「Hestia 自己」一段。
- **主機狀態**（capability `host_status`，可選的內建功能，`contract/hostStatus.ts`）：整台主機的用量。`GET /host-status` → `{ platform, intervalMs, latest, history }`：`platform` 是 `linux`、`darwin` 或 `unsupported`（`latest` 是 `null`）；`latest` 有 CPU（總計與每核，0–1；第一筆之前沒有）、記憶體、置換空間、磁碟（`roles`：`state` 是 Hestia 的資料所在、`home` 是家目錄）、平均負載、開機秒數、溫度（Linux：`{ kind: 'sensors', sensors }`；macOS：`{ kind: 'pressure', level }`，`nominal`／`fair`／`serious`／`critical`；或 `{ kind: 'unavailable' }`）、用量最多的程式各 10 個（`topByCpu`、`topByMemory`：`pid`、`name`、`group`（`hestia`／`ai`／`mine`／`system`）、`cpuPercent`、`memoryBytes`；舊主機是 8 個）；讀不到的部分是 `null`。能力 `host_status_io` 的主機另有 `network`（`receivedBytesPerSecond`、`sentBytesPerSecond` 與每個實體介面的 `interfaces`）與 `diskIo`（`readBytesPerSecond`、`writtenBytesPerSecond` 與每顆實體磁碟的 `disks`），第一筆或讀不到時是 `null`，舊主機沒有這兩個欄位；`history` 的每一點另有 `temperature`、`network`、`diskIo`（合計）。能力 `host_status_sessions` 的主機在每個程式另帶 `session`：它在某個工作階段的終端機裡執行時是 `{ id, title }`（App 顯示的標題），否則 `null`。能力 `host_status_alerts` 的主機有 `GET /host-status/alerts` 與 `PUT /host-status/alerts`（`{ enabled }`，預設 `false`）：開啟時主機每 60 秒檢查一次，某一項持續 5 分鐘達到「過高」就推播（同一項 3 小時內不重複），回到正常時再推一次；門檻是 `contract/hostStatus.ts` 的 `HOST_STATUS_THRESHOLDS`，和 App 的判斷同一組。程式只有名稱，沒有參數。主機只在有人問時量：第一個請求開始每 `intervalMs`（2 秒）取樣一次，最後一個請求後 10 秒停止，所以 App 開著頁面時每 2 秒問一次。回應帶 `Cache-Control: no-store`。
- **開發伺服器**（capability `dev_servers`，可選的內建功能，`contract/devServers.ts`，規格 `docs/specs/dev-servers.md`）：主機上正在聽 TCP 連接埠的伺服器。`GET /dev-servers[?session=<id>]` → `{ version: 2, supported, servers, others, hidden: { foreign, known, notHttp }, projects, tailnet, readAt }`：`servers` 是工作階段（或其中的 agent）開的（`tier: 'session'`，程式是那個工作階段 tmux pane 的子孫）與使用者收進來的（`tier: 'adopted'`），每個有 `name`、`running`、`ports`（`port`、`address`、`exposure`：`loopback`／`all`／`address`）、`cwd`、`command`、`startedAt`、`projectId`、`source`（來源工作階段：`sessionId`、`title`、`alive`、`agent`）、`ownSessionId`（之後的開發伺服器工作階段，現在是 `null`）、`urls`（`{ url, reach }`：`host` 在主機上打得開，`tailnet` 是分享到 tailnet 的網址）、`share`（分享到 tailnet：`url`、`port`、`httpsPort`、`createdAt`，沒分享是 `null`）；停掉的紀錄留在主機上（`running: false`）。`others` 是其他像網頁、不是已知服務的連接埠（`key`、`pid`、`program`、`ports`、`cwd`、`suggestedProjectId`）；`hidden` 是沒列出的數目。有 `session` 時只列那個工作階段開的、`others` 是空的。`POST /dev-servers/adopt`（`{ key, name, projectId, sourceSessionId? }`）→ 201 收進來的那一個；`PATCH /dev-servers/:id`（`{ name?, projectId? }`，`name: null` 回到自動的名字）；`DELETE /dev-servers/:id` → `{ id }`。不在「其他」裡、沒有這筆紀錄、專案或工作階段回 404 `not_found`，名字空的或超過 80 字回 400 `invalid_request`，讀不到連接埠回 500 `dev_servers_unreadable`。只在有人問時讀（保留 3 秒），回應帶 `Cache-Control: no-store`；系統讀不到連接埠的主機 `supported: false`。`tailnet` 說這台主機能不能分享到 tailnet：`{ state: 'ready' }`，或 `{ state: 'unavailable', reason }`（`not_installed`、`not_running`、`no_https`）。`POST /dev-servers/:id/share` 讓主機的 Tailscale 以 HTTPS 在 tailnet 上提供這個伺服器（`tailscale serve`）→ 201 帶 `share` 的那一個（已經分享時 200）；只有使用者自己的登入可以（本機工具 token 回 403 `login_required`），沒在跑回 409 `dev_server_not_running`，沒有網頁的連接埠回 409 `dev_server_not_web`，主機不能分享回 409 `tailnet_unavailable`（`params.reason` 同上），Tailscale 拒絕回 502 `tailnet_share_failed`。`DELETE /dev-servers/:id/share` 只移除這次分享自己建的對應（同一個埠已經換成別的就不動）→ 不帶 `share` 的那一個，沒有分享回 404；`DELETE /dev-servers/:id` 會先停止分享。`version` 2（2026-11-11）只有新增：`share`、`tailnet`、`reach: 'tailnet'` 與這兩條路由；第 1 版的 App 把分享的網址當成多一個連結。
- CLI 選哪一種：`hestia connect --link web|app|both`，預設看 `.env` 的 `HESTIA_PAIR_LINK`，再來是 `app`（`docs/guides/install.md`）。
- 這些都是新增的格式、端點與選用欄位，沒有改變既有的端點或欄位，所以 `contractVersion` 維持 1。格式本身之後只新增參數、不改名：舊的連結要一直能被新的前端或 App 讀懂。

## 錯誤碼

所有錯誤回應都經過 `api/src/http/errors.ts` 的 `sendError`：

```json
{ "code": "session_dead", "message": "session is dead", "params": {}, "error": "session is dead" }
```

- `code` 定義在 `contract/errors.ts`，只會新增、不會改變意思。
- `message` 是後端自己的文字，用於紀錄，以及前端不認得這個 code 時的備援。只在 HTTP 回應出現的是英文；後端自己也會拿來當狀態或通知的（啟動、恢復、切換對話的失敗原因等）依請求的語言（見下方「回應的語言」）。
- `params` 帶文案需要的值（例如 `no_running_cli` 的 `status`、`resume_unsupported` 的 `provider`）。
- `error` 和 `message` 內容相同，**只為了快取裡的舊版 PWA**（它們直接顯示這個欄位）。
- 網頁前端以 `Record<ErrorCode, …>` 對應 zh-TW 文案，契約新增 code 卻沒有文案時會編譯失敗。原本已經是中文的訊息逐字保留；原本是英文的（例如 `session is dead`、`incorrect username or password`）改成中文。
- `ApiError` 帶有 `status`、`code`、`params`，呼叫端顯示 `err.message` 就是在地化後的文字。
- 對話不能繼續的原因（`ConversationSummary.resumeBlockedReason`）另外帶 `resumeBlocked: { code, params }`，前端同樣依 code 顯示。

`api/test/contract.test.ts` 會掃描 `api/src`，確保沒有路由再直接回 `{ error }`。

### 回應的語言

- 請求的 `Accept-Language` 決定後端回應裡給人看的文字用哪種語言（`zh*` 為繁體中文、`en*` 為英文，其他或沒有時用主機的語言）。網頁前端每個請求都帶自己的介面語言；這是 CORS 不用另外允許的標頭，舊後端照常接受。
- 主機的語言：帶 `Authorization: Bearer` 的請求（App 自己的 API client）帶的語言，記在狀態目錄的 `interface-locale.json`，預設繁體中文。後端在沒有請求時寫的文字用它：推播、工作階段的 `lastError`、交接與指派的狀態和原因、帳號額度的錯誤。
- 寫給 LLM 或打進 CLI 的文字（交接檔、指派與支線的說明檔、摘要的提示、交接與指派打進 tmux 的那一行、指派的紀錄）不分語言，一律是中文。

## 字串狀態改成欄位

### 卡住提示：`stuckSince`

- 原本是把一段中文句子寫進 `lastError`，`deriveSessionActivity` 再逐字比對。現在是 `ManagedSession.stuckSince`，由 turn machine 的 `set_stuck_hint`／`clear_stuck_hint` 設定與清除；`clear_last_error` 仍然會一起清掉兩者（語意：清除畫面上顯示的所有提示）。
- 任何真正的 lifecycle 轉換都會清掉 `stuckSince`（回滾到同一個 CLI 的情況除外），和原本「寫入 `lastError` 就蓋掉提示」的效果一致。
- `lastError` 只留給真正的錯誤。
- registry schema **v2**：舊紀錄中 `lastError` 等於那段句子的，改成 `stuckSince`。

### 回覆的結束時間：`assistant.endedAt`

- `assistant.at` 是這則回覆第一段文字寫進紀錄的時間，一輪很長時不代表它什麼時候結束。`assistant.endedAt`（選填）是最後一段文字的時間，和 `at` 相同時（只有一段，或加這個欄位之前存的 turn）不帶。
- 回覆變長時（`diffTurns` 的 `grownLast`、`revisedTurns`）一起更新。不認得這個欄位的客戶端照舊顯示 `at`。工作階段的「最後活動」、摘要排程、交接與分工也改看 `endedAt ?? at`。

### 中斷的回覆：`assistant.interrupted`

- 原本 Claude parser 把 `（已中斷）` 寫進回覆文字，停止後的匯入再用 `endsWith` 判斷。現在 turn 帶 `assistant.interrupted: true`，文字只保留已經產生的部分。
- 「只有中斷標記變了、文字沒變」也算是 turn 有更新（`diffTurns`、`turnsFingerprint` 都會反映）。
- registry schema **v3**：已儲存的 turn（對話裡的與工作階段上的鏡像）去掉結尾的標記並加上旗標。
- dialogue archive 之後寫入的是乾淨的文字加旗標；已經寫出的舊紀錄不動。
- 前端 `lib/chat/replyText.ts` 自行決定怎麼顯示（目前和原本完全相同：內容後面接 `（已中斷）`）。

## agent 狀態：`agentState`

工作階段的 `agentState` 是 `{ state, source }`，所有 CLI 用同一組（正本 `api/src/contract/agentState.ts` 的 `AGENT_STATES`）：

- `state`：`working`（做事中）、`waiting_for_you`（等你回覆）、`stuck`（卡住）、`done`（做完）、`idle`（閒著）、`unknown`（不知道：能說明狀態的都讀不到）。
- `source`：從哪裡讀到的。`hook`（CLI 自己的 hook）、`transcript`（CLI 自己的紀錄檔）、`app`（Hestia 自己的動作：送出、停止）、`screen`（畫面，只在沒有前兩者時當退路）、`none`（下面的舊後端）。
- CLI 沒在跑時（已結束、尚未啟動、啟動中、清除中）是 `null`，原因看 `activity`。
- 舊的後端沒有這個欄位。客戶端用契約的 `agentStateOf(session)` 讀：有欄位就用它，沒有就從 `activity` 換成同一組（`busy` → `working`、`awaiting_approval` → `waiting_for_you`、`stalled` → `stuck`、`idle` → `idle`，CLI 的背景工作還在時 `working`；`source` 是 `none`）。`activity` 照舊送，舊的客戶端不受影響。

## CLI 等待中的確認與提問：`PendingInteraction.screen`

- `pendingInteraction` 多了 `kind: 'question'`（AskUserQuestion），以及選填的 `screen: InteractionScreen`：從 CLI 畫面讀到的內容（`kind` 為 `permission`／`question`／`review`、標題、說明、選項、是否複選、題數進度）。目前只有 Claude Code 會帶；沒有 `screen` 時前端維持舊的卡片（方向鍵、看終端機）。
- 只從畫面讀到的提示（Claude Code 2.1.284 等待期間不寫 transcript），`toolUseId` 是 `pane:<雜湊>`、`input` 是 `null`。畫面換到下一題或勾選改變時，`toolUseId` 會跟著變。
- `POST /api/sessions/:id/interaction`，body `{ promptId, option, text? }`：`promptId` 是當時看到的 `toolUseId`，`option` 是選項編號或 `'next'`（複選題的「Next」），`text` 用於自由輸入欄或權限附註。成功回工作階段；錯誤碼 `no_interaction`、`interaction_changed`、`interaction_answer_invalid`、`interaction_unconfirmed`。
- 有提示在等待時，`POST /messages` 與 `/clear` 回 409 `interaction_pending`，不再把文字加 Enter 打進提示裡（權限提示的 Enter 會直接核准）。
- 相容性：舊前端收到 `interaction_pending` 會顯示後端的中文訊息；新前端遇到沒有 `screen` 的舊後端時，送出同樣會被擋下，改用方向鍵或終端機回應。
- 認不出的選單（2026-10-28）：CLI 明顯在等選擇（畫面結尾有游標所在的選項，不是忙碌、也不是輸入框），但沒有任何判讀認得時，`pendingInteraction` 帶 `unrecognized: true`、沒有 `screen`，`kind` 是 `tool_permission`（Enter 可能核准某件事），`toolUseId` 是 `pane-unrecognized:<雜湊>`（只移動游標時不變），`toolName` 是畫面最後一條橫線下的第一行。舊前端照沒有 `screen` 的卡片顯示。目前只有 Claude Code 會帶。
- `POST /api/sessions/:id/respond` 的 `{ text }` 多了選填的 `submit`：`false` 時只把文字（換成一行）打進終端機，不按 Enter，讓使用者看到落在哪裡再自己按 Enter；省略或 `true` 維持原本的「打字＋Enter」。舊後端會忽略這個欄位而送出 Enter，所以前端只在後端宣告 `respond_type_only` 時使用。

## DTO 瘦身與列表串流

- 新增 `SessionDto.lastActivityAt`（active 對話最後一則回覆的結束時間 `assistant.endedAt ?? at`、或訊息的時間，和最後一次送出的時間取較新的；都沒有時是建立時間），列表依它排序：送出訊息後，還沒有回覆就排到前面（2026-11-08）。
- `toSessionDto` 是契約 v1 的工作階段 DTO，不含已棄用的欄位；`toPublicManagedSession` 是它加上舊欄位，舊有端點都繼續送這個版本。
- `GET /api/sessions/events`：連線後先送 `{ type: 'snapshot', sessions }`，之後每次變動送 `update`／`deleted`（有 `session_trash` 的後端還有 `restored`），內容是精簡版 DTO（沒有 turns）。先訂閱再讀清單，讀取期間收到的事件排在 snapshot 之後送出，所以不會漏掉。EventSource 重連時會重新拿到 snapshot。stream ticket 可以開這條串流。
- 前端列表在 meta 宣告 `session_list_stream` 時改用串流，`GET /sessions` 不再每 5 秒輪詢；projects 仍然每 5 秒重新讀取（資料量小），另外遇到未知 project 的工作階段時補讀一次。
- 前端完全不再讀 `status`、`claudeClearPending`、工作階段上的 `turns`，也改呼叫 `/recover`。

## 附件模型

- 上傳回傳 `{ attachment: { id, kind, url, promptText }, path }`。`id` 是 `<資料夾>/<檔名>`，`url` 是相對於 API 根目錄的路徑，`promptText` 是讓 CLI 讀圖的文字，由後端決定。其他檔案與貼上文字見下面「輸入框的附件」。
- `api/src/uploads/attachments.ts` 自己組出檔案路徑，拒絕任何可能跑出 `UPLOADS_DIR` 的 id，並保留唯一一份圖片類型表（原本 `config.ts` 與 `uploads.ts` 各有一份）。
- 送出的 turn，每則訊息都帶 `attachments: [{ id, kind, url, start, end }]`，`start`／`end` 是路徑在文字中的位置。在送出時辨識，不存進資料，所以舊訊息也有。
- （便箋 2026-12-24 拿掉了，見下面「便箋：拿掉了」）便箋改存 `attachmentId`；舊資料的 `imagePath` 在讀取時轉成附件 id（無法對應到上傳檔的路徑原樣保留，不丟棄）。建立便箋接受 `attachmentId`，也接受舊前端送來的 `imagePath`；兩者都必須指向這台後端自己的上傳檔，否則回 400。
- 網頁前端只有處理附件的一處還知道舊文案（`請看這張圖片：`）與舊資料夾結構的地方，只用在：舊後端，以及剛送出、後端還沒描述過的那則訊息。

## App 的推播訂閱：`native_push`

iOS／Android App 的 WebView 沒有 Web Push，改經 App 發布者經營的推播 relay（轉給 FCM，再由 FCM 轉給 Apple）。後端不知道 relay 在哪裡，也不需要任何設定：網址隨訂閱從 App 來。

- `POST /api/push/subscriptions` 多接受 `{ "relay": { "endpoint": "<https URL>", "credential": "<1–2048 字元>" }, "hostId"?: string }`。`endpoint` 必須是 `https:`；以 `credential` 去重。原本的 Web Push body 不變。
- `POST /api/push/subscriptions/remove` 多接受 `{ "credential": "<string>" }`；原本的 `{ "endpoint" }` 不變。
- 送通知時，後端對 `endpoint` 送 `POST { "credential", "message": { "title", "body", "url", "tag" } }`（`url` 和 Web Push 一樣帶 `?host=`），逾時 10 秒。回 `404`／`410` 時刪掉這個訂閱；逾時、`5xx` 或其他失敗只記 log，訂閱保留到下一則。
- `credential` 對後端來說是不透明的字串，不要解析它；它等同「送通知給這支手機」的權限，和 Web Push 的 `endpoint` 一樣，和其他訂閱一起存在只有這個使用者能讀的檔案裡。

## 通知只帶提醒：`push_reminders`

App 的通知經過 relay、Google 與 Apple，這些服務讀得到內容。後端的 `HESTIA_PUSH_CONTENT` 決定送什麼：`reminder`（預設）只送「發生了什麼種類的事」，內容留在主機上給 App 自己拿；`full` 照舊送標題與內文。瀏覽器的 Web Push 是端對端加密的，兩種設定都送完整內容。

- `POST /api/push/subscriptions` 的 relay 訂閱多接受 `"reminders": 1`：App 會顯示第 1 版的提醒。沒有這個欄位的（舊 App）在 `reminder` 時收到一則只說種類的一般文字（例如「有工作在等你確認」），點開是這台主機的首頁。
- 送給 relay 的提醒：`POST { "credential", "reminder": { "v": 1, "id", "kind", "hostId"?, "collapse" } }`。`id` 是這則通知在主機上的代號，`kind` 是 `finished`／`approval`／`stalled`／`limit`／`attention`，`collapse` 是不透明的字串（同一個對話的同一種通知相同，用來取代上一則）。沒有標題、內文、工作階段。relay 回 `400` 時（還不認得提醒的舊 relay），後端改送上面那則一般文字，這個 relay 一小時內都送一般文字。
- `GET /api/push/notices/:id`：回 `{ "notice": { "title", "body", "url", "tag", "kind", "createdAt" } }`，`url` 是這台主機的路徑，不含 `?host=`。主機只在記憶體裡留 24 小時（最多 500 則），過期或重啟後回 404 `push_notice_not_found`。和其他 API 一樣要登入，或用下面的通知金鑰。
- `reminders` 只表示 App 會顯示第幾版的提醒（目前只有 `1`）；App 會不會在背景自己拿內容是另一個欄位 `appFetches`，見下一節。

## 背景先拿內容：`push_notice_keys`

- relay 訂閱帶 `"reminders": 1, "appFetches": true` 時，App 會在手機顯示通知之前自己拿內容。主機回 `200 { "noticeKey": "<base64url>" }`（沒帶 `appFetches` 或是 `false` 仍是 `204`）。
- 這把金鑰只能讀通知：`GET /api/push/notices/:id` 帶 header `x-hestia-notice-key: <noticeKey>` 時不用登入；主機沒有這把金鑰（訂閱已移除，或同一個 credential 再訂閱過換了新的）回 401 `push_notice_key_invalid`。拿它打其他 API 都是 401。
- 金鑰跟著訂閱時用的登入：那個登入被撤銷（從登入清單移除，或在裝置上登出）時，用它訂的訂閱和金鑰一起失效。登入閒置過期不算。
- 金鑰只讀得到那個裝置要收的種類（它的 `push_preferences`）；其他種類回 404 `push_notice_not_found`，和沒送給它一樣。
- 這個路由在登入檢查前面，所以每個來源每分鐘最多 30 次，超過回 429 `rate_limited`（`retryAfter`，並帶 `retry-after` header）。
- 送給這種訂閱的提醒多一個 `"appFetches": true`：relay 對它只給 Android 送 data message，由 App 自己顯示；不認得這個欄位的 relay 照舊送。
- 相容：2026-11-10 的 App 用 `"reminders": 2`（沒有 `appFetches`）表示同一件事，主機照這個意思讀，存成 `reminders: 1, appFetches: true`。App 帶 `reminders` 時一定也帶 `appFetches`（`true` 或 `false`），所以以後真的有第 2 版提醒時不會混淆。對沒有 `push_notice_keys` 的主機，App 改送舊的 `"reminders": 2`：之前的主機照它原本的意思處理，更早的主機當成第 1 版或忽略。

## 從通知直接回覆：`push_notice_actions`

App 不用打開，就在通知上允許、拒絕，或打一行字回覆（`docs/specs/native-push.md` §7）。

- relay 訂閱帶 `"reminders": 1, "appFetches": true, "appActs": true` 時，主機回 `200 { "noticeKey", "actionKey" }`。`actionKey` 只在同時帶 `appFetches` 時才給，跟著同一個訂閱：重新訂閱就換一把，訂閱移除、登入撤銷就失效。主機只存它的 SHA-256。
- 通知內容（`GET /api/push/notices/:id`）多一個 `actions`：這則通知能怎麼回，`allow`、`deny`、`reply` 的子集合；沒有就是不能回。
  - CLI 在等確認、畫面讀得到選項時：`allow`（第一個選項）、`deny`（最後一個，「No, and tell …」），最後一個選項可以附一句話時再加 `reply`（當成拒絕時附的那句話）。
  - CLI 問問題、有自己打字的那一列（單選、單題）時：只有 `reply`，填進那一列。
  - 回覆完成時：只有 `reply`，當成下一則訊息送出。
  - 等你確認的通知內文多一行「確認什麼」（畫面上的標題與指令），只放在主機上這份通知裡，不經過 relay。
- `POST /api/push/notices/:id/actions`，body `{ "action": "allow" | "deny" | "reply", "text"?: string(≤2000), "requestId": string(8–128 個英數、_、-) }`，帶 header `x-hestia-action-key: <actionKey>` 時不用登入（也可以用登入）。回 `200 { "action", "done": true }`。
  - 走和 App 的按鈕、輸入框同一段程式（`POST /sessions/:id/interaction`、`POST /sessions/:id/messages`）。
  - 一則通知只回一次：同一個 `requestId` 再送一次得到第一次的結果，不會再對 CLI 做一次；別的 `requestId` 回 409 `push_notice_answered`。
  - 409 `push_notice_resolved`：CLI 已經不在等這件事（在別處回過了、換成另一個問題，或回覆完成之後又送過訊息）。409 `push_notice_action_unavailable`：這則通知不能這樣回。409 `push_notice_action_unconfirmed`：在 CLI 畫面上沒辦法確認，什麼都沒有確定送出，請打開 App。404 `push_notice_not_found`：通知過期。401 `push_action_key_invalid`：主機沒有這把金鑰。400 `invalid_request`。
  - 和讀通知的金鑰共用每個來源每分鐘 30 次的限制（429 `rate_limited`）。
- 兩把金鑰各做各的事：`noticeKey` 只能讀通知，`actionKey` 只能回這支手機收到的通知，拿去打其他 API 都是 401。

## 通知等級與正在看的對話：`push_preferences`、`push_presence`

每個訂閱（一個瀏覽器或一支 App 對一台主機）各自決定要收哪些通知，存在後端的訂閱上，因為送什麼是後端決定的。

- `POST /api/push/subscriptions/preferences`：`{ "endpoint" } | { "credential" }`，可加 `"preferences": { "level"?, "finishedMinMinutes"? }`。有 `preferences` 時先改這幾個欄位；回 `{ "preferences": { "level", "finishedMinMinutes" } }`。沒有這個訂閱回 404 `push_subscription_not_found`。
  - `level`：`all`（全部，含回覆完成）、`needs_me`（只在需要你時：等你確認、看起來卡住、額度上限與自動繼續、指派與支線需要你處理的）、`off`（訂閱留著，什麼都不送）。
  - `finishedMinMinutes`：`0`、`1`、`3`、`5`、`10`；不是 0 時，只有從開始這一輪的訊息算起至少這麼久的回覆完成才通知。只影響「回覆完成」，也只在 `all` 時有意義。不知道這一輪什麼時候開始時照樣通知。
  - 沒有設定過的訂閱（包括舊前端訂的）當成 `{ "level": "all", "finishedMinMinutes": 0 }`。同一個 endpoint／credential 重新訂閱時保留原本的設定；App 換了 credential 時由 App 把舊的設定讀出來、寫到新的上面。
- `POST /api/push/presence`：`{ "viewerId": "<8–64 個英數、-、_>", "sessionId": "<id>" | null }`，回 204。對話畫面在前景、視窗有焦點、而且最近 2 分鐘內有人操作時每 25 秒送一次；離開、切到背景、失去焦點或閒置時送 `null`（2 分鐘是前端的規則，後端不管）。有任何畫面在看的工作階段，後端不送它的任何通知；60 秒內沒有再回報就失效，所以畫面無聲消失（App 被關、網路斷）最多讓通知被擋一分鐘，不會一直不送。只存在記憶體，後端重啟後當成沒人在看。
- 「回覆完成」只在對話紀錄自己說這一輪結束時才送（Claude 的 `end_turn`／`turn_duration`，或 CLI 的紀錄無法判斷時靠安靜），畫面閒置的保險、停止鈕或手動解鎖結束的不送；而且等 30 秒，這段時間內又開始回覆或在等確認就不送。等你確認、看起來卡住（每一輪最多一次）立刻送。
- 舊後端沒有這兩個 capability：前端不顯示等級設定、不回報正在看的對話，後端照舊每則都送。

## 專案的檔案與 Git（唯讀）：`repo_view`

看一個專案底下的檔案與 git：哪些還沒 commit、哪些還沒 push、檔案改了什麼、commit 的內容、資料夾裡有什麼、檔案的內容、本機分支的歷史。全部是 `GET`，不會寫入 repo、不會 fetch，也不會拿 git 的鎖。

| 端點 | query | 回傳（`contract/repo.ts`） |
|---|---|---|
| `GET /api/projects/:id/repos` | – | `RepoRootsResponse`：專案每個路徑的 git 狀態（不是 repo、資料夾已不存在都照列），接著是指派與支線的 worktree，最後是路徑所在 repo 的其他 worktree 的同一個子資料夾（`worktree: { branch }`；有 `session_project_root` 能力的後端才有）。後者不逐一讀狀態：`repo.changedCount`、`repo.lastFetchAt` 是 `null`，`repo.branch` 沒有 upstream 的領先／落後 |
| `GET /api/projects/:id/repo/status` | `root` | `RepoStatus`：分支與 upstream 的領先／落後、未 commit 的檔案、未 push 的 commit、上次 fetch 的時間。有 `repo_status_numstat` 能力的後端另附每個檔案已暫存與未暫存兩邊各增減幾行（`stagedStat`／`unstagedStat`，二進位檔是 null）；檔案太多或 git 算不出來時省略並帶 `statsOmitted`，其餘照常 |
| `GET /api/projects/:id/repo/diff` | `root`、`path`、`orig?`、`mode=worktree｜staged｜unstaged｜commit｜range`、`commit?`、`base?`、`head?`、`range=merge-base｜direct` | `RepoDiff`：一個檔案的 diff，切好 hunk、兩邊都有行號。`mode=range` 比兩個 commit（`base`、`head`，只收 sha）：`merge-base` 是從兩者交會處算（`base...head`），`direct` 是兩個直接比；有 `repo_branch_lines` 能力的後端才有 |
| `GET /api/projects/:id/repo/commit` | `root`、`sha` | `RepoCommitDetail`：完整訊息、作者、時間、和第一個 parent 比較的檔案清單 |
| `GET /api/projects/:id/repo/tree` | `root`、`dir=''`、`ignored=0｜1` | `RepoTreeListing`：一個資料夾的項目（資料夾在前），被 gitignore 的項目標 `ignored`，`ignored=0` 時不列 |
| `GET /api/projects/:id/repo/file` | `root`、`path`、`rev?` | `RepoFileContent`：一個檔案的文字；`rev`（`HEAD` 或 sha）時讀那個 commit 裡的版本，例如已刪除的檔案 |
| `GET /api/projects/:id/repo/log` | `root`、`cursor?`、`limit=200`（最多 500）、`branches?` | `RepoLogPage`：本機分支（與 detached HEAD）的 commit，topo 順序、新的在前，一次一頁；第一頁附上 `refs`（`RepoRefs`）。`branches`（逗號分隔，`repo_branch_lines` 能力）只走這幾個本機分支，不是本機分支的名稱略過，`refs.branches` 也只列它們；cursor 只能用在同一組分支 |
| `GET /api/projects/:id/repo/worktrees` | `root` | `RepoWorktreesResponse`：`root` 所在 repo 的每一個 worktree（主要的在前）：資料夾、branch、HEAD、資料夾還在不在、沒 commit 的項目數、branch 是否已合併；指派或支線的 worktree 另附它是什麼、是否已結束、現在清理會不會被拒絕。只有中繼資料，不含檔案內容。有 `repo_worktrees` 能力的後端才有 |
| `GET /api/projects/:id/repo/files` | `root` | `RepoFileList`：`root` 底下 git 追蹤的檔案和沒被忽略的未追蹤檔案（照路徑排序，最多 20000 個，`truncated` 表示還有更多），給依檔名找檔案用；可能含機密的標 `sensitive`（列出但不開）。不在 git 工作目錄裡時 `isRepo: false`、清單是空的。有 `repo_file_list` 能力的後端才有 |
| `GET /api/projects/:id/repo/touched` | `session` | `RepoTouchedFiles`：專案裡一個對話改過的檔案（`root`、`path`、最後一次的時間、次數），以及怎麼知道的（`source`）：在指派或支線自己的 worktree 裡是 `git`（開出來之後的 commit 加上沒 commit 的，完整）；其他是 `transcript`（CLI 紀錄裡成功的編輯工具，用 shell 指令等其他方式改的看不到；`missing` 表示有紀錄已經被 CLI 清掉）；讀不到紀錄的 CLI（Agy）是 `unsupported`。只列專案路徑底下、檔案檢視會開的檔案。不是這個專案的對話回 `not_found`。有 `conversation_touched_files` 能力的後端才有 |
| `GET /api/projects/:id/repo/branch-lines` | `root` | `RepoBranchLinesResponse`：這個專案在 `root` 所在 repo 上的指派與支線（還在進行的在前，最多 50 條）：誰開的（標題、CLI、自己的與開出它的 session）、狀態、branch 與它的 commit、自己的工作（和預設分支交會處起算；合併後從開出來的 commit 起算）有幾個 commit、改了幾個檔案與行數、是否已合併、worktree。只看 Hestia 的紀錄：在主 worktree 直接 commit 的不屬於任何一條。有 `repo_branch_lines` 能力的後端才有 |
| `GET /api/projects/:id/repo/compare` | `root`、`base`、`head`、`range=merge-base｜direct` | `RepoCompare`：兩個 commit（只收 sha，確認是 commit）之間不同的檔案：`merge-base` 是 `head` 從兩者交會處以來改的，`direct` 是兩個直接比；從沒交會過的是空的。有 `repo_branch_lines` 能力的後端才有 |
| `GET /api/projects/:id/repo/change-scopes` | `root`、`session`、`conversation?`（預設是工作階段目前的對話） | `RepoChangeScopes`：一段對話在 `root` 的 checkout 裡改了什麼，分範圍：每一輪（`turns`，舊的在前，`turn` 是主機看到這段對話第幾輪開始、`at`、`messageAt`）、整段對話（`conversation`：第一輪開始時到現在）、這個分支（`branch`：和預設分支交會處比，只算 commit，就是 PR 會合併的；在預設分支上、detached 或沒有預設分支時是 `null`）。每個範圍是兩個 commit（`base`、`head`）和檔案數、行數；檔案清單與每個檔案的 diff 用 `/repo/compare`、`/repo/diff`（`mode=range`、`range=direct`）讀。一輪的範圍來自主機在每一輪開始時替 checkout 拍的快照（含沒被忽略的未追蹤檔案，不動工作目錄與 index，留在 `refs/hestia/turns/<對話>/<輪>`，超過保留天數的刪掉、每段對話最新的一個留著）；`now` 是現在的工作目錄（沒有改動時就是 HEAD）。範圍內這個 checkout 裡任何人的改動都算。別的 checkout 拍的輪不列。不是 git repo 回 `not_a_git_repo`，不是這個工作階段的對話回 `not_found`。有 `repo_change_scopes` 能力的後端才有；沒有時只有「還沒 commit」（`/repo/status`） |
| `GET /api/projects/:id/repo/file-history` | `root`、`path`（相對 `root`）、`cursor?`、`limit?`（預設 50，最多 200） | `RepoFileHistoryPage`：改過這個檔案的 commit，新的在前，跟著改名往前找（`git log --follow`）；每筆多一個 `path`：那個 commit 裡這個檔案在哪（相對 `root`，在 `root` 外時是 `null`）。`nextCursor` 是下一頁（沒有時 `null`）；HEAD 在兩頁之間動了，從頭再給一次並帶 `restarted: true`。`root` 外的路徑回 403，不是這裡發的 `cursor` 回 400。有 `repo_file_history` 能力的後端才有 |

- `root` 必須**完全等於**專案登記的其中一個路徑，或這個專案的指派、支線還存在的 worktree（`/repos` 列在專案路徑後面、帶 `spawn` 的那些）；其他路徑一律相對 `root`、用 `/` 分隔。`worktrees` 列出的其他 worktree 只有 `root` 不是 null 的才能當 `root` 讀。
- `tree` 與 `file`（不帶 `rev`）不需要 git：路徑不是 repo 也能用（`isRepo: false`，沒有 `ignored` 標記）。`.git` 不列出；有自己 `.git` 的資料夾是 `submodule`；symlink 的 `linkTarget` 是 `dir`／`file`（在 `root` 底下）、`outside`（指到外面）或 `broken`。被 gitignore 的檔案內容照樣讀得到。
- 路徑只能落在 `root` 底下：`..`、絕對路徑、任何一層 `.git`、往外指的 symlink 都回 `path_outside_project`；後端自己的狀態資料夾與 `.env`、`~/.ssh`、`~/.gnupg` 回 `path_forbidden`。已經不存在的路徑（刪掉的檔案、rename 的來源）以最近一層存在的上層資料夾檢查。
- `mode` 預設 `worktree`（HEAD 對工作目錄，等於 `commit -a` 會帶進去的內容）；未追蹤的檔案顯示成全部新增。`commit` 模式必須帶 `commit`（4–64 位 hex）。
- 「未 push」以上次 fetch 時的遠端狀態為準：有 upstream 就和 upstream 比，沒有就和所有 remote 比，沒有 remote 時 `unpushedBase` 是 `none`。
- `root` 是 repo 的子資料夾時，只看這個子資料夾；commit 詳情裡在它外面的檔案以 `../` 開頭、`outsideRoot: true`，不提供 diff。
- 上限：未 commit 的檔案 2000、未 push 的 commit 100、commit 的檔案 1000（超過時對應的 `…Truncated` 為 true）；diff 5000 行或 512 KiB（`truncated`）；資料夾每層 3000 項（`truncated`）；檔案 1 MiB，超過回 `tooLarge: true`、`text: null`。二進位檔（diff 回 `binary: true`、沒有 hunk；檔案前 8000 bytes 有 NUL 時回 `binary: true`、`text: null`）。每次 git 最多 10 秒，同時最多 4 個。
- `tree` 的 `dir` 不是資料夾時回 `path_not_a_directory`（400）；`file` 的 `path` 不是檔案時回 `invalid_request`；不存在時兩者都回 `path_not_found`（404）。`rev` 只接受 `HEAD` 或 4–64 位 hex，root 不是 repo 時回 `not_a_git_repo`。
- `log` 只有本機分支：`--branches`，HEAD 只在 detached 時加入（在分支上時不影響結果）；不列遠端分支、不含 tag。`refs` 有 HEAD、預設分支（依序：`origin/HEAD` 指的、`init.defaultBranch`、`main`／`master`／`trunk`，本機要有）、每個本機分支的 tip 與 upstream（upstream 的 tip、`ahead`／`behind`，遠端已刪除時 `upstreamGone: true`）、任何 remote 都沒有的 commit `unpushed`（上限 1000；沒有 remote 時 `unpushedBase` 是 `none`），以及分支的指紋 `fingerprint`。欄位怎麼排由前端決定。
- `nextCursor` 帶著分支的指紋：本機分支或 HEAD 移動後，舊的 cursor 回 `repo_changed`（409），請從第一頁重新讀；不是伺服器發的 cursor 回 `invalid_request`。
- 新的錯誤碼：`repo_root_unknown`（400，`root` 不是這個專案的路徑）、`path_outside_project`（403）、`not_a_git_repo`（409）、`commit_not_found`（404）、`git_failed`（502，`params.reason` 為 `timeout`／`unavailable`／`dubious_ownership`／`error`）、`repo_changed`（409，`log` 的 cursor 已過期）。沿用的：`project_not_found`、`folder_not_found`（路徑已不存在）、`path_forbidden`、`invalid_request`。
- 可能含有機密的檔案（規則見下一節「敏感檔案」）：`tree` 照樣列出，項目帶 `sensitive: true`，不含任何內容；`file`、`diff`（含 `orig`）與以它為 `dir` 的 `tree` 回 403 `path_sensitive`。有 `session_files` 能力的後端才這樣做。
- 這一節的端點只收使用者的登入 token；本機工具 token（`X-Hestia-Token`，也就是 tmux 裡的 LLM）回 403 `login_required`（`routes/login-guard.ts`，2026-10-13 起；tmux 裡的 LLM 有自己的 shell，不需要透過 App 讀檔）。

## 額度用完時的自動接續：`continuity`

CLI 額度快用完或撞到上限時，後端可以等重置後自動送一段話讓它繼續，或交接給另一個啟動選項（帳號或 CLI）。撞上限只對 runtime capability 有 `limit_hit` 的 CLI 能判斷（目前是 Claude Code、Codex CLI）。型別在 `contract/continuity.ts`。

| 端點 | 本文 | 回傳 |
|---|---|---|
| `GET /api/continuity` | – | `ContinuityDefaultsResponse`：全域預設值 |
| `PUT /api/continuity` | `ContinuityDefaults` 的任意欄位 | 更新後的預設值 |
| `GET /api/sessions/:id/continuity` | – | `SessionContinuityResponse`：有效政策、這個工作階段的覆寫、待執行的自動繼續、進行中的交接、最近 20 筆紀錄 |
| `PUT /api/sessions/:id/continuity` | `ContinuityDefaults` 的任意欄位；值為 `null` 表示改回預設 | 同上 |
| `DELETE /api/sessions/:id/continuity/pending` | – | 同上（取消待執行的自動繼續） |
| `POST /api/sessions/:id/continuity/handoff` | `{ toProfileId?, interrupt?, briefBy?, afterReport? }`；沒帶 profile 就照 `chain` 挑；`interrupt: true` 表示不等這一輪結束，先中斷回覆；`briefBy`（`current`／`incoming`）與 `afterReport`（`wait`／`continue`）是這次交接自己的選擇，沒帶就照政策（capability `handoff_options`） | 同上（交接開始） |
| `POST /api/sessions/:id/continuity/handoff/interrupt` | – | 同上（交接還在等這一輪結束時，改為立即中斷） |
| `POST /api/sessions/:id/continuity/handoff/force-switch` | – | 同上（切換在等一輪沒辦法安全中斷的回覆結束時，重置原本 CLI 的 pane、立即切換；只在 `switching` 且 `switchBlocked` 時） |
| `POST /api/sessions/:id/continuity/handoff/skip-brief` | – | 同上（不等原本的 CLI 寫交接，改由後端整理；只在 `writing_brief`） |
| `POST /api/sessions/:id/continuity/handoff/confirm` | – | 同上（請接手的 CLI 開始；只在 `awaiting_confirmation`） |
| `POST /api/sessions/:id/continuity/handoff/dismiss` | – | 同上（接手的 CLI 已回報，不送任何話就結束交接，紀錄 `handoff_done`，detail 是接手的 profile 名稱；只在 `awaiting_confirmation`；capability `handoff_options`） |
| `DELETE /api/sessions/:id/continuity/handoff` | – | 同上（取消交接） |
| `POST /api/sessions/:id/continuity/handoff/relaunch` | `RelaunchHandoffRequest`：`{ briefFile, toProfileId?, permissionMode? }` | 同上（`failedHandoff` 那次交接重新開始：tmux 裡沒有 CLI 就直接啟動那個 profile〔或 `toProfileId`〕，還有 CLI 就照一般交接切換，再送同一份交接檔；`briefFile` 要是那次的交接檔；沒有 `failedHandoff` 回 409 `handoff_not_retryable`，交接檔不在了回 409 `handoff_brief_missing`；`permissionMode` 只收登入 token；capability `handoff_relaunch`，ADR 0030） |
| `DELETE /api/sessions/:id/continuity/handoff/failed` | – | 同上（清掉 `failedHandoff`；capability `handoff_relaunch`） |
| `POST /api/sessions/:id/continuity/resume-hit` | `ResumeLimitHitRequest`：`{ always? }` | 同上（`unhandledHit` 那次撞上限排一筆 `by: 'user'` 的自動繼續；`always: true` 另把全域 `mode` 從 `off` 改成 `wait_resume`、拿掉這個工作階段自己的 `off`，只收登入 token；capability `continuity_resume_hit`） |
| `GET /api/sessions/:id/continuity/handoffs/:handoffId/brief` | – | `HandoffBriefResponse`：這個工作階段某次交接的交接檔內容（capability `handoff_brief`；只收登入 token） |

- 誰可以改：兩個 `GET` 收登入 token 與本機工具 token（`X-Hestia-Token`）；兩個 `PUT`（全域預設與工作階段的覆寫）只收使用者的登入 token，工具 token（也就是 tmux 裡的 LLM）會得到 403 `login_required`，避免 LLM 改掉自己撞上限時的處理方式（`routes/login-guard.ts`，同指派）。交接、取消待執行的自動繼續等操作不是設定，兩種 token 都可以。`hestia` 指令不寫 continuity 設定。
- `mode`：`wait_resume`（重置後自動繼續）、`handoff`（也監控剩餘額度並交接）或 `off`（預設，只記錄；會自動執行的都等使用者自己打開）。之後新增的 mode 以新值加入；客戶端要把不認得的值當成 `off` 顯示。
- 欄位範圍：`resumeDelaySeconds` 0–3600、`maxAutoResumesPerDay` 0–50、`chain` 最多 20 個啟動選項 id（`GET /launch-profiles`）、`softRemainingPercent`／`hardRemainingPercent` 0–100 且 hard 不大於 soft、`handoffSource` 為 `self_then_mechanical`、`mechanical` 或 `incoming`（後者需要 `handoff_options`）、`handoffConfirm` 為 `ask` 或 `auto`、`selfBriefTimeoutSeconds` 30–1800。
- 撞上限由 CLI 自己的 transcript 判斷，整理成 `LimitHit`（`scope`、`limitType`、`model`、`resetsAt`、原文、`ruleId`）。
- 自動繼續的時間是 `resetsAt` 加 `resumeDelaySeconds`；送出前會重新確認同一段對話、CLI 在執行且閒置、最後的結果仍是那次撞上限。送出走和 `POST /sessions/:id/messages` 相同的檢查，CLI 在等確認或信任畫面時延後，不會打進提示裡。重置時間已過兩小時以上的撞上限不處理。
- 剩餘額度是帳號 5 小時、7 天兩個視窗中較少的那個。`handoff` 模式下，剩餘 ≤ `softRemainingPercent` 時在這一輪結束後交接，≤ `hardRemainingPercent` 時中斷回覆交接；只對最近 10 分鐘內有在工作的工作階段。
- 交接（`ContinuityHandoff.stage`）：`writing_brief`（預設等這一輪結束；`interrupt` 時先中斷。原本的 CLI 把交接內容寫到 `briefPath`，即工作目錄的 `.hestia/handoffs/` 裡；寫不出來時由後端整理，原因在 `briefNote`（交接檔裡的原文，中文）與 `briefNoteCode`（`limit_hit`、`mechanical_only`、`user_skipped`、`cli_gone`、`never_settled`、`send_failed`、`waiting_elsewhere`、`cut_short`、`never_arrived`、`limit_while_writing`、`timed_out`、`no_brief_written`；App 依它顯示自己語言的文字，舊的交接沒有這個欄位，顯示 `briefNote`）；後端的部分一律附在後面，只寫上游對話紀錄在哪裡（`hestia conversation show --session <id> --conversation <cid>`、歸檔與轉錄檔的路徑），不另存對話紀錄；以前寫的 `.conversation.md` 保留不動）→ `switching`（同一個 tmux 退出後啟動目標，開新的對話；兩段對話的 `startReason`／`endReason` 為 `provider_switch`）→ `briefing`（請新的 CLI 讀交接內容）→ `reporting`（新的 CLI 回報理解中）→ `awaiting_confirmation`（後兩步只在 `handoffConfirm: 'ask'` 時）。送給 CLI 的話會從它的對話紀錄讀回檢查，沒有完整收到不算數。`switching` 時原本的 CLI 正在回覆、又沒有驗證過的中斷方式，切換會等這一輪結束：`switchBlocked`（`reason`、`since`）記錄原因，history 記一筆 `handoff_waiting`；使用者可以用 `force-switch` 不等（history 記 `handoff_forced`）。結束後 `handoff` 為 null，結果在 `history`。
- `hardRemainingPercent` 預設 8。
- 手動交接時，若這段對話最後就是撞上限（且還沒重置），`trigger` 為 `limit_hit`，後端直接整理交接、不請原本的 CLI 寫。
- `session_timeline`：對話摘要（`ConversationSummary`、`ConversationDetail`）多 `userMessagesCount`：使用者發言數（含回覆途中的補充、不含交接自己送的訊息），也就是聊天畫面的「輪」；transcript 不是 `resolved` 時為 `null`。
- `handoff_brief`：對話摘要（`ConversationSummary`、`ConversationDetail`）多 `handoff`（`SegmentHandoff`：那段對話是哪次交接開始的、交接檔誰寫、選的寫法與接手之後；`briefAmended` 只在「接手的 LLM 自己整理」＋讀完待命時判斷，其他為 `null`；從舊交接訊息回填的 `derived: true` 只有交接 id 的前 8 碼），`ContinuityEvent` 多 `handoffId`。讀交接檔用 `GET …/handoffs/:handoffId/brief`：`handoffId` 是完整 UUID 或前 8 碼，必須是這個工作階段的交接（不是 → 404 `not_found`；前 8 碼對到兩次以上不同的交接 → 409 `handoff_brief_ambiguous`）；只讀工作目錄 `.hestia/handoffs/` 這一層的一般檔案（symlink、名稱不對 → 409 `handoff_brief_unsafe`；不見了 → 404 `handoff_brief_missing`），最多 512 KiB（`truncated`）；工具 token 得到 403 `login_required`。不收任何路徑。
- `permission_modes`：啟動權限模式（`contract/permissions.ts`）：`cli_default`（什麼都不帶，等於以前的行為）、`auto`、`yolo`。`GET/PUT /api/permission-modes` 是各 runtime 新啟動的全域預設（`defaults`，只能是 `cli_default`／`auto`，yolo 回 400；`null` 改回 `cli_default`）與 `supported`（各 runtime 支援的模式）；`GET/PUT /api/sessions/:id/permission-modes` 是這個 tmux 自己的（`override`，可以是 yolo；`null` 改回全域）與 `effective`。兩個 PUT 只收登入 token。`POST /sessions/:id/launch`、`POST /sessions/:id/continuity/handoff`、`POST /delegations`、`POST /forks` 多一個選填的 `permissionMode`：只收登入 token，工具 token 帶了就 403 `login_required`；不帶時用那個 tmux（指派、支線是發起的 tmux）的設定，再來是全域；LLM 自己發起的指派不會是 yolo（改成 `auto`，runtime 沒有 auto 時 `cli_default`）。runtime 不支援所選模式 → 400 `permission_mode_unsupported`；原生啟動選項自己的參數已經帶了權限旗標 → 409 `permission_mode_conflict`（只從設定繼承來的模式則改用 `cli_default`）。對話的 `launchProfile` 多 `permissionMode`（沒有時是 `cli_default`），`/clear` 與接回沿用；交接、指派、支線的紀錄多 `permissionMode`（使用者選的，或建立時決定的）。`RuntimeMeta.permissionModes` 是各 runtime 支援的模式，`permissionModesUnavailable` 與設定回應的 `unavailable` 是這台主機現在不能用的模式與原因（`sandbox_unavailable`：Codex 的沙箱起不來時 Codex 的 `auto`）；選了回 400 `permission_mode_unavailable`，已存的啟動時改用 `cli_default`，事件 detail 記 `permissionFallbackFrom`。改設定只影響之後的啟動。工作階段 DTO 多 `actualPermissionMode`（`{ mode: 'ask'|'auto'|'yolo'|'other', cli }`：CLI 自己的紀錄裡最新的模式，`cli` 是 CLI 的名稱；CLI 沒在跑、還沒有紀錄或 CLI 不記錄時 `null`）與 `permissionModeChangedInTerminal`（和啟動時的模式不同；CLI 預設啟動的和這段對話第一筆不同），對應規則見 ADR 0027 決策 5，只在改變時推播。
- `handoff_options`：`handoffSource: 'incoming'`（`briefBy: 'incoming'`）時不請原本的 CLI 寫，後端先寫好自己的部分（`briefSource: 'incoming'`），切換後請接手的 CLI 讀前面的對話紀錄，把自己的整理補在交接檔最後的「## 接手者的整理」再回報；回報後 `briefAmended` 表示有沒有補上。交接開始時決定的 `source`、`confirm` 存在 `ContinuityHandoff` 上，之後改設定不影響進行中的交接（沒有這兩個欄位的舊紀錄照政策）。`SessionContinuityResponse.selfBrief`（`available`、`reason`：`limit_hit`／`cli_not_running`）表示目前的 CLI 能不能自己寫交接。回報後的推播是「{to} 讀完交接檔並回報了」。「寫交接」請求 30 秒內沒出現在 CLI 的紀錄時，也改由後端整理。
- `continuity_resume_hit`：撞上限時沒有任何東西會讓它繼續（`mode: 'off'`、讀不到重置時間、24 小時內的次數已滿，或使用者取消了自動繼續），`SessionContinuityResponse.unhandledHit` 是那次撞上限（`{ conversationId, hit, reason }`，`reason` 為 `off`、`no_reset_time`、`daily_cap`、`cancelled`），只在 CLI 還在執行那段對話、而且對話仍停在那次撞上限、沒有待執行的自動繼續或交接時才有，否則為 `null`；第一次看到時重置已過兩小時以上的不算。`resume-hit` 排的自動繼續 `pending.by` 是 `'user'`：時間是 `resetsAt + resumeDelaySeconds`，已經過了就 15 秒後；`mode` 是 `off` 或次數已滿照樣送，其他送出前的檢查不變。已經有 `by: 'user'` 的待執行時回傳現況（另一台裝置先按了）。沒有 `unhandledHit` → 409 `no_limit_hit`；沒有重置時間 → 409 `limit_reset_unknown`（`always` 也不改設定）；`always` 用工具 token → 403 `login_required`。`mode: 'off'` 撞上限的推播文字會說可以在對話裡開啟。
- 交接送進 CLI 的話，文字與辨識方式在 `contract/continuity.ts` 的 `HANDOFF_MESSAGES`、`handoffMessageKind`；客戶端用它把這些訊息標成交接送出的，不當成使用者自己的訊息、也不提示未送達。
- 每個工作階段 24 小時內最多自動繼續 `maxAutoResumesPerDay` 次。排程與交接存在後端，重啟後照常執行。排程、送出、交接、放棄時會發推播。
- 新的錯誤碼：`handoff_in_progress`（409）、`no_handoff_target`（409）、`handoff_not_awaiting`（409）、`handoff_send_failed`（409，`params.reason`）、`handoff_force_failed`（409，`params.reason`）。沿用的：`not_found`、`invalid_request`、`no_running_cli`、`launch_profile_unavailable`。

## 指派給另一個 LLM：`delegation`

把一件工作交給另一個啟動選項（profile）：後端開一個新的 git worktree 與 branch、一個新的 tmux，在裡面啟動那個 CLI，請它讀交接檔後開始；被指派的 CLI 做完用 `hestia delegate done` 交付，使用者在 App 驗收，結果也送回發起的對話。使用者從 App 發起（登入 token），對話裡的 LLM 用 `hestia delegate start` 發起（本機工具 token），依設定直接開始或等使用者核准；設定 `parentReview` 開著時，交付先給發起的 LLM 審（`hestia delegate review`），通過或退回次數用完才給使用者驗收。型別在 `contract/delegation.ts`。目前是第 1–3 段。

| 端點 | 本文 | 回傳 | 本機工具 token |
|---|---|---|---|
| `GET /api/delegation` | – | `DelegationSettingsResponse`：`{ preferences, limits }` | 可以 |
| `PUT /api/delegation` | `DelegationSettingsPatch`：`{ preferences?, limits? }`，逐欄部分更新 | 同上 | 不行（`login_required`） |
| `GET /api/sessions/:id/delegation` | – | `SessionDelegationResponse`：`{ effective, override, limits }` | 可以 |
| `PUT /api/sessions/:id/delegation` | `SessionDelegationPatch`：`{ preferences?, limits? }`，`null` 改回沿用全域；上限只能更嚴 | 同上 | 不行 |
| `GET /api/delegations` | 查詢參數 `session`（發起或被指派的工作階段；不帶就是整台主機的全部指派）、`active=1`（只列還沒結束的） | `DelegationListResponse`，新的在前 | 可以 |
| `GET /api/delegations/:id` | – | `DelegationDetailResponse`：`DelegationResponse`（含所有報告）加 `deliveryMergedInto`——repo 目前 checkout 的 branch（detached 時 `HEAD`）已經有交付時的 commit（`headAtDelivery`，且不等於 `baseCommit`）時是那個 branch 名稱，否則 `null`；每次讀取時問 git，不存檔 | 可以 |
| `POST /api/delegations` | `StartDelegationRequest`：`{ parentSessionId, task, profileId?, title?, isolation?, cwd?, confirmLowQuota? }` | 201，`DelegationResponse`（`starting` 或 `proposed`） | 可以（`initiator: 'llm'`；登入 token 是 `'user'`） |
| `POST /api/delegations/:id/approve` | – | 同上（`starting`） | 不行 |
| `POST /api/delegations/:id/decline` | – | 同上（`stopped`，原因 `declined`） | 不行 |
| `POST /api/delegations/:id/deliver` | `{ fromSessionId, report, blocked?, needsUser? }` | `DelegationResponse` | 可以 |
| `POST /api/delegations/:id/review` | `ReviewDelegationRequest`：`{ fromSessionId?, verdict: 'pass' \| 'send_back', feedback? }`；`send_back` 要有 `feedback` | 同上（`delivered` 或 `working`） | 只限發起的工作階段（要帶 `fromSessionId`）；登入 token 只能 `send_back` |
| `POST /api/delegations/:id/accept` | – | 同上（`accepted`） | 不行 |
| `POST /api/delegations/:id/reject` | – | 同上（`rejected`） | 不行 |
| `POST /api/delegations/:id/stop` | 登入 token：–；工具 token：`{ fromSessionId }` | 同上（`stopped`，原因 `user`／`parent`） | 只限發起的工作階段 |
| `POST /api/delegations/:id/relaunch` | – | 同上（被指派者的 CLI 已結束：`starting`，從頭重走一次，同一個 profile、再送交接檔；CLI 還在跑回 409 `cli_already_running`；只限 `starting`／`working`／`needs_attention`；capability `handoff_relaunch`） | 不行 |
| `POST /api/delegations/:id/cleanup` | `CleanupDelegationRequest`：`{ deleteBranch? }` | 同上（`workspace.removedAt`、`workspace.branchDeletedAt`） | 不行 |

- 只收登入 token 的端點用 `routes/login-guard.ts` 的 route guard：本機工具 token（`X-Hestia-Token`，也就是 tmux 裡的 LLM）打這些端點會得到 403 `login_required`。LLM 不能改自己的指派設定、不能核准自己的提案、不能驗收、不能清理 worktree。continuity 的兩個設定端點也用同一個 guard（見上一節）；其他 API 的驗證方式不變。這是防止好意的 LLM 放寬自己限制的護欄，不是安全邊界。
- 設定：`DelegationPreferences`（`targets`、`llmInitiated`：`allow`／`ask`／`off`，預設 `ask`、`isolation`、`parentReview`、`notify`：`key`／`all`、`idleAttentionMinutes`）與 `DelegationLimits`（`maxConcurrent` 3、`maxDepth` 1、`maxReviewRounds` 3、`minRemainingPercent` 20）。全域 → 這個 tmux 的覆寫 → 這一次指派的參數。tmux 的偏好可以往任何方向改；上限只能更嚴（`minRemainingPercent` 更高、其他更低），寫了較鬆的值回 400 `invalid_request`（`params.field`）。`effective` 是套上覆寫的偏好，`limits` 是逐欄取較嚴的上限。`parentReview`（預設關）決定交付後是否先給發起的 LLM 審；`maxReviewRounds` 是發起的 LLM 能退回的次數（使用者自己退回不算、也不受限制），`0` 等於不審。
- 發起時的檢查（核准時重新檢查上限與額度）：LLM 發起時 `llmInitiated: 'off'` 回 `delegation_disabled`；LLM 只能挑 `targets` 裡的 profile（不指定就是第一個；清單是空的或挑了清單外的回 `profile_not_allowed`），使用者可以挑任何可用的 profile（不指定時用第一個 target）；LLM 的 `isolation` 只能從 `shared` 改成 `worktree`（反過來回 `invalid_request`）；深度＝發起者本身是被指派者時它的深度 + 1，超過 `maxDepth` 回 `limit_reached`（`params.limit: 'depth'`）；整台主機還沒結束的指派（含提案）數量到全域 `maxConcurrent`，或這個 tmux 發起的數量到它自己覆寫的 `maxConcurrent`，回 `limit_reached`（`params.limit: 'concurrent'`、`params.max`）；目標帳號剩餘額度（5 小時／7 天較小者）低於 `minRemainingPercent`，或 continuity 記錄它撞上限且還沒重置：LLM 發起（和核准 LLM 的提案）回 `quota_too_low`（`params.remaining`、`params.min`，撞上限時另有 `params.until`）；使用者發起回 409 `quota_low_confirm`（同樣的 `params`），App 顯示警告，使用者確認後帶 `confirmLowQuota: true` 再送一次就照常開始，並在紀錄寫一筆 `decision` 報告（工具 token 帶這個欄位沒有作用）。之後被指派的 tmux 撞上限由它自己的 continuity 處理，continuity 等重置或交接期間指派不會轉 `needs_attention`。額度讀不到時照常發起，`quotaAtStart` 為 `null`。發起的工作階段不是 App 管理的：工具 token 回 `not_in_managed_tmux`，登入 token 回 `not_found`。
- 狀態（`DelegationStatus`）：LLM 發起且 `llmInitiated: 'ask'` 時是 `proposed`（不建 worktree、不開 tmux），使用者核准 → `starting`、拒絕 → `stopped`（`declined`）、24 小時沒回應 → `stopped`（`expired`）。之後 `starting` → `working` →（`needs_attention`）→（`reviewing`）→ `delivered` → `accepted`／`rejected`；`reviewing`／`delivered` 被退回時回到 `working`（`round + 1`）；任何還沒結束、不是提案的狀態都可以 `stopped`。`reviewing` 也可以直接接受或拒絕。客戶端要把不認得的狀態或原因照原文顯示。
- `stateReason`：`needs_attention` 為 `idle`（閒置超過 `idleAttentionMinutes` 還沒交付）、`cli_exited`、`blocked`（被指派者 `--blocked --needs-user`，或發起的對話不在了；`stateDetail` 是問題的第一行）、`workspace_trust`、`startup_prompt`、`brief_not_delivered`；`stopped` 為 `user`、`parent`（發起的 LLM `hestia delegate stop`）、`declined`、`expired`、`launch_failed`（`stateDetail` 是原因）、`child_gone`（被指派的工作階段被刪除）；`delivered` 為 `null`（沒有 LLM 審查）、`passed`（發起的 LLM 審過）、`review_rounds`（LLM 退回次數已用完）、`parent_gone`（發起的工作階段不在了）、`parent_switched`（發起的工作階段換了對話；continuity 交接接下去的對話不算）。
- `blocked` 沒有 `needsUser`、發起的對話還在（2026-12-15 起，ADR 0124）：狀態維持 `working`、`stateReason` 是 `asked_parent`，問題只交給發起的對話，不推播。
- 新欄位：`approvedAt`（使用者核准提案的時間，其他為 `null`）；`outbox`（等對方 CLI 閒置才送的訊息，`{ to, event, round?, text, createdAt, attempts, sentAt }`：`to: 'parent'` 的 `event` 為 `delivered`、`review`、`blocked`、`accepted`、`rejected`、`declined`、`expired`；`to: 'child'` 的 `event` 為 `feedback`，`round` 是退回後的輪次）；`workspace.removedAt`、`workspace.branchDeletedAt`（清理的時間，舊紀錄沒有這兩欄）；`parentTurnsAtStart`（第一次寫交接檔時發起對話的輪數，`hestia conversation show --upstream` 印到這裡；之前為 `null`，舊紀錄讀進來也是 `null`）。
- 工作區（`workspace`）：發起的工作階段在 git repo 裡時，預設開 `<repo 名>-delegate-<id>` worktree，放在 repo 旁邊的 `<repo 名>-worktrees/` 裡（`HESTIA_WORKTREES_DIR` 可以指定別的地方；上層不能寫入時放 `${XDG_DATA_HOME:-~/.local/share}/madera/hestia/worktrees/`，不放狀態目錄），branch `delegate/<id>-<標題的英數字>`，從發起時的 `HEAD`（`baseCommit`；提案在核准時才決定）開出；被指派者的 cwd 是對應的子目錄。不是 git repo（或 `isolation: 'shared'`）時共用發起者的目錄。帶 `cwd`（`hestia agent new --ticket`：工單的工作區）時就在那個資料夾共用地做，不另開 worktree，記在 `folder`；它要是發起者專案讀得到的資料夾（`files/project-roots.ts`），否則回 400 `path_outside_project`，和 `isolation: 'worktree'` 一起給回 `invalid_request`。後端不合併、不 push；只有使用者用 `cleanup` 時才移除 worktree、刪除已合併的 branch。
- `starting` 的每一步都可重複執行，後端重啟後接著做：建 worktree → 建 tmux（同一個專案，tmux 帶環境變數 `HESTIA_DELEGATION_ID`；被指派的 tmux 死掉後用「恢復」重開也會再帶上）→ 啟動 profile → 送一行指示請 CLI 讀交接檔（`DELEGATION_MESSAGES.brief`），讀回驗證送達後轉 `working`。CLI 問要不要信任新的資料夾時，使用者發起或核准過的指派由後端代為選「信任」並記一筆 `decision` 報告；LLM 發起且 `allow`（沒有人參與）的轉 `needs_attention`（`workspace_trust`）；其他啟動畫面轉 `needs_attention`，使用者處理後回到 `starting`。
- 交接檔在被指派者 cwd 的 `.hestia/delegations/<id>/brief.md`（`.hestia/.gitignore` 為 `*`）。交接檔只寫發起對話在哪裡（`hestia conversation show --upstream`、明確的 `--session`／`--conversation`／`--turns` 寫法、歸檔與轉錄檔的路徑），不另存對話紀錄；以前寫的 `parent-conversation.md` 保留不動。
- `deliver`：只接受該指派自己的工作階段（`fromSessionId`；不是 App 管理的工作階段回 `not_in_managed_tmux`，是別的工作階段回 `invalid_request`）。worktree 有沒 commit 的改動時回 409 `workspace_dirty`；成功時記下 `headAtDelivery`；`parentReview` 開、發起的工作階段還在、發起的 LLM 還能退回（它退回的次數 < `maxReviewRounds`）→ `reviewing`（`outbox` 排一則 `review` 給發起者，報告檔寫了 `hestia delegate review` 的用法），否則 → `delivered`（附原因）。`blocked: true` 不檢查工作區，直接轉 `needs_attention`。
- `review`：工具 token 是發起的 LLM（`hestia delegate review`），只在 `reviewing`，`fromSessionId` 必須是發起的工作階段（沒帶回 403 `login_required`）。`pass` → `delivered`（`passed`，推播「LLM 審過，待你驗收」）；`send_back` → `working`、`round + 1`、記一筆 `review` 報告、`outbox` 排一則 `feedback` 給被指派者；這時退回次數已用完（例如上限剛被調低）→ `delivered`（`review_rounds`）。登入 token 是使用者，只在 `reviewing`／`delivered`，只能 `send_back`（`pass` 回 400 `invalid_request`，驗收請用 `accept`），不受 `maxReviewRounds` 限制。`reviewing` 時發起的工作階段不在或換了對話 → `delivered`（`parent_gone`／`parent_switched`），還沒送出的審查請求一併取消。發起的對話在 `reviewing` 時撞上限、continuity 在等重置，推播一次（每次審查最多一次，記在 `parentHeldNoticeAt`），不自動轉給使用者。
- `cleanup`：只收登入 token，只在 `accepted`／`rejected`／`stopped`、而且是自己的 worktree（共用目錄回 `invalid_request`）。要移除 worktree 時，先關閉被指派的 tmux（同 `POST /sessions/:id/close`：請 CLI 退出後結束 tmux，工作階段標成已結束）；CLI 不退出回 409 `delegate_still_running`（`params.reason`：`cli_busy`、`exit_unverified`、`in_transition`），什麼都不動。下面兩種拒絕在關閉 tmux 之前就檢查。移除 worktree（`git worktree remove`，不加 `--force`；有沒 commit 或未追蹤的檔案回 409 `workspace_dirty`；資料夾已經不在就只 `git worktree prune`）；`deleteBranch: true` 時也刪 branch，但只刪已合併進 repo 目前 `HEAD` 的（`git branch -d`），沒合併回 409 `branch_not_merged`，而且是先檢查再動手，什麼都不會刪。worktree 已移除後可以再呼叫一次只刪 branch；都清完了再呼叫回 `invalid_request`。
- 送回發起的對話：交付（要審查時是 `review`）、`--blocked`、使用者接受／拒絕、提案被拒絕或過期時，在 `outbox` 排一則通知；後端只在發起的 CLI 在執行、`idle`、沒有待確認畫面、沒有在切換或交接，而且最後一輪結束（或最後一次送出）已超過 30 秒時才送，一次一則。送的是一行 `DELEGATION_MESSAGES.parent`，指向發起者 cwd 的 `.hestia/delegations/<id>/report.md`（送出時寫入；共用目錄時改名 `report-for-parent.md`，避免蓋掉被指派者自己的報告），送出後讀回驗證，被截斷或沒出現就重送一次，再不行就放棄並記一筆 `decision` 報告。發起的工作階段已不存在也記一筆後放棄。`outbox` 存在狀態檔，重啟後照樣等。
- 退回的意見送給被指派者的方式相同：送出時把意見寫到被指派者 cwd 的 `.hestia/delegations/<id>/feedback-<round>.md`，送一行 `DELEGATION_MESSAGES.feedback`，等它閒置、讀回驗證；指派已經結束就不送了（記一筆 `decision`）。
- 送進對話的訊息（給被指派者的交接檔指示與退回意見、給發起者的通知）用 `delegationMessageKind` 辨識（`brief`、`feedback`、`parent`）；客戶端和交接訊息一樣標示出來，不當成使用者自己的訊息、也不提示未送達。
- `stop` 用工具 token 時要帶 `fromSessionId`，而且必須是那個指派的發起工作階段（沒帶回 403 `login_required`，別的工作階段回 `invalid_request`，不是 App 管理的回 `not_in_managed_tmux`）。
- 被指派的工作階段 DTO 有 `delegation`（見「被指派的工作階段記得指派：`delegation_origin`」）。
- 工作階段 DTO 的選填欄位 `closable`（2026-10-12）：支線或被指派的工作階段看起來做完了、可以收掉時是 `{ reason, into }`——自己的 worktree 沒移除、沒有沒 commit 的東西、CLI 不在工作，而且 `reason: 'merged'`（HEAD 已在發起的 repo 目前 checkout 的 branch 裡，`into` 是那個 branch，分離 HEAD 時是 `'HEAD'`）或 `reason: 'unchanged'`（完全沒有新 commit，`into` 為 `null`）；支線還要開著、啟動完、沒失敗，指派只有 `accepted`／`rejected`／`stopped`。其他是 `null`。每個工作階段最多每 30 秒重新檢查一次，可能比實際晚一點。只是提示：收掉仍走 `POST /forks/:id/close`／`POST /delegations/:id/cleanup` 和它們自己的檢查。沒有這個欄位的舊後端就是不提示。
- 工作階段 DTO 的選填欄位 `spawnClosedAt`（2026-10-13）：支線或被指派的工作階段已收掉（支線的 fork 已關閉、指派的 worktree 已移除）的時間，其他是 `null`。已收掉的資料夾已不存在，所以 `recoverable` 一律是 `false`、不能接回，只能查看紀錄。收掉或清理成功後會立刻更新。沒有這個欄位的舊後端就當作沒收掉。
- 推播：`notify: 'key'` 為提案、交付、轉 `needs_attention`、`stopped`（`launch_failed`）；`notify: 'all'` 另加開始工作、回報理解、交付後送去 LLM 審、每次 LLM 退回。發起的 LLM 審過（`passed`）、退回次數用完、審查因發起者不在而跳過，都算交付，`key` 也會推播。連結是 `/session/<發起的 session>?delegation=<id>`（照例加上 `host=`），App 打開就是那一筆的細節（提案在那裡核准或拒絕）。
- 新的錯誤碼：`login_required`（403）、`delegation_state`（409，`params.state`）、`workspace_dirty`（409）、`not_in_managed_tmux`（400）、`delegation_disabled`（409）、`profile_not_allowed`（409，`params.profile`）、`limit_reached`（409，`params.limit`、`params.max`）、`quota_too_low`、`quota_low_confirm`（409，`params.remaining`、`params.min`、`params.until`）、`branch_not_merged`（409）、`delegate_still_running`（409，`params.reason`）。沿用的：`not_found`、`invalid_request`、`launch_profile_unavailable`。

## 工作階段垃圾桶：`session_trash`

刪除一個工作階段不再直接刪掉它的紀錄，而是移到所屬專案的垃圾桶，可以還原或永久刪除。

| 端點 | 本文／query | 回傳 |
|---|---|---|
| `DELETE /api/sessions/:id` | – | 204：結束它的 tmux，再把紀錄移到垃圾桶。不認得的 id、已經在垃圾桶裡的也回 204 |
| `GET /api/sessions/trash` | `projectId`（選填） | `TrashedSessionList`：`{ sessions: TrashedSessionDto[] }`，依刪除時間新的在前。沒帶 `projectId` 時是所有專案的，包括已刪除或不存在的專案 |
| `POST /api/sessions/:id/restore` | – | 200 與工作階段（和 `GET /sessions/:id` 相同的形狀）；還原後狀態是 `dead`，不會自動恢復 CLI |
| `POST /api/sessions/:id/purge` | – | 204：從垃圾桶永久刪除，只刪 registry 紀錄；dialogue archive 與 CLI 的 transcript 檔不動 |

- `TrashedSessionDto` 是 `SessionDto` 加上 `deletedAt` 與 `lastMessage: { role: 'user' | 'assistant', text, at } | null`：active 對話的最後一個 turn，沒有的話取最後一個有 turn 的對話；有回覆時取回覆，否則取訊息；`text` 最多 200 個字元（`TRASH_LAST_MESSAGE_CHARS`）。和其他工作階段 DTO 一樣不含任何本機路徑。
- 在垃圾桶裡的工作階段對其他所有端點都等同不存在：`GET /sessions`、`GET /sessions/:id`、搜尋、列表串流、每個工作階段的端點都看不到它（回 404）。移入垃圾桶時，列表串流送 `deleted`，`GET /sessions/:id/events` 送 `deleted` 後結束；之後任何對它的寫入也只會送 `deleted`。
- 還原時送新的事件類型 `restored`：列表串流 `{ type: 'restored', session: SessionDto }`，`GET /sessions/:id/events` `{ type: 'restored', session }`（和 `update` 同樣帶舊欄位）。之後的變動照常是 `update`。和 `update` 不同的是，客戶端看過這個工作階段的 `deleted` 之後，應該忽略晚到的 `update`，但要接受 `restored`：先解除刪除，再加回列表。客戶端遇到不認得的事件類型一律忽略；較舊的網頁前端在列表串流上會把它當成刪除一個不存在的 id（沒有任何效果），在單一工作階段串流上當成 `update`。
- 垃圾桶裡的工作階段一律是 `dead`，沒有進行中的啟動、恢復、清除或切換；這些操作也不會在它身上開始。
- 新的錯誤碼：`session_not_trashed`（409，還原或永久刪除一個不在垃圾桶裡的工作階段）。沿用的：`not_found`（404）、`invalid_request`（400，`projectId` 是空字串）。
- 同一批新增的錯誤碼 `recovery_cwd_missing`（409）：`POST /sessions/:id/recover`，以及需要重建 tmux 的 `POST /sessions/:id/conversations/:conversationId/resume`，在工作階段的工作資料夾已不存在時回這個，不建立 tmux。
- 只有 live 工作階段會擋住刪除專案（`project_has_sessions`）；垃圾桶裡的不算，專案刪除後仍可從不帶 `projectId` 的垃圾桶找到並還原。

## AI 協助的帳號：`assist`

Hestia 用 LLM 幫忙的工作（對話摘要、工作階段命名、AI 查詢、外加模組的工作）共用同一組帳號、model 與 effort。型別在 `contract/assist.ts`。

| 端點 | 本文／query | 回傳 |
|---|---|---|
| `GET /api/assist/settings` | – | `AssistSettings`：`{ profileId, model, effort }`，都可能是 null（還沒選） |
| `PUT /api/assist/settings` | `AssistSettings` 的任意欄位 | 同上 |
| `GET /api/assist/profiles` | – | `{ profiles: LaunchOption[] }`：只有 runtime 為 `codex-cli`、`claude-code` 的啟動選項 |
| `GET /api/assist/models` | `profileId`（必填）、`refresh=1`（選填，不用快取） | `AssistModelCatalog`：和 `GET /sessions/:id/models` 相同但沒有 `current` |

- 檢查規則和摘要的設定相同：`profileId` 要在 `GET /assist/profiles` 裡，`model` 與 `effort` 要是該帳號提供的；不符合時回 400（`launch_profile_unavailable`、`model_unknown`、`invalid_request`），列不出 model 時回 502（`model_list_failed`）。
- 主機第一次讀這份設定時，從摘要的設定複製一次帳號、model 與 effort。之後 `GET/PUT /recap/settings` 的這三個欄位讀寫的就是這一份；`/recap/profiles`、`/recap/models` 回的和 `/assist/profiles`、`/assist/models` 一樣。

## 工作階段的命名：`session_naming`

沒有名字（`alias`）的工作階段，後端用「AI 協助」的帳號從最近幾輪替它取名字（`SessionDto.autoTitle`），之後每多幾輪更新一次；使用者取的名字一律優先，取了就不再自動命名。可以整個拿掉的擴充，型別在 `contract/sessionNaming.ts`。

| 端點 | 本文／query | 回傳 |
|---|---|---|
| `GET /api/session-naming/settings` | – | `{ auto }`：要不要自動命名，預設 true |
| `PUT /api/session-naming/settings` | `{ auto: boolean }` | 同上 |
| `POST /api/session-naming/sessions/:id/suggest` | – | `{ titles: string[] }`：最多 3 個名稱，最好的在前；還沒有完成的輪時是空的 |

- 客戶端顯示名稱的順序：`alias` → `autoTitle` → 自己的預設（例如「專案名 #編號」）。沒有這個 capability 的後端，`autoTitle` 不存在或是 null。
- 建議名稱最多等 60 秒；客戶端斷線（取消）時，後端停掉 CLI，不回應。
- 錯誤：`not_found`（404）、`assist_no_account`（409，還沒選 AI 協助的帳號與模型）、`assist_failed`（502，`params.reason` 是處理器的錯誤碼：`account_limited`、`model_rejected`、`profile_unavailable`、`run_timeout`、`invalid_output`、`runner_unavailable`、`run_failed`）。

## AI 查詢：`conversation_search`

依問題的意思找出相關的對話，不只是字面相同。後端用「AI 協助」的帳號跑兩次：先把問題展開成關鍵字（中英文、同義詞），用和 `GET /api/sessions/search` 相同的關鍵字搜尋找候選，加上工作階段的名稱與每段對話的第一句；再請模型挑出相關的並附一句理由。只在客戶端要求時跑，不讀對話摘要，也不存任何東西。可以整個拿掉的擴充，型別在 `contract/conversationSearch.ts`。

| 端點 | 本文／query | 回傳 |
|---|---|---|
| `POST /api/conversation-search/query` | `{ text, sessionId? }`：問題最多 500 個字元；`sessionId` 只找那個工作階段 | `{ results: ConversationSearchResult[], keywords: string[] }`：最多 8 筆，最相關的在前，同一個工作階段一筆 |

- `ConversationSearchResult`：`sessionId`、`conversationId`、`turnIndex`、`part`（`user`／`followUp`／`assistant`）、`followUpIndex`、`at`、`snippet`、`reason`。位置的欄位和 `SearchHit` 相同，客戶端用同一種方式打開那一輪。
- 模型只能挑後端給的候選，不在候選裡的丟掉；位置是後端自己的。
- 兩次最多各等 45 秒與 90 秒；客戶端斷線（取消）時，後端停掉 CLI，不回應。
- 錯誤：`invalid_request`（400）、`assist_no_account`（409）、`assist_failed`（502，`params.reason` 同上）。

## 對話摘要：`recap`

每段對話（`ConversationSegment`）有一份精簡清單：使用者在這段對話裡提過的要求或問題，每項標示做到哪裡。後端用使用者選的帳號（Codex CLI 或 Claude Code）在背景跑一次性的 CLI 整理，每次送「上一版清單＋還沒整理的輪次」接續；使用者改過的狀態不會被之後的整理改掉。預設關閉。型別在 `contract/recap.ts`。

| 端點 | 本文／query | 回傳 |
|---|---|---|
| `GET /api/recap/settings` | – | `ConversationRecapSettingsResponse`：設定、`enabledAt`、`pause`、`queue` |
| `PUT /api/recap/settings` | `ConversationRecapSettings` 的任意欄位 | 同上 |
| `GET /api/recap/profiles` | – | `{ profiles: LaunchOption[] }`：可以用來整理的帳號，只有 runtime 為 `codex-cli`、`claude-code` 的啟動選項 |
| `GET /api/recap/models` | `profileId`（必填）、`refresh=1`（選填，不用快取） | `ConversationRecapModelCatalog`：和 `GET /sessions/:id/models` 相同但沒有 `current`，兩者共用同一份快取 |
| `GET /api/sessions/:id/recaps` | – | `SessionRecapsResponse`：`{ enabled, conversations: ConversationRecapView[] }`，依 `sequence` 新的在前 |
| `POST /api/sessions/:id/conversations/:conversationId/recap/refresh` | – | 202 與這段對話的 `ConversationRecapView`：以最高優先度排入，不等對話停下來，也不等失敗後的退避。沒有摘要時就是「建立摘要」，從第一輪整理 |
| `PATCH /api/sessions/:id/conversations/:conversationId/recap/items/:itemId` | `{ status }` | 200 與這段對話的 `ConversationRecapView`。功能關閉時也可以改 |

- 設定：`enabled` 預設 false；開啟時 `profileId`、`model` 必填。`profileId` 要在 `GET /recap/profiles` 裡；帳號自己列 model 時（`source: 'account'`，Codex）`model` 要在清單裡、`effort` 要是 null 或該 model 的 `efforts` 之一；固定清單時（`builtin`，Claude Code）只檢查 `model`，`effort` 要是 null。後端不替使用者挑 model。`enabledAt` 由後端在每次從關閉改成開啟時寫入。換帳號或 model 會解除 `profile_unavailable`、`model_rejected` 的暫停，換帳號也解除 `account_limited`。
- 哪些對話會自動整理：已經有摘要、又有新的已完成輪次的對話；沒有摘要的對話，只有在某一輪的使用者訊息晚於 `enabledAt` 時才會（從第一輪整段整理）。其他沒有摘要的對話是 `not_created`，等使用者 refresh；`backfillOld: true` 時改以最低優先度在背景整理。對話要停下來 3 分鐘才整理；正在回覆的那一輪還不算完成。同時只跑一個，每批最多 20 輪，順序是使用者要求的 ＞ 有新輪次的 ＞ 背景補齊。
- `ConversationRecapItem`：`id`（後端產生）、`title`（一句話，純文字，最多 40 個字元）、`status`（`implemented`、`accepted`、`planned`、`not_implemented`、`uncertain`）、`statusSource`（`user` 表示使用者改過：之後的整理不會改它的狀態，也不會把它併入別項或刪掉；標題仍可能改寫）、`turns: { from, to }`（`Turn.index`，含頭含尾）、`createdAt`、`updatedAt`、`statusChangedAt`。
- `ConversationRecapView`：`totalTurns` 是已完成的輪數、`coveredTurns` 是已整理的輪數（從第一輪起算）、`pendingTurns` 是兩者的差。`state` 為 `disabled`（功能關閉，已有的項目照常回傳）、`unavailable`（沒有 provider 的對話，`available: false`）、`empty`、`not_created`、`waiting`（等對話停下來）、`queued`、`running`、`up_to_date`、`behind`（整理了一部分，中斷或等著重試）、`failed`（還沒整理到任何一輪就失敗，等著重試）、`paused`。
- `error`：`{ code, params?, retryAt }`，`code` 是 `RecapErrorCode`：`invalid_output`、`run_failed`、`run_timeout`、`account_limited`、`model_rejected`、`profile_unavailable`、`runner_unavailable`。只有代碼，客戶端自己組文字；CLI 的原始輸出只寫進後端的 log。連續失敗依序等 1、5、30 分鐘，之後每次 2 小時。
- `pause`（設定與每段的 view 都有）：`{ code: 'profile_unavailable' | 'model_rejected' | 'account_limited', until, at }`，所有整理都停下。`account_limited` 到 `until` 自動解除（沒有 `until` 時每 15 分鐘重新檢查帳號）；另外兩種要在設定換帳號或 model。後端不會自己換帳號。
- `generator` 只有 `profileLabel`、`runtimeId`、`model`、`effort`，不含任何本機路徑。
- 摘要存在後端的對話歸檔旁（`<conversationId>.recap.json`），不在 registry 裡。垃圾桶裡的工作階段對這些端點一律是 404，摘要檔保留。
- SSE：新的事件類型 `recap`（`ConversationRecapEvent`：`{ type: 'recap', sessionId, conversationId, state, coveredTurns, totalTurns, updatedAt }`，不帶項目），在 `GET /sessions/events` 與 `GET /sessions/:id/events` 上，**只送給串流網址帶 `include=recap` 的連線**（多個值用逗號分開）。排入、開始、每批寫入、失敗、暫停與解除時送；客戶端看到 `state` 或 `updatedAt` 改變再重新 `GET /sessions/:id/recaps`。要明確要求才送，是因為垃圾桶功能之前的網頁前端在列表串流上會把不認得的事件當成刪除 `sessionId`。
- 新的錯誤碼：`recap_disabled`（409，功能關閉時 refresh）、`recap_unavailable`（409，沒有 provider 的對話）、`recap_item_not_found`（404）。沿用的：`not_found`（404，工作階段或對話不存在、在垃圾桶）、`invalid_request`（400）、`launch_profile_unavailable`（400）、`model_unknown`（400，`params.model`）、`model_list_failed`（502，`params.cli`、`params.reason`）。

## CLI 使用分析

後端以 `usage_analytics` capability 宣告本機 CLI 使用歷史。純型別在 `contract/usage-analytics.ts`；以下端點全部需要登入。

| 端點 | 行為 |
|---|---|
| `GET /usage-analytics/facets` | 帳號來源、provider、可可靠歸屬的專案與 tmux、能力與索引狀態 |
| `GET /usage-analytics/summary` | `from`（含）、`to`（不含）的本地曆日與 IANA `timezone`；最多 400 天；回傳摘要、每天的數字、模型／帳號分布與 coverage |
| `GET /usage-analytics/days/:date` | 同一時區及篩選的單日明細，最多 100 個 CLI 對話，`sessionsTruncated` 表示截斷 |
| `POST /usage-analytics/refresh` | 合併背景索引工作，202 回傳 `UsageScanStatus`；GET 只讀已保存資料 |

摘要與單日支援 `accountId`、`provider`、`projectId`、`tmuxId`，以 AND 組合；省略代表全部。非法日期、時區、範圍、未知篩選值回 400 `invalid_request`。

`inputTokens` 不含 cache read/write；`totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens`。`reasoningTokens` 是 output 子集，不重加；`requestCount` 是去重後模型請求，不是使用者訊息數；`sessionCount` 在整個查詢範圍去重，不相加每天的工作階段數。

`costUsd` 是 API 等值估算，任何一筆未估價時為 null（空範圍為 0），另有 `unpricedRequests`。帳號是 CLI 設定檔／紀錄來源，不是已驗證的歷史登入身分。coverage 是本機留存資料的觀測範圍，沒有事件不代表其他裝置沒有使用。回應不包含來源檔案路徑、對話內容或登入憑證。

## 便箋：拿掉了（2026-12-24）

便箋整個退場：`/projects/:id/notes`、`/tags`、`POST /notes/uploads` 與 capability `note_trash`、錯誤碼 `note_not_trashed` 都沒有了，呼叫時回 404。2026-12-16 起的 App 沒有便箋的入口，不會呼叫。

留著的只有唯讀的 `GET /notes/uploads/:file`：以前從便箋帶進對話的圖片照樣看得到。

## 支線：`fork`

從一個對話（主線）另外開一條線：後端開新的 git worktree 與 branch、新的 tmux，在裡面啟動 CLI，帶著主線的記憶，兩邊同時工作。支線不回報、不交付，沒有流程狀態；後端只記錄它從哪個對話、第幾輪、哪個 commit 分出來。只有使用者能開、能收掉。型別在 `contract/fork.ts`。

| 端點 | 本文 | 回傳 | 本機工具 token |
|---|---|---|---|
| `GET /api/forks` | 查詢參數 `session`（主線或支線的 session）、`open=1`（只列還沒收掉的） | `ForkListResponse`，新的在前 | 可以 |
| `GET /api/forks/:id` | – | `ForkResponse` | 可以 |
| `GET /api/forks/preview` | 查詢參數 `parentSessionId`、`profileId?` | `ForkPreview`：`{ memory, memoryReason, profileId, workspace, parentDirtyFiles, turnsAtFork }`，不寫入任何東西 | 可以 |
| `POST /api/forks` | `StartForkRequest`：`{ parentSessionId, profileId?, title?, instruction?, confirmLowQuota? }` | 201，`ForkResponse` | 不行（`login_required`） |
| `POST /api/forks/:id/close` | `CloseForkRequest`：`{ force? }` | `CloseForkResponse`：`{ fork, outcome: { tmuxClosed, workspace: 'removed' \| 'kept' \| 'shared', keptReason? } }` | 不行 |
| `POST /api/forks/:id/relaunch` | – | `ForkResponse`（CLI 不在了〔啟動失敗、接手前退出〕：清掉 `failedAt`／`issue`，從頭重走一次並再送說明；CLI 還在跑回 409 `cli_already_running`；capability `handoff_relaunch`） | 不行 |

- 記憶（`memory`）：選的 profile 和主線目前的相同、CLI 支援原生 fork、主線的對話有 CLI 的 id 與已確認的對話紀錄時是 `native`（Claude Code `--resume <id> --fork-session --session-id <新 id>`、Codex `codex fork`，實測版本見 [CLI 版本對齊](cli-version-alignment.md)）；其他是 `brief`，`memoryReason` 為 `other_profile`、`runtime_unsupported`、`conversation_unforkable`。`profileId` 不帶就用主線目前的。
- 兩種都寫一份說明檔 `<支線 cwd>/.hestia/forks/<id>/brief.md`（`.hestia/.gitignore` 為 `*`）：這是支線、主線是誰、分出時共幾輪、工作區（原生 fork 的記憶裡是主線的路徑，說明檔要它改用 worktree）、主線還沒 commit 的檔案（不會帶過來）、規則、使用者的第一個指示。`brief` 模式另外有主線最後一則要求（截到約 1000 字）、對話摘要的位置與上游對話紀錄的位置；**不複製對話紀錄**。CLI 準備好後送一行 `FORK_MESSAGES.brief`，讀回驗證，沒送進去重送一次；`forkMessageKind` 認得這一行，客戶端可以標示成「支線：說明」。
- 工作區：照指派的放法開 `<repo 名>-fork-<id>` worktree 與 `fork/<id>-<標題的英數字>` branch，從主線當下的 `HEAD`（`origin.commit`）開出；不是 git repo 時共用主線的資料夾（`workspace.isolation: 'shared'`）。preview 的 `workspace.path`、`branch` 用 `…` 代表還沒決定的 id；`parentDirtyFiles` 是整個 repo 的未 commit 檔案（相對 repo 根目錄），不是 git repo 時為 `null`。
- 狀態由欄位推出（`forkStatus`）：`closedAt` → `closed`、`failedAt` → `failed`、`startup` 不是 null → `starting`、其他 → `open`。`issue` 是啟動途中要人處理的事（`workspace_trust`、`startup_prompt`、`cli_exited`、`brief_not_delivered`；失敗時是 `launch_failed`），同一個原因只推播一次。`startup` 的四步（工作區 → tmux → 啟動 → 送說明）和指派共用，重啟後接著做；信任提示由後端代答。支線的 session 被刪除 → `closedAt`、`closedReason: 'session_removed'`，worktree 留著。
- `childSessionId` 在回應之前就決定並存檔。支線的 session DTO 多 `fork: { forkId, fromSessionId, fromConversationId, sharedFolder }`（其他 session 是 `null`）；tmux 帶環境變數 `HESTIA_FORK_ID`（恢復重開時也帶），continuity 交接支線的 tmux 時，交接檔附一段「這是支線」。
- 對話多一個開始原因 `startReason: 'fork'`：支線的第一段對話。它的輪次只有分出之後的：Claude 的 fork 會把主線的紀錄（時間戳不變）複製到自己的轉錄檔開頭，後端在綁定時記下「早於支線開始時間的輪數」當 offset，不匯入那些；Codex 的 fork 不複製，offset 是 0。不認得這個值的客戶端當成一般的開始即可。
- `close`：先關閉支線的 tmux（同 `POST /sessions/:id/close`；`force: true` 不等 CLI 退出直接結束；CLI 不退出回 409 `fork_still_running`，`params.reason`：`cli_busy`、`exit_unverified`、`in_transition`）。再看 worktree：branch 已合併進 repo 主 checkout 目前的 `HEAD`、而且沒有未 commit 的改動時，移除 worktree 並 `git branch -d`（完全沒有 commit 的支線 branch 也算已合併）；否則都留著，回 `workspace: 'kept'` 與 `keptReason`（`branch_not_merged`、`workspace_dirty`），這是正常結果。共用資料夾回 `shared`。後端不 merge、不 push、不 `-D`。可以重複呼叫：已收掉的再呼叫一次會重新檢查 worktree。
- 額度：目標帳號剩餘額度低於 20%，或 continuity 記錄它撞上限還沒重置時回 409 `quota_low_confirm`（`params.remaining`、`params.min`、`params.until`），帶 `confirmLowQuota: true` 再送一次就開。
- 推播：啟動失敗、啟動途中要人處理時；連結是 `/session/<主線>?fork=<id>`。
- `hestia conversation show [--upstream | --session <id> [--conversation <cid>]] [--last N | --turns a..b]`：用既有的 `GET /sessions/:id` 與 `GET /sessions/:id/conversations/:conversationId` 讀一段對話，在本機印成 markdown 到 stdout，不寫檔。`--upstream` 先讀 `HESTIA_FORK_ID` → `GET /forks/:id`，只印到分出時的第 N 輪；沒有就讀 `HESTIA_DELEGATION_ID` → `GET /delegations/:id`，印發起的那段對話到 `parentTurnsAtStart` 輪（`null` 時整段）；兩個都沒有就用這個 tmux 的 session 查 `GET /forks?session=`、再查 `GET /delegations?session=`，找 `childSessionId` 是自己的那一筆。`--turns` 比的是 `Turn.index`。`hestia` 指令沒有開支線的子指令。
- 新的錯誤碼：`nothing_to_fork`（409，主線沒有對話或還沒有任何一輪）、`fork_still_running`（409，`params.reason`）。沿用的：`invalid_request`、`not_found`、`launch_profile_unavailable`、`quota_low_confirm`、`login_required`。

## 啟動前的 CLI 檢查與取消啟動：`launch_cancel`

- `POST /sessions/:id/launch` 的選填 `name` 是這段對話的名稱（capability `conversation_name`）：去掉前後空白、最多 200 字，存在對話的 `name`（沒有時是 `null`）；工作階段還沒有自己的名稱（`alias` 是 `null`）時，也成為工作階段的 `alias`。runtime capability 有 `launch_name` 的 CLI 另外自己收到它（目前是 Claude Code：`claude -n`，顯示在 Claude 自己的輸入框與 `/resume` 清單）。沒有 `conversation_name` 的後端只把它交給這種 CLI，其他 CLI 忽略。
- `POST /sessions/:id/launch` 送出指令前，先用這個 tmux 的 `default-shell` 以登入、互動模式在 session 的資料夾裡找啟動方式的執行檔（有路徑的直接看檔案能不能執行）。**確定找不到**時回 409 `launch_cli_not_found`，`params.command` 是執行檔名稱，不進入啟動中；查不出結果（逾時、讀不到 shell）時照舊啟動。continuity 把工作階段交接到另一個啟動方式時，在要求原本的 CLI 退出之前做同樣的檢查；`/clear` 重開的是同一個 CLI，不檢查。
- 裸命令探測合併 tmux server 與 session 的環境，移除 API 登入秘密；自訂 shell/pane 命令或無法辨識 context 時照舊啟動。它不反映既有 shell 後續改動的 export/functions。
- 工作階段 DTO 新增選填欄位 `launchStartedAt`：等待確認中的啟動是什麼時候送出的，沒有時為 `null`。比它舊的後端沒有這個欄位。
- `POST /sessions/:id/launch/cancel`（無本文）：放棄一個還在等待確認的啟動。後端重置 tmux 畫面（結束指令可能已經開起來的程式），工作階段回到啟動前的狀態，不留錯誤；回 200 與工作階段（`session_create_launch` 建立、CLI 還沒確認過的工作階段改成整個丟掉，回 204，見下一節）。沒有等待中的啟動，或啟動要求本身還在送出中時，回 409 `no_launch_to_cancel`；畫面重置失敗時回 503 `pane_reset_failed`，啟動維持等待中。
- 確認、送出與取消共用同一啟動 attempt 的原子所有權；另一個操作已取得所有權時也回 409，不重置 pane。
- 前端：啟動中的面板顯示已等待秒數（依 `launchStartedAt`，沒有時從畫面看到的時候起算）與終端機最後幾行；後端有 `launch_cancel` 時才顯示「取消啟動」。

## 按「啟動」才建立 tmux：`session_create_launch`

- `POST /sessions` 多一個選填的 `launch`：`{ profileId, name?, permissionMode? }`，規則和 `POST /sessions/:id/launch` 一樣（`permissionMode` 只收登入 token，工具 token 帶了回 403 `login_required`，這時什麼都不建立）。後端建立 tmux 與工作階段後在裡面啟動 CLI，回 201 與等待確認中的工作階段。不帶 `launch` 時完全照舊。
- 這樣建立的工作階段在 CLI 確認之前，第一次啟動被拒絕（回那個錯誤，例如 409 `launch_cli_not_found`）、被取消（`POST /sessions/:id/launch/cancel` 回 **204**、沒有本文）、被判定失敗、tmux 不見了、或被刪除時，整個丟掉：tmux 結束、紀錄直接刪除（不進垃圾桶，`GET /sessions/trash` 看不到），專案的編號還是最後發出的那一個時退回；用 `projectName` 新建的專案，沒有資料夾與其他工作階段時一起刪除。`launch_delivery_uncertain`（指令可能已經送到）不丟，照樣回 201 等確認。
- 專案在 CLI 確認後才記住這個資料夾（以前是建立 tmux 時）。
- 丟掉時，那個工作階段的串流（`GET /sessions/:id/events`）送 `{ type: 'deleted', discarded: { reason: 'cancelled' | 'failed', message } }`（`message` 是失敗的原因，取消時是 `null`）；之後 10 分鐘內 `GET /sessions/:id` 回 404 `launch_discarded`（`params.reason`、`params.message`）。清單串流照舊只送 `deleted`。
- CLI 確認之後就是一般的工作階段：之後的啟動、取消、CLI 結束都照舊。

## 工作階段在哪個 checkout：`session_project_root`

工作階段的 `workspace`（`SessionWorkspace`）是 CLI 實際所在的 checkout（從對話紀錄的資料夾讀，CLI 換進 worktree 也跟著換）。有 `session_project_root` 能力的後端另附 `workspace.projectRoot`：Git 相關端點的 `root` 要用哪一條（`GET /repos` 裡的一條），沒有任何一條包含它時是 `null`；這個能力之前存的紀錄沒有這個欄位。前端要讀「這個對話的 repo」時用它，不要自己從 `cwd` 推算。專案能讀的路徑包括專案 repo 的其他 worktree 的同一個子資料夾，不管 worktree 放在哪裡。

## `!` 指令的輸出：`turn_shell_output`

CLI 的紀錄有記下 `!` 指令印出的內容時（Claude Code 的 bash 模式），後端把它放在那一輪上（2026-12-03）。capability `turn_shell_output` 表示後端支援：

- `Turn.user.shellOutput`：`{ stdout, stderr }`，兩個都是字串（沒有內容是空字串）。只在那一輪是 `!` 指令、而且紀錄裡有它的輸出時才有；CLI 不記錄輸出（Agy）或比它舊的後端都沒有這個欄位。沒有結束代碼：Claude Code 沒有記。
- 已經存下的舊回合，後端重新讀紀錄時補上（和補長回覆同一條路）。
- 不認得這個欄位的客戶端照舊只顯示 `!` 指令那一行。

## Hestia 代跑的 `!` 指令：`shell_runs`

有些 CLI 在本機跑 `!` 指令、但不記錄（Agy 1.5.23：紀錄裡沒有，它的模型也看不到輸出）。從 App 送出的這種指令由 Hestia 接下、自己跑，輸出放在對話裡（2026-12-03，`docs/specs/shell-commands.md`）。capability `shell_runs` 表示後端有這個可拔掉的模組：

- `POST /sessions/:id/messages` 的選填欄位 `takeable: true`：客戶端看得懂「被模組接下」的回答。帶了時，後端先把這則送出交給模組；有模組接下就不打進 CLI、這一輪不變，回 202，內容是工作階段加上 `sendTaken: { module, id }`（這個模組：`module` 是 `shell-commands`，`id` 是代跑的 id）。沒帶或沒有模組接時照舊。客戶端只在有 `shell_runs` 時帶它；收到 `sendTaken` 時拿掉剛送出的泡泡。
- 只接這段對話的 CLI 不記錄 `!` 指令時（由 CLI 的轉接宣告，不看 provider）；Claude Code 的照舊打進 CLI，輸出見上一節。
- `GET /shell-commands/:sessionId` → `{ runs: ShellRun[] }`，舊的在前，每段對話留最近 100 筆；沒有這個工作階段 404 `not_found`。
- `GET /shell-commands/events?session=<id>`：即時串流（也在 `stream_mux` 的連線上），每筆變化一個事件 `{ type: 'shell_run', sessionId, run }`；跑的時候最多每 250 毫秒一次。沒給 `session` 400 `invalid_request`，沒有這個工作階段 404。
- `ShellRun`：`id`、`conversationId`、`command`（打的字，不含 `!`）、`startedAt`、`endedAt`（還在跑是 null）、`state`（`running`／`done`／`failed`）、`exitCode`、`signal`（被訊號結束時）、`stdout`、`stderr`（各留前 64 KiB）、`truncated`（有被截斷時才有，`true`）、`error`（`timeout`、`interactive_command`、`spawn_failed`、`cwd_missing`、`account_unavailable`、`busy`、`interrupted` 或 null）。錯誤只有代碼，文字由客戶端決定；之後可能多新的代碼，不認得的當成一般失敗。
- 上限：30 秒（之後整個 process group 結束）、同一個工作階段一次一個。

## 通知的紀錄：`notice_events`

對話裡的通知（等你回應、可能未送達、被收回…）是後端從 CLI 讀到的狀態算出來的。這個可拔掉的內建模組（`notice-log`，2026-12-14，`docs/specs/notice-log.md`）把 App 顯示了哪些通知，和後端當時讀到的狀態記在一起，定時對帳，找出顯示錯的或該出現卻沒出現的通知。紀錄只留在這台主機（14 天）。型別在 `contract/noticeLog.ts`。capability `notice_events` 表示後端有這個模組：

- `POST /notice-events`，body `{ events: NoticeEvent[] }` → `{ accepted }`：App 回報通知在畫面上的變化。只收使用者自己的登入（本機工具 token 回 403 `login_required`）。一批最多 200 筆，多的不收；不合格式或超過上限的單筆略過（不修正），不是這台主機的工作階段的也略過；`accepted` 是收下的筆數。`events` 不是陣列回 400 `invalid_request`。可以一起帶 `catalog`（2026-12-14，選填）：App 的通知目錄，每筆 `{ id, group }`、最多 500 筆，App 每天第一批和目錄改變時帶；主機拿 App 回報的 id 和它比（規則 `notice.unknown-id`）。有一筆不合格（格式、分組、重複的 id）或太多時整份不收，事件照收。
- `NoticeEvent`：`at`（ISO 時間，App 的時鐘）、`noticeId`（通知目錄的 id，例如 `chat.delivery.unconfirmed`，最多 120 字）、`kind`（`shown`／`hidden`／`acted`／`disputed`：使用者按了「這則不對」，主機收到時把那個工作階段前 10 分鐘的紀錄存成一筆發現，規則 `notice.disputed`）、`sessionId`、選填的 `conversationId`、`action`（按了哪個按鈕，`acted` 用，最多 80 字）、`params`（通知顯示的參數，最多 12 個、每個最多 200 字的字串）、`group`（`respond`／`delivery`／`session`／`background`）。
- `GET /notice-log/findings?day=YYYY-MM-DD`（沒給是今天，主機的日期；格式不對回 400 `invalid_request`）→ `{ day, findings, noticeIdsSeen }`：那天對帳找到的問題。每筆 `NoticeFinding` 有 `rule`（找到它的規則，固定的 id：`delivery.false-unconfirmed`、`respond.missing`、`screen.unrecognized`、`notice.flicker`、`notice.unknown-id`、`delivery.false-cancelled`、`notice.disputed`（2026-12-14），之後只會多）、`key`（同一件事只記一次）、`foundAt`、`sessionId`、`facts`（規則自己的數字）、`evidence`（`{ ref, at, excerpt }`：紀錄的哪一行和一小段內容）；`noticeIdsSeen` 是那天 App 回報過的通知 id。主機上的 `hestia notice-log findings [day]` 印出同一份 JSON。每晚的分析（`hestia notice-log analyze`、`report`）只在主機上，沒有 HTTP 路由。
- 相容性：沒有這個 capability 的後端，App 不回報；不認得的 `rule` 客戶端當成一般的問題。不送 `catalog` 的舊版 App：`notice.unknown-id` 不判斷；不認得 `catalog` 的舊後端照舊只讀 `events`。

## 不屬於任何專案的工作階段：`session_inbox`

專案外的資料夾不一定要變成專案才能在那裡開始（2026-12-03，`docs/plans/files-and-start.md` 設計 17）。capability `session_inbox` 表示後端支援：

- `POST /sessions` 的 `projectId` 可以是 `inbox`：工作階段放在收件匣（和不屬於任何專案的工單一樣），資料夾不加進任何專案。可以帶 `launch` 或 `terminal`。編號接在收件匣裡還在的工作階段最大的號碼後面（到 100 再從 1 開始）。
- 沒有這個能力的後端照舊回 404 `project_not_found`；前端這時用資料夾的名稱當專案名稱（加入或建立）。

## 終端機工作階段：`terminal_session`

新工作階段頁的「只開終端機」開的是終端機工作階段：tmux 裡一個 shell，沒有 App 啟動的 CLI，對話頁就是它的終端機畫面，輸入框把指令送進 shell。capability `terminal_session` 表示後端支援；沒有時前端照舊建立普通的 tmux（等著選 CLI）。

- `POST /sessions` 多一個選填的 `terminal: true`：建立終端機工作階段。不能和 `launch` 一起帶（400 `invalid_request`，什麼都不建立）。不帶時完全照舊。
- 工作階段 DTO 多兩個欄位：`kind`（`'conversation' | 'terminal'`，建立時決定；有 `terminal_cli_conversation` 的後端最多改一次，從 `terminal` 變成 `conversation`，見下面）、`terminal`（終端機工作階段是 `{ command }`，pane 前景的程式，tmux 的 `#{pane_current_command}`，例如 `zsh`、`vim`；還不知道或 tmux 已結束時 `command` 是 `null`；對話工作階段是 `null`）。比它舊的後端沒有這兩個欄位，當成 `conversation`。
- `terminal.secret`（2026-11-05 起）：pane 是不是在問密碼。後端讀 pane 的 tty（`#{pane_tty}` 的 `stty -a`），回顯關、整行輸入開（`-echo`、`icanon`，例如 sudo、ssh、`read -s`）才是 `true`；vim、less、shell 自己的提示是 `-icanon`，不算。只在有人看著這個終端機畫面時檢查（每一輪輪詢一次），沒人看時保留上一次的值；tmux 結束後是 `false`。前端在 `true` 時把輸入框換成密碼欄。自己讀按鍵、自己畫遮罩的程式偵測不到。比它舊的後端沒有這個欄位，當成 `false`。
- 終端機工作階段裡不能啟動或恢復 CLI：`POST /sessions/:id/launch` 回 409 `terminal_session_no_cli`。使用者自己在裡面打 `claude`、`codex` 不受限制，它們只出現在終端機畫面裡；對話工作階段的 CLI 結束後退回 shell，仍是對話工作階段。
- 在裡面開的 CLI 變成對話（capability `terminal_cli_conversation`，2026-11-15，ADR 0080）：CLI 的互動畫面持續開著（同一個程序至少 3 秒）、後端從 CLI 自己的紀錄認出它開著的對話（只認確定的，版本要在驗證過的範圍），而且那段對話的紀錄檔有內容時，同一個工作階段（同一個 id、名稱、tmux）變成對話工作階段：`kind` 變成 `conversation`、`terminal` 變成 `null`、`activity` 照 CLI 開著的對話、`conversations` 多一段 `startReason: 'terminal'`（紀錄裡已經有的各輪帶進來）。只往這個方向，不會變回終端機。`claude --version`、`claude -p` 這類一下就結束、沒有互動畫面的不轉。轉不成時維持終端機，工作階段事件記 `terminal_cli_conversation_failed`。沒有這個能力的後端不轉；不認得 `startReason: 'terminal'` 的客戶端當成一般的開始。
- 轉成的對話重新啟動以取得完整狀態（capability `terminal_cli_restart`，2026-11-16）：使用者自己開的 CLI 沒有 Hestia 的 hook。工作階段 DTO 多一個 `restartForFullState`：這段對話是 `startReason: 'terminal'`、CLI 還開著、這個 CLI 有 Hestia 加的 hook（現在只有 Claude Code）、而且 hook 還沒為這段對話寫過任何東西時是 `true`，其他都是 `false`；比它舊的後端沒有，當成 `false`。`POST /sessions/:id/restart-cli`（沒有本文）在 CLI 閒著時用它驗證過的方式結束它，再在同一個 tmux 用 Hestia 的方式（帶啟動設定）接回同一段對話，和切換對話同一條路（回 202，`conversationSwitch.targetConversationId` 是正在跑的那一段）；正在回覆、等權限或問題、背景還有工作時 409 `cli_busy`；不是上面那種對話 409 `restart_not_offered`。CLI 自己結束後的「繼續」（`/conversations/:id/resume`、`/recover`）本來就帶 Hestia 的啟動設定。
- 認不出時手動變成對話（capability `terminal_cli_manual`，2026-11-16）：`terminal.cliUnresolved` 是 `true` 時，前景的 CLI 已經開始對話，但後端認不出是哪一段（只有候選或沒有；CLI 自己的紀錄說還沒送出任何東西時不算），所以不會自己轉；比它舊的後端沒有，當成 `false`。`GET /sessions/:id/terminal/conversations` 回 `{ runtimeId, conversations: [{ providerSessionId, title, lastUserMessage, updatedAt }], notStarted }`（新的在前；`notStarted` 是 CLI 還沒送出任何東西，清單裡只有舊的）。`POST /sessions/:id/terminal/become-conversation`（`{ providerSessionId }`）重新查一次，選的要在清單裡、紀錄檔有內容，照自動轉換同一條路轉，回 200 與工作階段；前景不是能接回的 CLI 409 `terminal_no_cli`，不在清單裡 409 `terminal_conversation_unknown`，還沒有內容 409 `terminal_conversation_empty`，寫入失敗 500 `terminal_cli_conversation_failed`（都維持終端機）；不是終端機工作階段 409 `not_terminal_session`，tmux 已結束 410 `session_dead`。
- `POST /sessions/:id/terminal/input`：送進終端機工作階段的 shell。本文二選一（多的欄位不收）：
  - `{ text, enter? }`：`text` 1～20000 字，不能有 NUL；`\r\n`、`\r` 換成 `\n`，結尾的換行拿掉。一行用 `send-keys -l` 打進去；多行或超過 8 KB 用 `paste-buffer -p` 當成一次貼上（程式要求 bracketed paste 時整段等 Enter，像 zsh、bash 5.1+；沒有時每行像打字一樣執行，像 bash 3.2）。`enter` 省略或 `true` 時之後按 Enter。
  - `{ key }`：`Enter`、`Tab`、`Escape`、`Up`、`Down`、`Left`、`Right`、`C-c`（tmux 的按鍵名稱），或 `q`（字母本身）。
  - 成功回 204。本文不對回 400 `invalid_request`；沒有這個工作階段 404 `not_found`；不是終端機工作階段（包含 CLI 已結束的對話工作階段）409 `not_terminal_session`：對話的 CLI 走 `/messages`、`/respond`，那裡會追蹤送出的內容有沒有出現在對話紀錄裡；tmux 已結束 410 `session_dead`；tmux 拒絕 410 `pane_gone`。
  - 送進去的內容不留存、不寫進紀錄（sudo 的密碼也從這裡打）：工作階段事件只記一行文字的字數，按鍵不記。
- 畫面照舊從 `GET /sessions/:id/pane/stream` 來（一般 shell 有 tmux 自己的歷史，用「歷史行數」設定的 `lines`）；送出後後端會提早擷取一次，不用等下一個 0.7 秒。

## 工作階段怎麼結束：`session_end`

工作階段的 tmux 結束時，後端記下為什麼，並依工作階段的種類決定接下來怎麼處理。capability `session_end` 表示後端支援。

- 工作階段 DTO 多一個欄位 `endedBy`：`'exit'`（只有這個工作階段結束，tmux server 還在：裡面的 shell 自己結束，例如使用者打了 `exit`；從外面用名字 `kill-session` 也是這樣，tmux 分不出兩者）、`'lost'`（tmux server 本身不見了：重開機、`kill-server`、當掉）、`'app'`（App 的關閉 tmux 或刪除）。tmux 還在時是 `null`；在這個欄位之前就結束的也是 `null`。比它舊的後端沒有這個欄位。兩者都當成不知道。
- 後端自己的 tmux server（`-L`）在最後一個工作階段結束後不會跟著結束（`exit-empty off`，建立工作階段時設定），所以 server 不見一定是被結束或遺失，不會是裡面的 shell 自己結束。使用者預設 server 上的舊工作階段不動它的設定，最後一個結束時會是 `'lost'`。
- 結束之後：**終端機工作階段 `endedBy: 'exit'` 自動移到垃圾桶**（和刪除一樣，可以還原）；工作階段的串流與清單串流的 `deleted` 帶 `trashed: { endedBy }`（任何移到垃圾桶的刪除都帶，`endedBy` 是那時記下的原因），讓 App 提示並提供復原。其他情況都保留、列為已結束：對話工作階段有它的對話紀錄；終端機工作階段意外結束（`'lost'` 或不知道）由使用者決定重新開啟或刪除；App 自己的關閉本來就要保留。草稿的工作階段（`session_create_launch`，CLI 還沒確認）怎麼結束都照舊丟掉。
- `POST /sessions/:id/terminal/reopen`：已結束的終端機工作階段在同一個資料夾開一個新的 shell，同一筆紀錄（不啟動 CLI）。沒有本文。成功回 200 與工作階段（`activity` 是 `not_started`、`endedBy` 是 `null`）。沒有這個工作階段 404 `not_found`；不是終端機工作階段 409 `not_terminal_session`（對話工作階段用 `/recover`）；tmux 還在 409 `terminal_not_ended`；資料夾不見了 409 `recovery_cwd_missing`；tmux 開不起來 409 `recovery_tmux_failed`；同時被刪除或改變 409 `recovery_state_changed`。從垃圾桶還原的終端機工作階段（已結束）也可以這樣重新開啟。
- 工作階段事件（`session-events.jsonl`）的 `tmux_gone` 多記 `endedBy`；自動移到垃圾桶記成 `trash`（`source: 'reconcile'`），重新開啟記成 `terminal_reopen`。

## 被指派的工作階段記得指派：`delegation_origin`

- 工作階段 DTO 新增選填欄位 `delegation`：被指派的工作階段是 `{ delegationId, fromSessionId, fromConversationId }`（做的是哪一件指派、從哪個工作階段與對話發起；發起端已經不知道時為 `null`），其他工作階段是 `null`。比 `delegation_origin` 舊的後端沒有這個欄位。
- 指派建立被指派的工作階段時寫入，之後不變。後端啟動時，把在這之前建立、還沒有這個欄位的被指派工作階段從指派紀錄補上（只補欄位、不刪任何東西，可以重複執行）。
- 客戶端用它畫出工作階段之間的關係（側邊欄、被指派那一側的來源提示）。沒有這個 capability 的後端，改用 `GET /delegations?session=` 裡 `childSessionId` 是自己的那一筆。

## 一輪的過程：`turn_process`

一輪的文字分成回覆與過程中的話，加上工具、思考與細節，都是**請求時從 CLI 自己的紀錄讀**，不存進 Hestia 的對話備份（`contract/process.ts`）。

- `GET /sessions/:id/conversations/:cid` 的 `turns` 是 `PublicTurn`（`Turn` 加選填的 `process`）。只有最近 50 輪帶 `process`：
  - `{ status: 'available', open, parts, counts }`：`parts` 是 `{ kind: 'reply' | 'progress', text, at }`，依序以空行串起來**等於**這輪的 `assistant.text`（去掉舊的中斷標記）；`open` 表示這輪還在進行。`counts` 是 `read`／`edit`（檔案數）、`run`／`search`／`web`／`agent`／`other`（次數）、`failed`、`runFailed`、`thinking`。
  - `{ status: 'transcript_missing' }`：CLI 的紀錄已經不在（Claude 預設保留 30 天）；`'unmatched'`：存檔的這一輪在紀錄裡找不到；`'unavailable'`：存檔的文字和紀錄不同，或這段對話沒有綁定的紀錄；`'unsupported'`：這個 CLI 的紀錄不這樣讀（Agy）。都照原本整段顯示。
  - 沒有這個欄位（舊後端，或較早的輪）就照原本整段顯示。
- `GET /sessions/:id/conversations/:cid/turns/:index/process` → `{ provider, process, items }`：`items` 是 `{ id, kind, label, at, status: 'ok' | 'error' | 'running', hasDetail, afterPart }`。`:index` 可以是 `open`：最新一則使用者訊息起（還沒成為一輪也算），這時 `parts` 一律是空的。
- `GET …/turns/:index/process/items/:itemId` → `{ input?, output?, diff?, thinking?: string | null, exitCode?, truncated, originalBytes? }`；每個欄位最多 256 KiB。`itemId` 只和這一輪的項目比對。
- `GET …/turns/:index/git` → `{ since, until, repos: [{ root, projectRoot, commits: [{ sha, subject, committedAt, files: [{ path, status }] }], truncated, uncommitted }] }`：這一輪起訖時間內的 commit（最多 50 個），範圍內其他工作階段的 commit 也會列入。
- Subagent：`GET /sessions/:id/subagents/:agentId` 多回 `turns`（同上的形狀），另有 `…/subagents/:agentId/turns/:index/process` 與 `…/items/:itemId`。
- 清單、細節、git 都只收登入 token；工具 token 回 403 `login_required`（輸出與 diff 可能含金鑰）。對話詳情裡的 brief 兩種 token 都可以。
- 新的錯誤碼：`turn_not_found`（404）、`transcript_missing`（410）、`process_unsupported`（409）、`process_item_not_found`（404）。

### 過程細節的圖片：`process_images`

- 細節多一個選填的 `images: { index, source: 'result' | 'file', name: string | null }[]`：這個項目讓 CLI 看到的圖片。`result` 是工具結果本身帶的圖（Claude 的 `tool_result` 裡的 base64 圖片，例如用 Read 讀圖），`file` 是工具看的檔案（Codex 的 `view_image`），`name` 是檔名。沒有圖片就沒有這個欄位。
- `GET …/turns/:index/process/items/:itemId/images/:image`（`:image` 是 `index`）回圖片本身，subagent 也有對應的 `…/subagents/:agentId/turns/:index/process/items/:itemId/images/:image`。只收登入 token，用 blob 讀，不要放進網址。回應帶 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`、`Cache-Control: private, no-store`。
- 只看檔案內容判斷格式：只送 PNG、JPEG、GIF、WebP（SVG 不送），最大 15 MB。`file` 是原始紀錄寫的位置，可以在專案外，但絕不接受請求指定的路徑；敏感檔案（`.ssh`、金鑰、`.env` 等）與後端自己的資料夾一律拒絕；只讀一般檔案（資料夾、裝置檔回 404），打開後確認還是同一個檔案。
- 錯誤：`process_image_not_found`（404：沒有這張、檔案已不存在、不是一般檔案）、`path_sensitive`（403）、`unsupported_media`（415 不是可顯示的圖片；413 太大）。

## 原始紀錄保留天數：`transcript_retention`

- `GET /transcript-retention` → `{ defaultDays: 30, minDays: 1, maxDays: 3650, accounts: [{ id, name, source, file, state: 'ok' | 'unreadable', days }] }`：各 Claude 帳號（原生與其他帳號來源的）設定檔 `settings.json` 的 `cleanupPeriodDays`（`days: null` 是沒設定，套用 Claude Code 的預設）。
- `PUT /transcript-retention/claude/:accountId { days, expectedDays }`：寫入那個帳號的設定檔。`days` 是 1–3650 的整數（0 會讓 Claude Code 驗證失敗，不收）；`expectedDays` 是使用者看到的值，和目前不同 → 409 `retention_changed`；設定檔不是 JSON 物件 → 409 `retention_file_unreadable`。只改這一個鍵，其他設定、檔案權限、縮排與結尾換行照舊；寫暫存檔再 rename，rename 前原檔變了就放棄（`retention_changed`）。
- 兩個端點都只收登入 token。客戶端只在使用者確認後送 `PUT`。

## 對話裡的檔案連結：`session_files`

回覆裡提到的本機檔案路徑，在 App 裡變成可以開啟的唯讀檢視（`contract/session-files.ts`）。只在顯示時判斷，不改存下來的對話。三個端點都只收登入 token；工具 token 回 403 `login_required`。工作階段不存在回 404 `not_found`。

| 端點 | 輸入 | 回傳 |
|---|---|---|
| `POST /api/sessions/:id/file-refs` | `{ paths: string[] }`，最多 50 個、每個最多 1024 字元（超過回 400 `invalid_request`） | `FileRefsResponse`：`{ refs: [{ input, status, root?, path?, relative?, line?, col?, size?, kind?, repoRoot? }] }`，每個不同的 `input` 一筆。只 stat，**不含任何內容** |
| `GET /api/sessions/:id/files` | `path` | `SessionFileContent`：`RepoFileContent`（同 `repo/file` 的 1 MiB 與二進位判斷）加 `root`、`relative`、`absolute`、`repoRoot` |
| `GET /api/sessions/:id/files/raw` | `path` | 圖片本身（png、jpeg、gif、webp、avif、bmp、ico），最多 10 MB |

- 允許的資料夾（allowed roots）：工作階段的 `cwd`、專案的每個路徑、專案的指派與支線還存在的 worktree（`/repos` 帶 `spawn` 的那些），這個工作階段自己是指派或支線時它 worktree 的最上層，以及上面這些資料夾所在 repo 的其他 worktree（`git worktree list`，例如 CLI 自己用 `git worktree add` 開的；只給絕對路徑用，相對路徑不會解析到這裡，`repoRoot: false`）。都取 realpath、去掉重複；後端自己的狀態資料夾與被拒絕的路徑不算。專案路徑與指派／支線的 worktree 是 `repoRoot: true`（Git 檢視能開，客戶端可以用 `root` 與 `relative` 交給 `repo/*`）。
- 輸入：可以帶 `:12`、`:12:3`、`#L12`、`#L12-L20`（回在 `line`／`col`），`file://` URL 會解碼成路徑；`~/` 開頭與其他 URL 一律 `outside`。絕對路徑歸給包含它的最深一個 root；相對路徑依序試 `cwd`、主要路徑、其他 root，第一個存在的為準。
- 每個路徑都經過 `repo/*` 同一道檢查（realpath、往外的 symlink、`..`、`.git`、後端狀態資料夾）再加上敏感檔案規則。
- `status`：`file`（root 底下的一般檔案，客戶端只把這種做成連結）、`outside`（不在任何允許的資料夾裡，或經由 symlink 往外）、`missing`、`not_file`（資料夾等）、`blocked`（敏感檔案或後端狀態資料夾，**在看磁碟之前**就決定，不回 `root`／`path`）。`kind`：`image`（`files/raw` 能給的圖片）、`binary_or_large`（已知的二進位副檔名或超過 1 MiB）、`text`（其他；讀了才知道是不是二進位）。
- 有 `host_files` 時（2026-11-12 起）：不在任何允許資料夾裡的絕對路徑，再依「主機的檔案」的規則判斷（擋的清單、敏感檔、「允許查看專案以外的檔案」）：讀得到的一般檔案回 `file`，但沒有 `root`／`relative`，客戶端用 `host-files/content`／`raw` 讀；被擋的回 `blocked`；不存在、不是檔案回 `missing`／`not_file`；設定關掉、系統不讓讀、在其他磁碟上或還沒回答 macOS 詢問的資料夾裡，照舊 `outside`。不開檔、不觸發系統詢問。
- `files` 與 `files/raw` 在讀的當下重新檢查一次：開檔後再比對 realpath、敏感規則與 inode，避免檢查與讀取之間被換成 symlink。
- `files/raw` 只給圖片：SVG、HTML 與文字回 415 `unsupported_media`；超過 10 MB 回 413 `unsupported_media`。回應帶 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`、`Content-Disposition: inline`、`Cache-Control: private, no-store`。客戶端以登入 token 取回成 blob、用 object URL 顯示，不把 token 放進網址。
- 錯誤碼：`path_outside_project`（403，不在允許的資料夾裡）、`path_sensitive`（403，新）、`path_not_found`（404，不存在或不是檔案）、`unsupported_media`（415／413，新）、`login_required`、`invalid_request`。

### 敏感檔案

可能含有機密的檔案（共用套件 `@maderaojen/fs-guard` 的 `isSensitivePath`，不分大小寫）：檔名 `.env`、`.env.*`（`.env.example`／`.sample`／`.template`／`.dist` 除外）、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.p8`、`*.jks`、`*.keystore`、`*.ppk`、`*.kdbx`、`id_rsa*`、`id_dsa*`、`id_ecdsa*`、`id_ed25519*`、`credentials`、`credentials.*`、`.credentials.json`、`*.credentials.json`、`service-account*.json`、`.netrc`、`.git-credentials`、`.npmrc`、`.pypirc`、`.htpasswd`、`secrets.*`、`*.secret`、`*.secrets`；路徑中有 `.git`、`.ssh`、`.gnupg`、`.aws`、`.kube`、`.docker`、`.codex/auth.json`、`.config/gh` 的任何一段。寫出來的路徑與它的 realpath 都檢查。對話的檔案連結回 `blocked`／`path_sensitive`，`repo/*` 見上面「專案的檔案與 Git」。這是第二道防線，資料夾的範圍才是主要的界線。比對時兩邊都先轉成 Unicode NFC 再轉小寫（fs-guard 0.2.0 起）。

## 主機的檔案：`host_files`

整台主機上登入的使用者讀得到的檔案，唯讀（可選的內建功能，`contract/hostFiles.ts`）：一個資料夾的一層、一個檔案的文字、一張圖片的位元組。**只收登入 token**：沒有 token 回 401 `not_authenticated`，本機工具 token（`hestia` 指令與 tmux 裡的 CLI 拿的）回 403 `login_required`。token 只認 `Authorization: Bearer`，不收 cookie 或網址參數。所有回應帶 `Cache-Control: private, no-store`。

| 端點 | 輸入 | 回傳 |
|---|---|---|
| `GET /api/host-files/list` | `path` | `HostFileListing`：`{ path, parent, entries, truncated? }`。`entries` 是這一層的資料夾、一般檔案與 symlink（socket、FIFO、裝置不列），資料夾在前、依名稱：`{ name, path, type: 'dir' \| 'file' \| 'symlink', size?, modifiedAt?, target?, blocked?, sensitive?, lockable? }`。`target` 是 symlink 指向的種類（`dir`、`file`、`broken`、`blocked`，超過一次 200 個之後是 `unknown`），不回傳指向的路徑。最多 3000 項（`truncated: 'limit'`，讀到的前 3000 項）、5 秒（`truncated: 'timeout'`） |
| `GET /api/host-files/content` | `path` | `HostFileContent`：`RepoFileContent`（`path`、`rev: null`、`size`、`binary`、`tooLarge`、`text`；1 MiB 與二進位判斷和 `repo/file` 相同）加 `absolute` |
| `GET /api/host-files/raw` | `path` | 圖片本身（png、jpeg、gif、webp、avif、bmp、ico，`Content-Type` 由副檔名決定），最多 20 MiB |
| `GET /api/host-files/places` | — | `HostFilePlaces`：`{ home, places }`，`places` 是 `{ kind: 'home' \| 'downloads' \| 'volume', path, name }`：家目錄、有的話它的 `Downloads`、這台主機掛載其他磁碟處（macOS `/Volumes`；Linux `/media/<使用者>`、`/run/media/<使用者>`、`/mnt`）的每個資料夾（不含 symlink 與隱藏的，最多 20 個）。只有名稱與路徑；和 `list` 共用每分鐘的次數 |
| `GET /api/host-files/download?path=`、`GET /api/host-files/archive?path=` | — | 能力 `host_files_download`（2026-11-10）。`download`：任何一個檔案，`application/octet-stream`、`attachment`；擋的、可能含密碼的（名稱，或開頭像私鑰）、不是檔案的照 `content` 拒絕；上限 512 MiB（`path_too_large`）。`archive`：一個資料夾打包成 `<名稱>.zip`（`application/zip`），裡面是它底下的資料夾與檔案，不含擋的、可能含密碼的、symlink；在 git 工作目錄裡只放 git 會列的（不含被忽略的與 `.git`），不在的話不含 `.git`、`node_modules`；最多 20,000 個檔案、512 MiB，超過時在送出任何位元組前回 `path_too_large`。標頭 `X-Hestia-Archive-Files`、`X-Hestia-Archive-Skipped` 是放進去的、略過的數目。兩個都和 `content`、`raw` 共用次數與同時讀取的位置 |
| `POST /api/host-files/folders` | `HostFolderCreate`：`{ parent, name }` | 能力 `host_files_mkdir`（2026-11-13），這組唯一的寫入：在 `parent` 裡建一個空的資料夾 `name`（一層，不是路徑），回 201 `HostFolderCreated`：`{ path, name }`。`name` 照 `hostFolderNameProblem`：不能是空的、`.`、`..`，不能有 `/` 或控制字元，UTF-8 最多 255 位元組（客戶端先去掉前後空白），不合回 400 `invalid_request`。`parent` 照 `list` 的同一套檢查（擋的清單、敏感的資料夾如專案的 `.git`），新的路徑也不能落在擋的清單或像敏感檔的名字（例如家目錄的 `.ssh`）；已經有同名的資料夾或檔案回 409 `path_exists`（新）。不受「允許查看專案以外的檔案」限制（空資料夾不透露任何內容，也是建新專案的第一步）。每個登入每分鐘 30 次，另外計；和讀取共用同時進行的位置 |
| `GET`、`PUT /api/host-files/settings` | `PUT`：`{ outsideProjects: boolean }` | `HostFilesSettings`：`{ outsideProjects }`，主機設定「允許查看專案以外的檔案」，預設 `true` |
| `GET /api/host-files/stats` | — | `HostFilesStats`：`{ since, reads: { list, content, raw, download?, folders? }, blocked: { <原因>: 次數 } }`，從後端啟動以來，不含路徑 |

- **路徑**：一個絕對路徑（帶兩次、相對路徑、`~`、`file://`、NUL、`.` 或 `..` 或空的一段、超過 4096 位元組或一段超過 255 位元組都回 400 `invalid_request`，不幫忙化簡）；結尾的 `/` 去掉。
- **讀不到的**分三級：**永遠擋**（後端自己的狀態資料夾與 madera 的設定資料夾、後端的 `.env`、`/dev`，Linux 另有 `/proc`、`/sys`）；**上鎖**（`~/.ssh`、`~/.gnupg`、雲端與套件庫的認證、CLI 的登入檔、瀏覽器、密碼管理器、macOS 的鑰匙圈、訊息與郵件，以及上面「敏感檔案」的規則）；**一般**（其他）。前兩級平常讀不到：`list` 照樣列出名字，帶 `blocked: true`（清單裡的）或 `sensitive: true`（敏感檔案，只給大小），上鎖的另帶 `lockable: true`；讀它們回 403 `path_forbidden`（`params.reason: 'denied'`，上鎖的 `params.lockable: 'true'`）或 403 `path_sensitive`（`params.lockable: 'true'`）。上鎖的可以經後端驗證解開，見下面的 `host_files_unlock`。
- **比對**：寫出來的路徑與 realpath 都比，兩邊先轉成 Unicode NFC 再轉小寫（macOS 的磁碟通常不分大小寫）；再比裝置號與 inode，從檔案自己往上每一層，所以 macOS 的 `/System/Volumes/Data/…`、Linux 的 bind mount、被擋檔案的 hard link 都擋得住。開檔用 `O_NOFOLLOW | O_NONBLOCK`，開檔後 `fstat` 確認是一般檔案，再確認 realpath 與 inode 沒變（不同回 403 `path_forbidden`，`reason: 'changed'`）。文字的前 8 KB 像私鑰（`-----BEGIN … PRIVATE KEY-----`、`openssh-key-v1`）也回 `path_sensitive`。
- **主機設定關掉時**，三個讀取端點只讀專案的路徑、它們的指派與支線 worktree、還活著的工作階段的允許資料夾（同 `session_files`），其他回 403 `path_forbidden`（`reason: 'outside_projects'`）。設定檔壞掉當成關。從關改成開時，App 會先要求再次確認身分（介面的限制；伺服器只認登入 token）。
- **`raw`** 只送白名單的圖片：SVG、HTML、XML 與其他副檔名回 415 `unsupported_media`（用 `content` 看原始碼），超過 20 MiB 回 413 `path_too_large`（`params.limit: '20 MiB'`、`params.size`）。回應帶 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`。客戶端以登入 token 取回成 blob。
- **上限**：每個登入每分鐘 `list` 120 次、`content` 加 `raw` 120 次，超過回 429 `rate_limited`（`params.retryAfter` 秒數，並帶 `Retry-After`）；同時進行的讀取每個登入 2 個、整個後端 4 個，等 2 秒還沒輪到也回 429。`content` 5 秒、`raw` 15 秒逾時回 504 `path_read_timeout`。
- **其他錯誤碼**：`path_not_found`（404，不存在、中間一段不是資料夾）、`path_not_a_file`（400，新，`content`／`raw` 的不是一般檔案）、`path_not_a_directory`（400，`list` 的不是資料夾）、`path_forbidden`（403，`reason: 'os_denied'`：系統不讓讀）、`path_permission_pending`（503，macOS 正在詢問，`params.folder`）。`path_forbidden` 的 `reason` 是新的；`/fs` 回的沒有 `reason`，當成 `os_denied`。
- **取代的端點**：有 `host_files` 的客戶端讀「現在的檔案」一律用這組；`repo/tree`、不帶 `rev` 的 `repo/file`、`sessions/:id/files`、`sessions/:id/files/raw` 已被 `host_files` 取代，仍保留給舊的 App（它們也用同一份擴充後的擋的清單）。帶 `rev` 的 `repo/file`、`repo/diff`、`log`、`commit` 不在取代之列。所有頻道的 App 都至少經過兩個有 `host_files` 的正式版之後才移除舊端點。

### 解開上鎖的：`host_files_unlock`

2026-11-13 起（`contract/hostFileUnlock.ts`）。使用者再確認一次身分，後端就讓這次登入在幾分鐘內讀一個上鎖的路徑。確認的方式有三種，都由後端驗證：網頁用**通行金鑰**（WebAuthn），iPhone／Android App 用**裝置金鑰**（Secure Enclave／Android Keystore 裡不能匯出的 P-256 金鑰，用 Face ID／指紋解開後簽後端的挑戰），任何地方都可以用**主機的登入密碼**。端點都在 `/api/host-files/unlock` 底下，和讀取端點一樣只收登入 token（本機工具 token 回 403 `login_required`），回應帶 `Cache-Control: private, no-store`。二進位的欄位是 base64url。

| 端點 | 輸入 | 回傳 |
|---|---|---|
| `GET /api/host-files/unlock` | — | `HostFileUnlockState`：`{ minutes, minuteChoices, keys, grants, recent }`：解開多久（分鐘）、可選的分鐘數（1、5、15）、設定過的金鑰（`{ id, kind: 'passkey' \| 'device', name, createdAt, lastUsedAt, mine, credentialId? }`）、現在解開的（`{ id, path, kind: 'file' \| 'dir', expiresAt, method, device, mine }`）、最近 200 筆紀錄（`{ at, event, path, method, device }`，`event` 是 `unlocked`、`failed`、`relocked`、`key_added`、`key_removed`，新的在前） |
| `PUT /api/host-files/unlock/settings` | `{ minutes }` | `{ minutes }` |
| `POST /api/host-files/unlock/challenge` | `{ purpose: 'unlock', path }` 或 `{ purpose: 'register' }` | `{ challenge, expiresAt, kind?, keys }`：挑戰 2 分鐘內有效、只能用一次；`kind` 是要解的是檔案還是資料夾；`keys` 是設定過的金鑰（`id`、`kind`、`credentialId`）。路徑沒有上鎖回 409 `unlock_not_needed`；永遠擋的回 403 `path_forbidden`（沒有 `lockable`） |
| `POST /api/host-files/unlock/keys` | 通行金鑰：`{ kind: 'passkey', challenge, password, credentialId, publicKey, algorithm, clientDataJSON }`；裝置金鑰：`{ kind: 'device', challenge, password, publicKey, signature }` | 201 新的金鑰。要主機的登入密碼。`publicKey` 是 SPKI DER；`algorithm` 是 COSE 的 -7、-257 或 -8；裝置金鑰的 `signature` 是它對 `hestia-unlock:v1:<challenge>`（UTF-8）的 ECDSA P-256／SHA-256 簽章（DER） |
| `DELETE /api/host-files/unlock/keys/:id` | — | 204 |
| `POST /api/host-files/unlock` | 通行金鑰：`{ method: 'passkey', challenge, credentialId, authenticatorData, clientDataJSON, signature }`；裝置金鑰：`{ method: 'device', challenge, keyId, signature }`；密碼：`{ method: 'password', challenge, password }` | 解鎖許可 `{ id, path, kind, expiresAt, method, device, mine }` |
| `DELETE /api/host-files/unlock/grants/:id`、`DELETE /api/host-files/unlock/grants` | — | 204，馬上再鎖 |

- **許可的範圍**：這次登入、一個路徑（realpath 與裝置號＋inode）、到 `expiresAt`；後端重啟就沒了。檔案的許可讓 `content`、`raw`、`download` 讀它；資料夾的許可只讓 `list` 列它這一層，裡面上鎖的還是一個一個解。`archive` 不看許可。開檔後的 inode 和許可的不同（檔案被換掉）時當成沒有許可，照舊回 `path_forbidden`／`path_sensitive`（`lockable: 'true'`）。永遠擋的一級永遠不能解。
- **通行金鑰**的驗證：`clientDataJSON` 的 `type`（註冊 `webauthn.create`、解鎖 `webauthn.get`）、`challenge` 與註冊時的 `origin`；`authenticatorData` 的 RP ID 雜湊（註冊時 origin 的主機名稱）、UP 與 UV 旗標；簽章對 `authenticatorData ‖ SHA-256(clientDataJSON)`；簽章計數不是 0 時要比上次大。
- **錯誤碼**（新）：`unlock_not_needed`（409）、`unlock_challenge_invalid`（400，挑戰不存在、過期、用過、用途不合或是別的登入的）、`unlock_failed`（403，`params.reason`：`password`、`signature`、`key_unknown`）。同一個登入 15 分鐘內失敗 5 次之後回 429 `rate_limited`（`params.retryAfter`）；每分鐘最多 20 個挑戰。密碼錯也算進登入頁的鎖定。

## 輸入框的附件：`composer_attachments`

輸入框可以附加任何檔案與長的貼上文字（`contract/attachments.ts`、`contract/sessions.ts` 的 `UserMessage`）。沒有這個能力的後端只收圖片、`promptText` 是舊文案，客戶端照舊處理。

- `POST /api/sessions/:id/uploads` 收任何檔案，最大 `UPLOAD_MAX_BYTES`（90 MB，留在 Cloudflare tunnel 的 100 MB 請求上限之內）；超過回 400 `upload_too_large`。圖片（png、jpeg、webp、heic、heif）和以前一樣是 `kind: 'image'`、id `<工作階段>/<uuid><副檔名>`。其他檔案是 `kind: 'file'`，id `<工作階段>/<uuid>/<檔名>`，帶 `name`：原檔名只留各種文字的字母與數字、`.`、`-`、`_`，其他字元換成 `_`，不以 `.` 開頭，最多 120 字（保留副檔名）。
- `GET /api/sessions/:id/uploads/:folder/:name` 一律以下載提供檔案：`Content-Type: application/octet-stream`、`Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`，不論內容是什麼都不在瀏覽器裡直接打開。和圖片一樣接受 `?media=`。
- `promptText` 只有檔案在主機上的路徑，不再加「請看這張圖片：」。CLI 自己會讀那個路徑。
- 訊息裡的附件從文字辨識，兩種都認：`UPLOADS_DIR` 底下的路徑（圖片與檔案），以及舊文案後面的圖片路徑（不管 `UPLOADS_DIR` 當時在哪裡）。檔案的附件也帶 `name`。不認得的 `kind` 由客戶端當成檔案顯示。
- `POST /api/sessions/:id/messages` 可以帶 `pastes: [{ start, end }]`（最多 100 個），說明 `text` 裡哪幾段是貼上的整段文字。對話記住每段的開頭 32 字、長度與雜湊（不存文字本身），最近 200 段。送出的 turn，訊息裡找得到這些段落時帶 `pastes: [{ start, end }]`，客戶端可以把每段顯示成一張卡片。CLI 記下來的文字和送出的不同時找不到，照一般文字顯示。

## 終端機畫面的歷史（全螢幕的 CLI）

ADR 0055 決策 3：Claude Code 這類全螢幕的 CLI（alternate screen）tmux 沒有歷史。後端在 CLI 閒置時用它自己的 PageUp 逐頁翻、每頁擷取、接起來，再讓它回到最底；終端機畫面拿到的是一段可以原生捲動的文字（歷史＋即時畫面）。capability `pane_history` 表示後端支援；沒有時（舊後端）客戶端只顯示即時畫面。

- `POST /sessions/:id/pane/history`，本文 `{ lines: number }`（1～2000，客戶端的「歷史行數」設定）：收集至少這麼多行，或到最頂。成功回 200 `{ lines, complete, pages, ms }`（收到幾行、是否到頂、翻了幾頁、花了多久）；歷史本身不在回應裡，由串流送。只在 CLI 停在輸入框、沒有在工作、沒有等待中的提問或確認、沒有被別人從自己的終端機捲上去時才翻：否則 409 `pane_history_unavailable`，`params.reason` 是 `busy`（工作中，或畫面是選單、提問）、`scrolled_back`（別人捲上去了，不動它）、`unsupported`（這個 CLI 沒有驗證過的翻頁方式，或不在全螢幕畫面）。沒有執行中的 CLI 回 409 `no_running_cli`；讀不到 pane 回 410 `pane_gone`；`lines` 不對回 400 `invalid_request`。同一個 pane 同時只有一次收集，第二個請求拿到第一個的結果。翻頁時不論成功或出錯都會送 Ctrl+End 回到最底。
- `GET /sessions/:id/pane/stream` 的每個畫面多 `alternate`（pane 在全螢幕畫面，tmux 的 `#{alternate_on}`）；可以收集歷史的 CLI 再多 `cliHistory: { lines, complete, ready, lost }`，這時 `content` 的前 `lines` 行是歷史（最多 `lines` 參數那麼多），後面接即時畫面。`complete`：歷史到 CLI 的最頂；`ready`：現在可以收集（CLI 閒置在輸入框）；`lost`：新內容一次超過一個畫面或畫面被清掉，歷史接不上而被丟掉，值得再收集一次。新內容把列推出畫面頂端時，後端把那些列接到歷史後面（只比對畫面頂端，回覆中下方重畫的區塊不影響）。最後一個終端機畫面關掉時歷史就丟掉，下次打開再收集。
- `GET /sessions/:id/pane/stream?status=1`：串流也說它擷取得慢不慢（`contract/terminal.ts` 的 `PaneStreamStatus`）。擷取超過 3 秒、或主機沒辦法執行 tmux 但 pane 還在時，送一次 `{ status: 'waiting', code, ageMs }`（`code`：`pane_capture_slow` 擷取太慢、`pane_capture_failed` 擷取失敗；`ageMs`：距離上一次擷取成功多久，還沒有就是 `null`）；之後第一次擷取成功時送 `{ status: 'live' }`，畫面有變再送畫面。沒帶 `status=1` 的客戶端收不到這兩種事件；舊後端不認得這個參數，什麼都不送。同一個畫面一次只擷取一個，超過 15 秒沒回來就放棄、下一拍再試。只有 tmux 說工作階段不在了才送 `{ error }` 並停止（以前任何一次擷取失敗都算）。
- 收集期間串流暫停擷取這個 pane（結束時馬上送一次），讀畫面的判讀（切換模型、結束 CLI、送出前的檢查、回答提問、回覆中的輪詢）先請收集在目前這頁停下、等它回到最底再讀。別人從自己的終端機捲上去時，判讀照舊先讓 CLI 回到最底；回覆中的輪詢在輸入框還在時不打擾，但不從畫面判斷忙碌或閒置。
- 2026-10-28 第一版的 `POST /sessions/:id/pane/scroll` 與串流的 `cliScroll`／`scrolledBack` 已移除（錯誤碼 `pane_scroll_unavailable` 改為 `pane_history_unavailable`）。那一版沒有發到正式版。

## 資料夾權限

macOS 保護的資料夾（「文件」「下載項目」「桌面」、iCloud、外接磁碟）要「完整磁碟取用權限」才讀得到，只能由坐在 Mac 前的人開啟（主機平台例外 `macos.tcc.prompt-blocks`）。capability `folder_access` 表示後端支援。

- `GET /folder-access`：`{ status, executable }`（契約 `contract/folderAccess.ts`）。`status` 是 `granted`、`not_granted`、`not_applicable`（這個系統沒有這種限制，例如 Linux）或 `unknown`（看不出來）；`executable` 是後端自己的程式的真實路徑，就是要加進設定的那一個。讀取時不會讓系統跳出詢問。
- `POST /folder-access/show`：在主機自己的螢幕上開啟那個設定頁，在 Finder 選好 `executable`，並把它的路徑放進主機的剪貼簿（Mac 上在清單按「＋」→ ⌘⇧G → ⌘V 就能加入）。回 `{ shown, copied }`；`shown` 在沒有這種設定或開不起來時是 `false`，`copied` 是路徑有沒有放進剪貼簿。只開設定頁，不會（也無法）替使用者開啟權限。`hestia folder-access` 用的是同一個 API。

## 正在寫的回覆

正在寫的回覆：Claude Code 一段文字寫完才寫進紀錄檔，所以回覆中時，後端從 CLI 的畫面讀出正在寫的那段先送出。capability `reply_draft` 表示後端支援。

- `GET /sessions/:id/events?include=draft`（可以和 `recap` 一起，`include=recap,draft`）：多 `draft` 事件 `{ type: 'draft', sessionId, draft: { text, partial, updatedAt } | null }`（契約 `contract/replyDraft.ts`）。連上時有預覽就先送一次，之後每次變化送一次；`null` 是紀錄檔已經有這段、回合結束，或畫面上是要回答的提問。跑工具、思考中、畫面被捲上去時不送 `null`，預覽維持原本的內容。沒有 `include=draft` 的串流不會收到。
- `text` 是畫面上的樣子（標題、表格已經排版），不是 Markdown；預覽只會變長：開頭被擠出畫面後，後端把新讀到的畫面接在之前的內容後面，所以 `partial` 只表示這段的開頭從來沒有在畫面上讀到。只存在記憶體，不寫進 session 記錄。紀錄檔一有這段，後端先送 `null` 再發布匯入的內容；客戶端在回合不是 `replying` 時不顯示，收到 `null` 時等下一個 `update`（取代它的內容）再拿掉，最多 1.5 秒，中間不會什麼都沒有。

## 送出前的輸入框與被收回的送出

Claude Code 在回覆開始前按 Esc 時，會收回這次送出、把文字放回它的輸入框，紀錄檔只留 user 紀錄。

- `POST /messages`、`/clear` 與 App 自己的自動送出，打字前先讀 CLI 的輸入框：是 App 剛被收回的訊息就先清掉；是別的字（在終端機打的）就不送，回 409 `input_box_has_text`。目前只有 Claude Code 會讀。
- `undeliveredMessages` 的項目多了選填的 `cancelled: true`：這則被 CLI 收回，確定沒有送出（不是「可能沒有送達」）。放回輸入框或略過照舊用 `POST /undelivered/dismiss`。
- 相容性：舊前端不認得 `cancelled`，照「可能沒有送達」列出；收到 `input_box_has_text` 顯示後端的英文訊息，草稿留著。

## 送達的狀態：`delivery_state`

最後一則送出有沒有到，由後端決定（2026-12-14，`docs/specs/send-delivery.md`「送達的狀態」）。capability `delivery_state` 表示後端支援：

- 工作階段多一個 `deliveryState`：`{ state, since, sentAt }` 或 `null`。`state` 是 `awaiting`（送出了、還沒有證據、還在這個 CLI 的寬限內）、`unconfirmed`（過了寬限，紀錄裡沒有、也沒看到 CLI 的畫面在忙）、`confirmed`（紀錄裡有，或看到 CLI 收下）、`cancelled`（CLI 在回覆開始前收回）；`since` 是進入這個狀態的時間，`sentAt` 是哪一則送出（等於 `lastUserMessageAt`）。沒有追蹤的送出（`/` 指令、CLI 不記錄的 `!` 指令）、按了略過的，或還沒送過，是 `null`。
- 既有欄位不變：`deliveryUnconfirmedText` 照舊在 `unconfirmed` 時是那則的文字。
- 之後可能多新的 `state`，不認得的當成沒有。
- 相容性：比它舊的後端沒有這個欄位，客戶端照舊只看 `deliveryUnconfirmedText`。

## 這是哪一套安裝：`install_identity`

同一台主機用 Tailscale 網址、SSH 區網、SSH 外網連，App 都只列一筆。主機自己說它是哪一套安裝，App 不從位址猜。契約 `contract/identity.ts`。

- `GET /api/meta` 多了 `identity: { installId }`：每套安裝第一次啟動時產生、存在自己的狀態資料夾（`install-id`），所以同一台機器上的 dev 與正式版一定不同。capability `install_identity` 表示有它。
- `POST /api/identity/proof`（不用登入）：body `{ session, nonce }`，`session` 是 App 的登入的公開 id（token 的 sha256 hex 前面加 `hestia-session-id:` 再取 sha256 hex），`nonce` 是 16–128 個 `[A-Za-z0-9_-]`。回 `{ v: 1, installId, mac }`，`mac` 是以 token 的 sha256 hex（UTF-8）為鑰匙、對 `hestia-identity-proof:v1:<nonce>` 算的 HMAC-SHA256（base64url）。App 用自己的 token 算一次比對：對了表示這條路的另一頭是握有這個登入的同一套安裝，才在這條路上送 token。不認得的登入也回同樣格式的 `mac`（用後端自己的鑰匙），不透露有哪些登入。格式不對 400 `invalid_request`；同一個來源每分鐘超過 30 次 429 `rate_limited`。
- 相容性：沒有 `install_identity` 的後端說不出自己是誰，App 把每條路照舊各列一筆，不合併；後端更新後自動合併。狀態資料夾整個複製到另一台機器時兩台會是同一個 id，但證明仍然擋得住 token 送錯地方。

## 重送只算一次：`idempotency_keys`

裝置換路時（例如關掉 Tailscale、改走 SSH），一個其實已經送到的請求可能拿不到回應，App 會在新的路再送一次。契約 `contract/idempotency.ts`。

- 非 GET 的請求可以帶 `Idempotency-Key`（8–128 個 `[A-Za-z0-9_-]`）。同一個登入在 10 分鐘內用同一個鍵再送一次，後端回第一次的答案（狀態碼與內容，加上 `Idempotency-Replayed: true`），不再做一次；第一次還在跑時，重送的等它的答案。
- 同一個鍵用在另一個請求（方法或路徑不同）回 409 `idempotency_key_reused`；格式不對 400 `invalid_request`。
- 只記得成功與 4xx 的 JSON 答案（以及沒有內容的答案）：第一次是 5xx、不是 JSON，或還沒回答連線就斷了，重送會再做一次。重送等第一次超過 30 秒還沒有答案時回 409 `idempotency_key_in_progress`，不會做兩次，也不會一直等。
- 只存在記憶體、有上限（最多 2000 個，舊的先丟）；後端重啟就忘了，重啟那一刻的重送會再做一次。
- capability `idempotency_keys` 表示支援，CORS 也允許這個標頭。沒有它的後端，客戶端不能送這個標頭（舊後端的 CORS 不允許，請求會被瀏覽器擋下）。App 對有它的後端每個非 GET 請求（登入相關的除外）都帶一個新的鍵。

## 所有串流走一條連線：`stream_mux`

經 SSH 通道時，App 對本機的埠講的是不加密的 HTTP/1.1；瀏覽器對同一個主機名稱與埠最多開 6 條連線，每個即時串流（EventSource）一直佔著一條，超過 6 個串流就互相等。這裡讓同一個客戶端的所有串流共用一條連線。契約 `contract/streams.ts`。

- `GET /streams`：和其他串流一樣開（`?ticket=` 的一次性票，或 bearer token）。回 `text/event-stream`，第一個事件是沒有名稱的 `{"type":"ready","connection":"<id>"}`。
- `POST /streams/:connection`，body `{ stream, path }`：在這條連線上加一個串流。`stream` 是客戶端自己取的名字（1–64 個 `[A-Za-z0-9_-]`），`path` 是這個串流自己的 GET 在 `/api` 底下的路徑，含 query（例如 `/sessions/s1/events?include=recap&shape=v1`）；可以是 `/sessions/events`、`/sessions/:id/events`、`/sessions/:id/pane/stream` 與模組宣告的串流（例如 `/ledger/events`）。開好了回 204；那個 GET 會被拒絕的，這裡回同樣的錯誤（不存在的工作階段 404 `not_found`、已結束的 410 `session_dead`、參數不對 400 `invalid_request`）。連線不存在、不是這個登入開的、或路徑不是串流，都回 404 `not_found`。同一個 `stream` 再加一次會取代原本的；一條連線最多 256 個，超過回 400 `invalid_request`。
- `DELETE /streams/:connection/:stream`：停掉一個（204，本來就沒有也是 204）。
- 每個串流的事件和它自己的 GET 送的一樣，只是 SSE 的事件名稱是 `stream:<stream>`。那個 GET 會結束的串流（工作階段被刪除）在送完最後一個事件後收到沒有名稱的 `{"type":"end","stream":"<stream>"}`。心跳、登入過期或被登出時關閉，都以整條連線為單位。
- 後端要重新啟動時（收到 SIGTERM／SIGINT，例如更新後的重啟）：關掉任何東西之前，先對每條開著的連線送一次沒有名稱的 `{"type":"restarting"}`，接著結束所有串流，最多 5 秒內停止。客戶端可以把之後一段時間的連不上當成主機在更新，而不是連線斷了（App 的做法見 `docs/plans/host-routes.md`「主機在更新」）。不認得它的客戶端照規則忽略（只看 `ready` 與 `end`），所以不另外加 capability。
- 連線斷了，上面的串流全部跟著消失：客戶端開一條新的、再加一次，每個串流從快照開始，和串流重新連上一樣。客戶端收得太慢、累積超過 8 MB 沒送出時，後端切斷連線，讓客戶端重來，避免一個串流卡住其他串流。
- 相容性：capability `stream_mux` 表示支援。沒有它的後端，客戶端照舊每個串流各開一個 EventSource。各串流自己的 GET 不變。

## 工作階段的生命週期提供哪些：`offers`

2026-12-13 起，工作階段 DTO 多一個 `offers`，每段對話的摘要多一個 `offers`，說現在提供哪些動作。後端只在一個地方判斷（`api/src/runtimes/lifecycle-offers.ts`），動作本身也照同一個判斷拒絕，畫面顯示的和後端接受的不會不一致。比它舊的後端沒有這個欄位。

- 工作階段：`offers.continueActive`（繼續目前這段對話：`POST /sessions/:id/recover`）、`offers.newConversation`（建立新對話：`POST /sessions/:id/clear`）、`offers.close`（結束工作階段：`POST /sessions/:id/close`）。
- 對話：`conversations[].offers.continue`（繼續這段對話：`POST /sessions/:id/conversations/:conversationId/resume`）。
- 每一項是 `LifecycleOffer`（`api/src/contract/sessions.ts`）：
  - `{ state: 'ready' }`：可以做。
  - `{ state: 'confirm', reason: 'leave_running' }`：可以做，但會結束現在正在跑的 CLI，先問使用者。
  - `{ state: 'blocked', code, params? }`：顯示但不能按；`code` 是錯誤碼（`errors.ts`），就是按下去會被拒絕的那一個，例如 `transition_in_progress`（`params.pending` 是 `new_conversation`、`switch` 或 `starting`）、`conversation_not_started`、`conversation_running`、`recovery_record_incomplete`、`session_dead`、`startup_prompt_pending`、`interaction_pending`。
  - `{ state: 'hidden' }`：這裡完全不適用（終端機工作階段、目前的對話正在跑時的繼續、已結束的工作階段的結束等；對話本身不能接回，例如 CLI 不支援，是 `blocked` 並附原因），不顯示。
- 繼續對話只有一條路：`/recover` 與 `/conversations/:conversationId/resume` 由同一個服務處理（`transitions.continueConversation`），`/recover` 等於繼續目前這段對話，回應的格式和 resume 一樣（202 與工作階段，`conversationSwitch` 是那段對話）。已結束的工作階段裡，同名的 tmux 還在跑 CLI 時，不再回 `recovery_tmux_conflict`，而是和切換對話一樣進入 `conversationSwitch.phase: 'awaiting_force'`，等使用者決定強制結束（`POST /sessions/:id/conversation-switch/force`）或取消。`recovery_tmux_conflict`、`recovery_tmux_changed`、`recovery_unconfirmed` 不再出現，錯誤碼留在清單裡給舊客戶端。

## 相容性與棄用

`contractVersion` 維持 1 的期間，後端為較舊的客戶端保留下面這些欄位與端點。新的客戶端不要依賴它們：之後的版本會移除，移除時會寫在版本說明裡。

| 保留給舊客戶端 | 新客戶端請讀 |
|---|---|
| 錯誤回應的 `error`（和 `message` 相同） | `code`、`message`、`params` |
| 工作階段的 `status`、`claudeClearPending`、`turns`（舊有端點照送，`GET /sessions/events` 不送） | `activity` 與 `turnPhase`、`clearPending`、`GET /sessions/:id/conversations/:conversationId` |
| 卡住時 `lastError` 裡的句子 | `stuckSince` |
| 回覆文字結尾的 `（已中斷）` | `assistant.interrupted` |
| 上傳回應的 `path` | `attachment` |
| `POST /sessions/:id/recover-claude` | `POST /sessions/:id/recover` |
| 工作階段的 `recoverable`、對話的 `resumeBlocked`、`resumeBlockedReason`（2026-12-13 起，只說對話本身為什麼不能繼續） | `offers.continueActive`、`conversations[].offers.continue` |
| `POST /sessions/:id/recover`（繼續目前這段對話，和下面同一個服務） | `POST /sessions/:id/conversations/:conversationId/resume` |
| `GET /sessions/:id/messages` | `GET /sessions/:id/conversations/:conversationId` |
| `GET /sessions/:id/pane` | `GET /sessions/:id/pane/stream` |
| `POST /sessions/:id/resume`（只把回覆狀態改回可輸入，名稱容易和 `/conversations/:id/resume` 搞混） | 不需要替代 |
| `GET /launch-profiles` 的 `janus` | `accountDiscovery` |
| `GET /account-status` 的 `janusAvailable` | `sourcesComplete` |
| `GET /providers` 的 `janus` | `multiAccount` |
| runtime capability `janus` | `account_homes` |

客戶端面對較舊的後端時，以「有沒有 `GET /meta`、meta 宣告了哪些 `capabilities`」判斷，逐項降級：沒有的功能就不提供，不要假設它存在。

## 對話搜尋範圍

`GET /sessions/search?q=...&limit=20&cursor=...` 支援可選的 `sessionId`（1–256 字元）。提供時只搜尋該 tmux 工作階段的歷史對話，先篩選工作階段再分頁；不提供時搜尋所有未刪除工作階段。回傳格式與既有 cursor 不變。

## 路徑選取與搜尋

DTO 正本是 `contract/fs.ts`。兩個端點都只收使用者的登入 token（工具 token 回 403 `login_required`，2026-10-13 起），只回傳資料夾。

- `GET /api/fs?path=...&base=...`：回傳 `DirListing`。省略 path 使用主機 HOME；絕對路徑、`~/` 與相對於 base 的路徑均可，canonical path 驗證為可讀資料夾。省略 base 預設 `/`。
- 標記（capability `filesystem_marks`，2026-11-17）：`DirListing` 與 `GET /api/host-files/list` 的資料夾可以帶 `marks`（`FolderMarks`）：`repo`（裡面有 `.git`；worktree 時 `repo.worktreeOf` 是主要 repo 的路徑）、`project: { id }`（這個資料夾是哪個專案的路徑，含 worktree）、`sessions: { count, lastAt }`（在這裡開過的工作階段數與最近一次的時間）。沒有任何標記的資料夾不帶 `marks`。每個資料夾只看一次 `.git`、不跑 git；不從外面看進系統保護的資料夾；1.5 秒內沒算完的不帶。
- `GET /api/fs/info?path=...`（`filesystem_marks`）：path 必須是絕對路徑（不然 400 `invalid_request`）。回傳 `FolderInfo`：`{ path, repo: { top, branch, changes, worktreeOf, worktrees: [{ path, branch, current }] } | null, project: { id } | null, sessions: { count, lastAt, latest: { id, name } } | null }`；`branch` 在 detached HEAD 時是 null，`changes` 讀不到時是 null，worktree 最多 20 個。只讀一個資料夾、會跑 git。系統保護的資料夾正在詢問時回 503 `path_permission_pending`。
- 常用的地方（capability `folder_shortcuts`，2026-11-17）：`GET /api/fs/shortcuts` 回 `FolderShortcuts`：`{ pins: FolderShortcut[], frequent: FolderShortcut[] }`，`FolderShortcut` 是 `{ path, name, marks?, missing? }`（`marks` 同上，主機有 `filesystem_marks` 時帶）。`pins` 是釘選的資料夾，照使用者排的順序，存在主機（最多 `FOLDER_PINS_MAX` 30 個）；後來不在了的照樣回、帶 `missing: true`。`frequent` 是依主機上工作階段紀錄算 frecency 的最常去資料夾（一小時內 4、一天內 2、一週內 0.5、更久 0.25，同一個 realpath 加總），不含不在了的、不含已釘選的，最多 `FOLDER_FREQUENT_MAX` 10 個。`POST /api/fs/pins`（body `{ path, before?: string | null }`）釘選或移動：放在 `before` 前面，沒有或不在釘選裡就放最後；`DELETE /api/fs/pins?path=...` 取消釘選。兩個都回新的 `FolderShortcuts`。path 不是絕對路徑回 400 `invalid_request`，不是資料夾回 404 `path_not_found`，滿了回 409 `folder_pins_full`（`params.limit`）；移動已釘選的不算新增。
- `GET /api/fs/search?path=...&query=...`：query 為非空、最多 1024 字元，path 最多 4096 字元，不接受 NUL。query 是路徑查詢（`@maderaojen/posix-path-picker` 的 pathQuery，capability `filesystem_search_ranked`）：用空白分詞、全部都要符合、不分大小寫；以 `/` 開頭的詞是「某一層名稱以它開頭，任何深度」（`/doc`；`/src/comp` 是名為 src 的一層接一層以 comp 開頭），其他詞是相對路徑裡連續的一段，可跨 `/`。只列出「至少一個詞落在自己名稱上」的資料夾，符合的資料夾底下的子資料夾不跟著列出。全部收完、評分後才截斷，entries 依分數由好到差（完全相同 > 名稱開頭 > 字首 > 包含，層數淺的在前，同分照路徑）。回傳 `DirSearch`，entries 的 relativePath 是顯示與命中依據；反白由前端用同一個模組算。
- 搜尋最多 2000 目錄、20000 entries、100 結果、1500ms；客戶端中止連線會取消遍歷。相依套件、版本控制、快取與 macOS 的 `Library`（`node_modules`、`.git`、`.cache`、`Library` 等，清單是 `fs-browser.ts` 的 `SEARCH_SKIPPED_FOLDERS`）本身可匹配但不往下找，除非查詢明確指到它（整個名稱，或至少 4 個字的開頭，例如 `/node_modules/x`）；這些不算在 `incompleteReasons` 裡，和檔案一樣不在搜尋範圍內。Directory symlink 本身可匹配但不遞迴。系統保護的資料夾（macOS 的「文件」「桌面」「下載項目」、`~/Library`、`/Volumes` 等）本身可匹配但不遞迴，除非搜尋就從裡面開始。`incompleteReasons`：`timeout`、`limit`、`unreadable`、`symlink`、`protected`（略過了系統保護的資料夾）。
- 列出或搜尋系統保護的資料夾時，如果主機正在詢問使用者是否允許（`macos.tcc.prompt-blocks`），等 3 秒後回 503 `path_permission_pending`（`params.folder` 是被詢問的資料夾）；同時已經有一個這種讀取在等時立刻回同一個錯誤。
- `complete=false` 只能手動接受候選，不能因只回傳一筆就判定唯一。即使 complete=true，前端仍需根據操作意圖決定是否補完。

相容性：沒有 `filesystem_marks` 的主機，前端不讀 `marks`、不呼叫 `/fs/info`，列照舊。後端在 `/meta` 宣告 `filesystem_search`；前端只有該 capability 時呼叫搜尋。沒有 `filesystem_search_ranked` 的舊後端照舊用子字串、字母排序：前端送去掉開頭 `/` 的第一個詞，拿回來的結果再用路徑查詢篩選、排序。舊主機退回當層子字串篩選，顯示限制，不自動補完。`~/`、`../` 由純 domain 模組根據開啟時 HOME 與目前 canonical base 解析為絕對路徑，舊主機也可使用。 沒有 `folder_shortcuts` 的主機，前端不呼叫 `/fs/shortcuts`、`/fs/pins`：沒有釘選，「最近」照舊用這台裝置選過的資料夾，⌘K 用工作階段的資料夾。

## 遠端控制：`remote_control`

主機一個開關決定這台電腦以外的裝置能不能控制它（計畫 `docs/plans/connect-tightening.md` 第 2 階段）。

- `GET /api/remote-control` → `RemoteControlResponse`（`contract/remoteControl.ts`）：`{ version: 1, on, ways, devices, reachedBy, scope, away? }`。`ways` 是「能從哪裡連」，Tailscale 第一：`{ way: 'tailscale' | 'lan' | 'internet', ready, missing }`，`missing` 是主機自己查到的缺什麼（`tailscale_missing`、`tailscale_off`、`tailscale_unused`、`ssh_off`、`ssh_missing`、`no_address`）。`devices` 是 scope 為 `remote` 的登入（新的在前）：`{ id, device, createdAt, lastUsedAt, current, addedBy? }`，`addedBy` 是由另一台已配對的裝置加進來時那台的名稱與時間；用 `DELETE /api/auth/sessions/:id` 移除。`reachedBy` 是這次請求從哪條路來（`thisComputer`、`tailnet`、`other`），`scope` 是這次登入的 scope（本機工具是 `null`）。`away` 是「什麼時候無法連線」，主機自己讀到的（主機看不出來時是 `null`，舊主機沒有這個欄位）：`{ platform: 'macos' | 'linux', afterLogout: 'keeps' | 'stops', afterRestart: 'starts' | 'login' | 'loginAtComputer', sleepsAfterMinutes, tailscaleOpensAtLogin }`；`loginAtComputer` 是開著 FileVault，要在電腦前面登入；`tailscaleOpensAtLogin` 為 `false` 是 Tailscale App 不會在登入時開啟，`null` 是沒什麼要說。
- `PUT /api/remote-control`，body `{ on }` → 同上。寫不進去回 500 `remote_control_unwritable`。
- 登入的 scope：`local`（`hestia web`、Mac App 在這台電腦上的配對：`POST /auth/pairing-code` 的 body `scope` 沒給時是 `local`）或 `remote`（`hestia connect`、加一台裝置、帳號密碼）。scope 出現之前存下的登入一律當 `remote`。`/auth/status` 回 `scope`。
- 關著時，從 tailnet 來的請求、以及帶 `remote` 登入的請求（不管走哪條路，SSH 轉送看起來也是本機）一律回 403 `remote_control_off`，`/auth/status` 也是，用戶端因此分得出「主機在，但遠端控制關著」與「連不到」；關掉的當下，這些裝置還開著的串流會斷開。從其他轉送來的請求照舊回 403 `host_access_denied`。
- 遷移（只做一次）：主機第一次跑到有這個功能的版本、還沒有 `remote-control.json` 時，下面任何一個成立就開著：`host-access.json` 讓 tailnet 連進來、「讓新裝置登入」開著（`device-joining.json`，沒有它時看 `device-invite.json`、`connect-push.json`、`device-approval.json`）、有任何沒有 scope 的舊登入。其他（新安裝、沒人登入過）是關的。舊的檔案只讀不刪。
- 相容：舊的 `GET/PUT /api/host-access`（`tailnet`）讀寫同一個開關；`device_invite`、`connect_push`、`device_approval` 的開關（`GET/PUT /device-invite` 等）跟著遠端控制，寫 `false` 會關掉遠端控制。一台已配對的裝置加了新裝置時，主機推播「某某加了一台新裝置」（網址 `/settings/remote-control`）。

## 登入裝置管理（`auth_sessions`）

- `GET /api/auth/sessions` → `LoginSessionsResponse`：`{ sessions: [{ id, createdAt, lastUsedAt, expiresAt, current, device?, grantedBy? }] }`。`device` 是登入時裝置自稱的名稱（`POST /auth/login`、`/auth/pair` 的選用 `device`，清成一行、最多 80 字；之前的登入沒有）；`grantedBy` 只出現在由另一台已登入的裝置放進來的登入：`{ kind: 'approval' | 'invite' | 'push', device, at, signedIn }`——`device` 是那台裝置當時的名稱（沒有時 `null`，那次登入結束後仍保留），`at` 是核准或發碼的時間，`signedIn` 是那次登入現在是否仍有效（登出、撤銷、過期後是 `false`；同一台裝置重新登入是新的登入，不算）。時間皆為 Unix 毫秒；`expiresAt` 為閒置期限與最長期限的較早者。只列出登入者同帳號、同 local-only 身分的有效登入；不含 token 或儲存的 token digest（包括 `grantedBy` 那次登入的），回應 `Cache-Control: no-store`。
- `DELETE /api/auth/sessions/:id` → `{ ok: true, revoked: boolean }`，只能撤銷同帳號的登入。兩個端點皆要求使用者登入；匿名及本機工具 token 回 403 `login_required`。`id` 是獨立雜湊產生的公開識別碼，不能用來驗證 API。
- 登入最久 90 天，連續 30 天未使用也會失效；重啟仍套用相同規則。撤銷會立即關閉該登入的 SSE，廢除尚未使用的 stream ticket 及 media token，其他登入不受影響。每次 SSE 事件與 heartbeat 也會檢查父登入是否過期。
- 登出、配對撤銷、個別登入撤銷成功回覆前，必須完成登入狀態寫入；寫入失敗回 500 `internal_error`，記憶體內仍維持撤銷，可重試。匿名或隨機 token 登出不會觸發寫入。
