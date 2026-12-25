# 主機平台的例外狀況

- 更新：2026-12-17
- 相關：[安裝說明](../guides/install.md)、[CLI 版本對齊](cli-version-alignment.md)
- 英文版：[host-platform-caveats.en.md](host-platform-caveats.en.md)

這份清單記錄後端在不同作業系統（目前是 Linux、macOS）上遇到的例外狀況，以及 App 所在平台的（目前是 iOS 的 WebKit 與 Android）：使用者會看到什麼、為什麼、程式能不能察覺、該怎麼處理。遇到新的就加一筆；修好了改「狀態」，不要刪掉，以後改程式時才不會又踩回去。

每一筆的 ID 會和程式的錯誤代碼、介面文字的 key、安裝前檢查的項目共用，文件和程式才找得到彼此。

**狀態**的意思：

- **已處理**：程式已經避開或修正，使用者不用做什麼。
- **有提示**：程式察覺得到，會告訴使用者該怎麼做。
- **只記錄**：程式還察覺不到，靠這份文件說明；後面寫打算怎麼做。

## 總表

| ID | 平台 | 狀態 | 一句話 |
|---|---|---|---|
| [`macos.launchd.no-locale`](#macoslaunchdno-locale) | macOS | 已處理 | 服務沒有語系，tmux 把 tab 印成 `_`，新對話一直停在「啟動中」 |
| [`macos.launchd.bootout-async`](#macoslaunchdbootout-async) | macOS | 已處理 | 重裝 LaunchAgent 時 `Bootstrap failed: 5: Input/output error`，服務沒起來，馬上重跑又好了 |
| [`macos.tcc.prompt-blocks`](#macostccprompt-blocks) | macOS | 部分處理 | 碰到「文件」等資料夾時 Mac 跳出詢問視窗，沒人按就一直卡住 |
| [`macos.tcc.denied-stays`](#macostccdenied-stays) | macOS | 只記錄 | 按過「不允許」之後不會再問，存取一直失敗 |
| [`macos.tcc.new-node-asks-again`](#macostccnew-node-asks-again) | macOS | 已處理 | 換了一份 Node.js，隱私權要重新允許 |
| [`macos.service.needs-login`](#macosserviceneeds-login) | macOS | 有提示 | 後端只在有人登入 Mac 時執行；開了 FileVault 就不能自動登入 |
| [`macos.power.sleep`](#macospowersleep) | macOS | 有提示 | Mac 睡眠時連不上後端 |
| [`macos.xcode.no-accounts`](#macosxcodeno-accounts) | macOS | 只記錄 | 在工作階段裡匯出 iOS App 時 `xcodebuild` 說 `No Accounts` |
| [`macos.tailscale.app-only`](#macostailscaleapp-only) | macOS | 已處理 | Tailscale App 不能分享資料夾；另裝的 `tailscaled` 以 root 執行 |
| [`all.tailscale.port-taken`](#alltailscaleport-taken) | 全部 | 已處理 | tailnet 的 HTTPS 埠已經給別的服務用了 |
| [`all.tailscale.serve-cli-json`](#alltailscaleserve-cli-json) | 全部 | 已處理 | 「分享到 tailnet」靠 Tailscale CLI 印出的 JSON，它不是有文件的正式介面 |
| [`web.chromium.local-network-access`](#webchromiumlocal-network-access) | 網頁版（Chromium 瀏覽器） | 有提示 | 換一個前端網址後連不上後端：瀏覽器要重新允許「區域網路存取」 |
| [`macos.ps.bsd`](#macospsbsd) | macOS | 已處理 | BSD `ps` 的參數、欄位和時間格式和 Linux 不同 |
| [`macos.metrics.no-temperature`](#macosmetricsno-temperature) | macOS | 已處理 | 沒有 root 讀不到溫度；主機狀態只顯示散熱狀態 |
| [`macos.metrics.freemem`](#macosmetricsfreemem) | macOS | 已處理 | `os.freemem()` 只算空閒頁，記憶體看起來總是快滿 |
| [`macos.tmux.pane-command`](#macostmuxpane-command) | macOS | 已處理 | tmux 用執行檔檔名回報 pane 裡的程式，Claude Code 變成版本號 |
| [`macos.stty.device-flag`](#macossttydevice-flag) | macOS | 已處理 | BSD `stty` 用 `-f` 指定裝置，GNU 是 `-F`；用錯了終端機問密碼時輸入框不會遮起來 |
| [`macos.bash32.multibyte-var`](#macosbash32multibyte-var) | macOS | 已處理 | bash 3.2 把緊接在變數後面的中文字當成變數名稱 |
| [`macos.no-sha256sum`](#macosno-sha256sum) | macOS | 已處理 | 沒有 `sha256sum` |
| [`macos.nohup.no-console`](#macosnohupno-console) | macOS | 已處理 | 沒有登入畫面的背景帳號裡，`nohup` 開的背景工作起不來 |
| [`linux.stat.f-is-filesystem`](#linuxstatf-is-filesystem) | Linux | 已處理 | GNU `stat -f` 是查檔案系統，不是 BSD 的「指定格式」，讀不到檔案權限 |
| [`linux.umask.group-writable`](#linuxumaskgroup-writable) | Linux | 已處理 | umask 是 `0002`（Debian／Ubuntu 的預設），測試建的 `authorized_keys` 是 664，SSH 金鑰的測試失敗 |
| [`linux.jvm.localized-socket-errors`](#linuxjvmlocalized-socket-errors) | Linux | 已處理 | 主機語系不是英文時，JVM 的連線錯誤訊息也翻成那個語言，Android SSH 的測試認不出「被拒絕」 |
| [`linux.net.dual-stack-bind`](#linuxnetdual-stack-bind) | Linux | 已處理 | 在 `::` 聽一個 port 也佔了 IPv4，別的程式已經在 `127.0.0.1` 聽同一個 port 時 `EADDRINUSE` |
| [`all.tmux.missing-or-old`](#alltmuxmissing-or-old) | 全部 | 已處理 | 主機沒有 tmux 或太舊，又沒有 root 可以用套件管理員裝 |
| [`linux.systemd.linger-needs-admin`](#linuxsystemdlinger-needs-admin) | Linux | 有提示 | 開 linger 要管理員，沒開的話登出後 Hestia 就停了 |
| [`linux.tmux.login-records`](#linuxtmuxlogin-records) | Linux | 已處理 | tmux 每開一個 pane 就在 `who`／`last` 留一筆，用量檢查和測試留下上萬筆 |
| [`ios.webkit.no-snapshot-gesture-off`](#ioswebkitno-snapshot-gesture-off) | iOS App | 已處理 | 從設定頁左緣右滑返回，看到的是白頁，不是前一頁 |
| [`ios.webkit.safe-area-under-keyboard`](#ioswebkitsafe-area-under-keyboard) | iOS App | 已處理 | 打字時輸入框離鍵盤太遠；收起鍵盤時輸入框跳一下 |
| [`ios.webkit.stale-overflow-scroller`](#ioswebkitstale-overflow-scroller) | iOS App | 已處理 | 剛開啟「新增工作階段」（鍵盤跟著升起）時清單拖不動，一拖還會收起鍵盤 |
| [`ios.webkit.focus-while-sheet-opens`](#ioswebkitfocus-while-sheet-opens) | iOS App | 已處理 | 第一次打開新工作階段的資料夾選單（鍵盤跟著升起）時清單拖不動；先點別處、再點輸入框叫出鍵盤就正常 |
| [`ios.webkit.held-touch-hover`](#ioswebkitheld-touch-hover) | iOS App | 已處理 | 滑動清單時，手指底下那一列出現按下去的背景色 |
| [`ios.keyboard.bar-paste-stuck-ime`](#ioskeyboardbar-paste-stuck-ime) | iOS App、iOS Safari | 部分處理 | 用鍵盤上方列的貼上之後，注音不能組字，下一個鍵又貼一次 |
| [`ios.webkit.no-select-while-typing`](#ioswebkitno-select-while-typing) | iOS App、iOS Safari | 只記錄 | 鍵盤開著時，長按對話裡的文字不會開始選字 |
| [`ios.webkit.caret-under-fixed-sheet`](#ioswebkitcaret-under-fixed-sheet) | iOS App | 已處理 | 底部面板裡的輸入框點進去、打字都看不到游標 |
| [`ios.webkit.stale-caret-in-card`](#ioswebkitstale-caret-in-card) | iOS App | 已處理 | 長文字貼成物件後，游標畫在物件旁邊，不在輸入框裡 |
| [`ios.webkit.file-menu-at-last-touch`](#ioswebkitfile-menu-at-last-touch) | iOS App、iOS Safari | 部分處理 | 鍵盤開著時點上傳，選單停在半空中，不跟著輸入框往下 |
| [`ios.webkit.long-press-selects-nearby`](#ioswebkitlong-press-selects-nearby) | iOS App、iOS Safari（Android 的長按選單同一套處理） | 部分處理 | 長按有自己選單的地方（工單、工作階段），畫面閃一下：系統選了旁邊的字又被清掉 |
| [`ios.webkit.layer-dropped-after-slide`](#ioswebkitlayer-dropped-after-slide) | iOS App、iOS Safari | 已處理 | 手機開關側邊欄，頁面滑到定位的那一刻，首頁搜尋圓鈕上的放大鏡先消失再出現 |
| [`ios.webkit.keyboard-frame-oversized-inset`](#ioswebkitkeyboard-frame-oversized-inset) | iOS App | 已處理 | 用著用著（不一定是從背景回來）整個 App 變得比螢幕高：輸入框、側邊欄底部都跑到螢幕外，轉向、開關鍵盤都不會好，重開 App 才恢復 |
| [`ios.keychain.default-access-group`](#ioskeychaindefault-access-group) | iOS App | 已處理 | 加了和 extension 共用的 Keychain group 後，App 自己存的東西可能跑到共用的 group 裡 |
| [`ios.app.background-suspends-forwards`](#iosappbackground-suspends-forwards) | iOS App（Android App 較晚但一樣） | 已處理 | 切到別的 App 一陣子，從手機轉發的開發伺服器打不開了 |
| [`ios.webkit.glass-icon-during-slide`](#ioswebkitglass-icon-during-slide) | iOS（Safari 與 App 的 WebKit） | 已處理 | 手機開關側邊欄時，首頁搜尋鈕的放大鏡整段滑動都不見，停下才出現 |
| [`android.fcm.notification-skips-app`](#androidfcmnotification-skips-app) | Android App | 已處理 | App 在背景時，帶通知文字的推播由系統直接顯示，App 的程式完全不會執行 |
| [`android.fcm.plugin-service-internals`](#androidfcmplugin-service-internals) | Android App | 已處理 | 升級 Firebase 推播外掛後，App 自己的推播程式可能少接外掛新加的事，或通知點了沒反應 |
| [`android.recents.pre13-snapshot`](#androidrecentspre13-snapshot) | Android App | 只記錄 | App 鎖定開著時，Android 12 以下的最近使用畫面仍可能拍到內容 |
| [`android.webview.no-image-menu`](#androidwebviewno-image-menu) | Android App | 已處理 | 長按全螢幕預覽的圖片沒有「儲存影像」，App 裡也不能存或分享檔案 |
| [`android.webview.frame-navigation-unseen`](#androidwebviewframe-navigation-unseen) | Android App | 部分處理 | 檔案預覽的網頁（或它裡面的 frame）換到外面的網址時，App 原本攔不到，讀進去的專案檔案可能跟著網址送出去 |
| [`macos.keychain.claude-login-expiry`](#macoskeychainclaude-login-expiry) | macOS | 部分處理 | 額外帳號（Janus）的 Claude 登入沒有到期提醒；原生帳號留下的舊憑證檔讓剛登入的帳號顯示要登入（已處理） |
| [`macos.tailscale.cli-not-on-path`](#macostailscalecli-not-on-path) | macOS 桌面 App | 已處理 | 從 Finder 開的 App 沒有 shell 的 PATH，找不到 `tailscale` 指令 |
| [`macos.tailscale.cli-sandbox-writes`](#macostailscalecli-sandbox-writes) | macOS 桌面 App | 已處理 | App Store 版的 Tailscale CLI 在沙箱裡：寫檔進它自己的容器，不在指定的位置 |
| [`macos.tailscale.cli-needs-term`](#macostailscalecli-needs-term) | macOS 桌面 App | 已處理 | 從 Dock 開的 App 執行 Tailscale App 的 CLI，它改去開視窗然後失敗，主機清單永遠是空的 |
| [`macos.open-socket-errno`](#macosopen-socket-errno) | macOS | 已處理 | 開 Unix socket 的錯誤 Node 叫不出名字（`Unknown system error -102`），認不出是「不是一般的檔案」 |
| [`macos.window.controls-over-page`](#macoswindowcontrols-over-page) | macOS 桌面 App | 已處理 | 視窗上方出現提示（例如連不上主機）時，文字和圖示被紅綠燈蓋住 |
| [`macos.path.no-sbin`](#macospathno-sbin) | macOS | 已處理 | 服務或 CI runner 的 PATH 沒有 `/usr/sbin`，找不到 `lsof`，看不出程式開著哪些檔案 |
| [`macos.webkit.display-asleep-no-mouse`](#macoswebkitdisplay-asleep-no-mouse) | macOS | 已處理 | 螢幕熄掉時，瀏覽器測試與點擊測試裡的 WebKit 收不到滑鼠，用到滑鼠的項目全部失敗 |
| [`android.webview.safe-area-insets`](#androidwebviewsafe-area-insets) | Android App（iPad App 同一套做法） | 已處理 | App 全螢幕顯示，桌面版面的頂列在狀態列下面按不到；較舊的 WebView 的 `env()` 不給系統列的值 |

## macOS

### `macos.launchd.job-group-killed`

- **平台**：macOS（使用者的 LaunchAgent，例如 host-deploy；2026-11-23 在 quasar 遇到）
- **使用者看到什麼**：合併上 dev 之後，主機應該在 main 上補跑點擊測試，卻一直沒有結果；紀錄停在 `npm ci` 被 `SIGTERM` 結束。
- **原因**：launchd 結束一個 job 時，對它整個 process group 送 `SIGTERM`。從 job 裡用 `&`、`disown` 放到背景的程式還在同一個 group，忽略 hang-up 也擋不住。macOS 沒有 `setsid` 指令，所以 `scripts/lib/detach.sh` 原本在 macOS 上沒有另開 session。
- **怎麼偵測**：`~/.local/state/hestia-dev-deploy/verify.log`（或 `catalog.log`）出現 `npm error signal SIGTERM`，而且時間就在部署完成之後。
- **怎麼處理**：`detach` 在沒有 `setsid` 的地方改用 perl 的 `POSIX::setsid` 另開 session，脫離 job 的 process group；`scripts/detach.test.mjs` 對整個 group 送 `SIGTERM` 確認它還在跑。
- **狀態**：已處理（2026-11-23）

### `macos.launchd.bootout-async`

- **平台**：macOS 26（Darwin 25），使用者的 LaunchAgent；2026-12-07 在 quasar 重裝架構頁時遇到
- **使用者看到什麼**：重跑 `tools/architecture-site/install.sh`（服務正在跑）印出 `Bootstrap failed: 5: Input/output error`，服務沒起來；馬上再 `launchctl bootstrap` 一次就成功。
- **原因**：`launchctl bootout` 回來時，launchd 還沒把舊的 job 卸載完（要等程序結束）。這時 `bootstrap` 同一個 label 會失敗，錯誤碼 5。機器忙、舊程序結束得慢時才會遇到，所以是偶爾。
- **怎麼偵測**：`bootout` 之後 `launchctl print gui/<uid>/<label>` 還查得到這個 job。
- **怎麼處理**：重裝前用 `scripts/lib/launchd.sh` 的 `hestia_launchd_bootout`：`bootout` 之後每 0.2 秒查一次 `launchctl print`，查不到了才 `bootstrap`；過了 10 秒（`HESTIA_LAUNCHD_WAIT_TIMEOUT`）還在就停下，印出這個 ID 和怎麼做，不去試注定失敗的 `bootstrap`。架構頁的 `install.sh`、`scripts/test-schedule.sh`、`scripts/audit-schedule-macos.sh` 都用它；後端的安裝程式 `api/scripts/install/platform-darwin.sh` 的 `launchd_bootout` 原本就有一樣的等待（安裝程式不帶 `scripts/lib`，所以留自己的一份）。`tools/architecture-site/tests/install.test.mjs` 用 bootout 後還查得到幾次的假 `launchctl` 測。
- **狀態**：已處理（2026-12-07）

### `macos.launchd.no-locale`

- **平台**：macOS 26.7、tmux 3.8；首次遇到 2026-10-20
- **使用者看到什麼**：從 App 開新對話，tmux 裡的 Claude Code 已經在輸入框等著，App 卻一直顯示「啟動中」。
- **原因**：launchd 啟動的服務沒有語系（沒有 `LANG`）。tmux 在這種情況下會把 `display-message` 格式裡的 tab 印成 `_`，後端把「程式名稱 + tab + pid」切不開，認不出 pane 裡是 CLI，啟動永遠確認不了。從終端機測試不會重現，因為終端機有 `LANG`。
- **怎麼偵測**：用服務的環境（`env -i` 加上 LaunchAgent 的 `PATH`）重跑同一段程式。
- **怎麼處理**：已處理。後端改成請 tmux 印「pid、空格、程式名稱」，從第一個空格切開；安裝腳本也在 LaunchAgent 設 UTF-8 的 `LANG`（用安裝時 shell 的，否則 `en_US.UTF-8`）。
- **狀態**：已處理

### `macos.session.away`

- **平台**：macOS 26.7、Tailscale App（獨立版）；首次遇到 2026-11-16
- **使用者看到什麼**：登出主機的 macOS 後，手機經 SSH 還連得到主機，但 Hestia 已經停了；重新登入後 Hestia 回來，Tailscale 沒有回來。重新開機後，開著 FileVault 的 Mac 要有人在電腦前面登入，之前什麼都連不到。
- **原因**：後端是使用者的 LaunchAgent（ADR 0035），只在有人登入時執行；Tailscale 的 Mac App 也一樣，而且要在它的設定開啟登入時啟動才會自己開。FileVault 開著時不能自動登入。sshd 是系統服務，不用登入。
- **怎麼偵測**：`api/src/host-platform/away.ts`：自動登入（`/Library/Preferences/com.apple.loginwindow` 的 `autoLoginUser`）、`fdesetup isactive`、`pmset -g` 的 `sleep`、Tailscale App 的 `TailscaleStartOnLogin`（`io.tailscale.ipn.macsys` 或 `io.tailscale.ipn.macos`，沒寫進文件的內部設定）。
- **怎麼處理**：不承諾一直連得到，照實說（使用者：「先不承諾。安裝上（或是配對上）明確說明」）：安裝程式問「要用手機控制這台電腦嗎？」之前、`hestia connect` 顯示 QR code 之前列出這台的情況，設定 › 遠端控制開著時有「什麼時候無法連線」。
- **狀態**：說明已做（2026-11-16）。App 經 SSH 連得上、Hestia 沒回應（`remote_refused`）時，經 SSH 問一次 `launchctl print gui/$(id -u)`，沒有人登入就在連線狀態說「已連上 SSH，但 <主機> 沒有人登入，Hestia 沒有在執行：在 <主機> 登入後就能連線」（`web/src/features/ssh/transport/whyNoAnswer.ts`，2026-11-16）。只走 Tailscale 的主機看不出原因，仍是「無法連線」。

### `macos.tcc.prompt-blocks`

- **平台**：macOS 26.7；首次遇到 2026-10-20
- **使用者看到什麼**：新增專案或瀏覽資料夾時，手機上的操作沒有反應、一直轉圈。Mac 螢幕上其實跳出了「node 想要取用『文件』資料夾中的檔案」。
- **原因**：macOS 保護「桌面」「文件」「下載項目」、iCloud Drive、外接與網路磁碟。後端（以及它啟動的 tmux 和 CLI）第一次碰到這些位置時，系統會詢問；沒人回答前，那個操作就停著。每一類資料夾分開問。
- **怎麼偵測**：選資料夾的讀取（`api/src/files/fs-browser.ts`）經過 `api/src/host-platform/protected-folders.ts`：讀受保護的資料夾超過 3 秒沒完成，就當成在等詢問。Git 區與檔案（`api/src/files/repo-paths.ts`）、對話裡的檔案參照（`api/src/files/session-files.ts`）、Git 讀工作區檔案（`api/src/git/repo-reader.ts`）、委派與支線的工作區（`api/src/spawn/roots.ts`）在讀之前先 `ensure`：列一次受保護的資料夾本身（取屬性不一定會觸發詢問，列目錄一定會），還在問就回 `path_permission_pending`。其他讀檔的地方（例如紀錄檔、上傳）不在受保護的資料夾裡，沒有接。
- **實際發生過**：2026-10-28 dev，選資料夾時的搜尋從家目錄往下讀，打一個字就卡住一條讀檔的執行緒；四條都卡住後，所有要讀檔的 API 都不回應，手機的對話區一直顯示載入中。
- **怎麼處理**：
  - 使用者：在 Mac 的「系統設定 → 隱私權與安全性 → 完整磁碟取用權限」加入服務的程式（LaunchAgent 的 `ProgramArguments` 第一個，`launchctl print gui/$(id -u)/me.maderaojen.hestia-api` 看得到）：有啟動程式時是它所在的 `Hestia.app`（2026-12-17 起，見 `macos.tcc.new-node-asks-again`），沒有時是 `node`，就不會再問。
  - 安裝時（2026-10-29）：macOS 的安裝腳本在服務啟動後說明並詢問，答「是」就開啟完整磁碟取用權限的設定頁，並在 Finder 選好服務用的 `node`（真實路徑，不是 `current` 捷徑）；每個 `node` 只問一次（狀態資料夾的 `folder-access-asked`）。App 的「設定 › 資料夾權限」顯示有沒有允許（`GET /folder-access`：試著開啟 `~/Library/Application Support/com.apple.TCC/TCC.db`，只有完整磁碟取用才開得了，而且不會觸發詢問），也能在 Mac 螢幕上開啟設定頁並把路徑放進 Mac 的剪貼簿（`POST /folder-access/show`），坐在 Mac 前只要按「＋」→ ⌘⇧G → ⌘V。Mac 上也可以執行 `hestia folder-access`：開設定頁、印出步驟、等到允許為止。
  - 打算做：推播通知要到 Mac 前按允許；其他讀檔的地方也改走 `protected-folders.ts`。注意 Node 讀寫檔案的背景執行緒只有四條，同時卡住四個就會拖住整個後端。
- **狀態**：部分處理（2026-10-28；2026-10-29 安裝時詢問、設定頁顯示與開啟）：選資料夾的搜尋不再進入受保護的資料夾（只列出名稱，標「沒有搜尋系統保護的資料夾」）；直接打開一個受保護的資料夾時，同時只讓一個讀取等詢問，3 秒沒回應就回 `path_permission_pending`，App 說要到 Mac 前按「允許」。還沒做：推播通知、安裝後主動觸發詢問、其他讀檔的地方。

### `macos.tcc.denied-stays`

- **平台**：macOS；首次遇到 2026-10-20
- **使用者看到什麼**：某個資料夾一直讀不到（`Operation not permitted`），也不再跳出詢問。
- **原因**：詢問時按了「不允許」，系統記住這個答案，不會再問。
- **怎麼偵測**：macOS 上，受保護資料夾底下的 `EPERM`。
- **怎麼處理**：使用者到「系統設定 → 隱私權與安全性 → 檔案與資料夾」把 `node` 打開，或用上一筆的完整磁碟取用權限；App 的「設定 › 資料夾權限」說明要加哪個程式、可以在 Mac 上開啟設定頁（2026-10-29）。打算做：後端把這種錯誤回成明確的代碼，App 在讀不到的地方直接指到那一頁。
- **狀態**：只記錄

### `macos.tcc.new-node-asks-again`

- **平台**：macOS；首次遇到 2026-10-20
- **使用者看到什麼**：升級或重裝之後，又開始跳出資料夾的詢問。
- **原因**：隱私權記在「負責的程式」（responsible process）身上，子程序沿用父程序的。launchd 直接執行 `node` 時，`node` 就是負責的程式；升級 Node.js、`nvm` 換版本或重裝，都會換成另一個 `node`（路徑或簽章不同），系統當成新程式重問。後端開的 tmux 和裡面的 CLI 也沿用同一個負責的程式。
- **怎麼偵測**：程式察覺不到。
- **怎麼處理**（2026-12-17）：LaunchAgent 不再直接執行 `node`，改執行一個很小的啟動程式（`api/scripts/install/macos-launcher/launcher.c`），由它把 `node` 當成子程序啟動並一直當它的父程序；隱私權因此記在啟動程式上，和 `node` 無關。
  - 安裝腳本（`platform-darwin.sh` 的 `platform_service_launcher`）用 Xcode 的 Command Line Tools 把它編成最小的 App（`~/Library/Application Support/Hestia/<服務名稱>/Hestia.app`，bundle id 就是 LaunchAgent 的 label，例如 `me.maderaojen.hestia-dev-api`），放在固定的路徑並簽章；plist 的 `ProgramArguments` 第一個是它、第二個才是 `node`，另外用 `AssociatedBundleIdentifiers` 指到這個 App。
  - 原始碼與 Info.plist 沒變、簽章也驗得過時，重跑安裝會沿用同一個 App，不重建；升級 Node.js、換 `nvm` 版本、升級 Hestia 都不會動到它。
  - 簽章優先用這台 Mac 的 Developer ID Application（其次 Apple Development，`HESTIA_LAUNCHER_IDENTITY` 可以指定）：designated requirement 只看 bundle id 和開發者團隊，所以連啟動程式本身改版重建都不用重新允許。沒有憑證時用 ad hoc 簽章，它認的是這一次的建置，只有啟動程式本身改版時要重新允許一次。
  - 啟動程式必須用 spawn、不能 exec，也不能放棄責任（`responsibility_spawnattrs_setdisclaim`），否則負責的程式又會變回 `node`。它把 launchd 送來的停止訊號轉給 `node`，並照 `node` 的結束方式結束（同樣的結束碼或訊號），`KeepAlive` 看到的和以前一樣。啟動程式意外先結束時，後端發現父程序變了就自己停下（`api/src/host-platform/host-app.ts`），不會留下占著 port 的 `node`。
  - App 的「設定 › 資料夾權限」與安裝時的詢問都改成指到這個 App；它的 designated requirement 變了（換了簽章身分）才會再問。
  - 沒有 Command Line Tools（用 `xcode-select -p` 判斷，不會跳出安裝視窗）或建置失敗時，照舊直接執行 `node`，安裝腳本會說明換 Node.js 後要重新允許；這時「用安裝腳本附的 Node.js、只用 `--update-node` 升級」仍然適用。
  - 依據：Apple DTS 的說明（developer.apple.com/forums/thread/756510、thread/731504）：launchd 的 agent 是它自己的負責程式，並建議加 `AssociatedBundleIdentifiers`；子程序沿用父程序，除非放棄責任；而且要用穩定的簽章身分。2026-12-17 在 quasar（macOS 26.7）用一個暫時的 launchd 工作實測：啟動程式底下的子程序，負責的程式是啟動程式。
  - 第一次換成啟動程式時，要在 Mac 上對這個新的 App 允許一次（之前給 `node` 的權限不會轉過去）。已經在跑的 tmux server 仍沿用啟動它的那個程式，要等它重開才會換到啟動程式。
- **狀態**：已處理（2026-12-17；沒有 Command Line Tools 的 Mac 仍是原本的情況，安裝時會說明）

### `macos.service.needs-login`

- **平台**：macOS；首次遇到 2026-10-20
- **使用者看到什麼**：Mac 重新開機後，手機連不上這台主機，直到有人在 Mac 前登入。
- **原因**：後端是 launchd 的 LaunchAgent，只在使用者登入時執行。選 LaunchAgent 而不是開機就跑的 LaunchDaemon，是因為只有在登入的工作階段裡，工作階段中的 CLI 才拿得到鑰匙圈和 Xcode 帳號。開了 FileVault 的 Mac 不能自動登入。
- **怎麼偵測**：安裝腳本讀自動登入、FileVault 的設定。
- **怎麼處理**：安裝時說明。常開的 Mac 建議開自動登入；開著 FileVault 時，預計要重開機就用 `sudo fdesetup authrestart`，重開後會自動解鎖登入一次。
- **狀態**：有提示

### `macos.power.sleep`

- **平台**：macOS；首次遇到 2026-10-20
- **使用者看到什麼**：一段時間沒動之後，手機連不上這台主機。
- **原因**：Mac 預設會在閒置後睡眠。
- **怎麼偵測**：安裝腳本讀 `pmset -g` 的 `sleep`。
- **怎麼處理**：安裝時提醒；在「系統設定 → 能源」關掉自動睡眠，或接電源時防止睡眠。
- **狀態**：有提示

### `macos.xcode.no-accounts`

- **平台**：macOS 26.7、Xcode 27.1；首次遇到 2026-10-20
- **使用者看到什麼**：在工作階段裡建置 iOS App，archive 成功、匯出 IPA 時失敗：`error: exportArchive No Accounts`。
- **原因**：`xcodebuild` 讀不到 Xcode 登入的帳號，就無法自動建立 Ad Hoc profile。遇到過兩種情況：Xcode 的帳號狀態壞了（移除再重新加入就好），以及從 ssh 等桌面以外的工作階段執行（可能讀不到；沒有單獨驗證過）。
- **怎麼偵測**：建置的輸出。
- **怎麼處理**：在 Xcode → Settings → Accounts 移除再重新加入 Apple ID，結束 Xcode 再試。後端用 LaunchAgent 執行，工作階段就在登入的桌面工作階段裡，避開 ssh 的情況。App Store Connect 的 API 金鑰若角色是 App Manager，不能取代帳號（沒有雲端發佈憑證的權限）。
- **狀態**：只記錄

### `macos.tailscale.app-only`

- **平台**：macOS、Tailscale 1.104；首次遇到 2026-10-20
- **使用者看到什麼**：用 Homebrew 另裝的 `tailscaled`（以 root 執行）時，`tailscale serve` 要 root 或 operator 加 sudo，HTTPS 憑證也可能一直申請不到；換成 Tailscale App 後，分享資料夾會被拒絕（沙盒限制）。
- **原因**：macOS 上兩種 Tailscale 的權限模型不同。
- **怎麼偵測**：安裝腳本只找 Tailscale App 的 CLI。
- **怎麼處理**：已處理。Hestia 只用 `tailscale serve` 轉發到本機的埠（`http://127.0.0.1:…`），Tailscale App 不需要 root 就能做；安裝腳本在 macOS 上不另外安裝 `tailscaled`，找不到 App 就說明要安裝它。
- **狀態**：已處理

### `macos.ps.bsd`

- **平台**：macOS 26.7；首次遇到 2026-10-20
- **使用者看到什麼**：Codex、Agy 的對話對不上，或 CLI 是否還在判斷成「不知道」。
- **原因**：BSD `ps` 的 `-e` 是「顯示環境變數」，不是「所有行程」（要用 `-A`）；`comm` 是 argv[0]（可能是完整路徑），不在最後一欄時會被截成 16 個字；`lstart` 會跟著語系翻譯（例如「二 10月/20」）。macOS 也沒有 `/proc`。
- **怎麼偵測**：測試用 macOS 實際的 `ps` 輸出。
- **怎麼處理**：已處理。macOS 的實作用 `ps -A`、`comm` 放最後一欄再取檔名、`LC_ALL=C` 讀時間，用 `lsof` 取代 `/proc` 找打開的檔案。
- **狀態**：已處理

### `macos.tmux.pane-command`

- **平台**：macOS 26.7、tmux 3.8；首次遇到 2026-10-20
- **使用者看到什麼**：CLI 是否還在一直判斷成「不知道」。
- **原因**：macOS 的 tmux 用核心記的執行檔檔名回報 `#{pane_current_command}`，不是 argv[0]。Claude Code 的執行檔叫版本號（例如 `2.1.304`）。
- **怎麼偵測**：測試以 `exec -a claude /bin/sleep` 建 pane，比對 tmux 回報的名稱。
- **怎麼處理**：已處理。macOS 改看 pane 前景行程群組 leader 的 argv[0]，和 Linux 的 tmux 一致。
- **狀態**：已處理

### `macos.stty.device-flag`

- **平台**：macOS 26.7（BSD `stty`）、Linux（GNU coreutils 9.4 的 `stty`）；首次遇到 2026-11-05
- **使用者看到什麼**：終端機工作階段裡 sudo、ssh 問密碼時，輸入框沒有變成圓點。
- **原因**：讀另一個 tty 的設定，BSD `stty` 用 `-f <裝置>`，GNU 用 `-F <裝置>`（GNU 的 `-f` 不存在，BSD 的 `-F` 也不是這個意思）。兩邊 `stty -a` 的格式也不同（BSD 分 `lflags:` 等幾行，GNU 是一長串），但 `echo`／`-echo`、`icanon`／`-icanon` 的寫法一樣。
- **怎麼偵測**：`api/test/terminal/secret.test.ts` 用兩邊實際的 `stty -a` 輸出（`api/test/fixtures/tty-modes/`），並確認各平台用的參數。
- **怎麼處理**：已處理。平台接口 `hostPlatform().terminals.read(tty)`（`api/src/host-platform/shared.ts` 的 `sttySettings`，macOS 傳 `-f`、Linux 傳 `-F`，`LC_ALL=C`）；判斷只看那兩個旗標，兩種格式通用（`api/src/terminal/secret.ts`）。
- **狀態**：已處理

### `macos.bash32.multibyte-var`

- **平台**：macOS 的 `/bin/bash`（3.2）；首次遇到 2026-10-20
- **使用者看到什麼**：安裝腳本印出的訊息少了一段，或在 `set -u` 下直接結束、說某個變數沒有定義。
- **原因**：bash 3.2 會把緊接在 `$VAR` 後面的多位元組字元（例如全形括號）當成變數名稱的一部分。
- **怎麼偵測**：在 macOS 的 `/bin/bash` 跑腳本。
- **怎麼處理**：已處理。中文旁邊的變數一律寫 `${VAR}`。
- **狀態**：已處理

### `macos.metrics.no-temperature`

- **平台**：macOS 26.7（Apple Silicon）；首次遇到 2026-10-27
- **使用者看到什麼**：「主機狀態」的溫度一欄在 Mac 上沒有度數，只有「正常」「稍熱」「過熱，已降速」「嚴重過熱」，並說明 macOS 不提供溫度數字給一般程式。Linux 主機有度數。
- **原因**：macOS 的溫度感測器只有 root 讀得到（`powermetrics`、SMC）。產品不能要求 root，一般使用者能讀的只有系統發出的散熱壓力（`notifyutil -g com.apple.system.thermalpressurelevel`，0–4，即 `OSThermalNotification.h` 的 nominal／moderate／heavy／trapping／sleeping；`pmset -g therm` 在 Apple Silicon 上只說沒有紀錄）。
- **怎麼偵測**：`@maderaojen/host-metrics` 在 macOS 回傳 `{ kind: 'pressure', level }`；讀不到時是 `unavailable`。
- **怎麼處理**：已處理。介面只顯示散熱狀態並說明原因（`hostStatus.thermal.pressureHint`）；ID 用在 `web/src/features/host-status/`。
- **狀態**：已處理

### `macos.metrics.freemem`

- **平台**：macOS；首次遇到 2026-10-27
- **使用者看到什麼**：（避開之前）用 Node.js 的 `os.freemem()` 算記憶體，Mac 看起來永遠快滿。
- **原因**：macOS 刻意把空閒頁維持在接近零，可以立刻釋出的快取、可清除的頁面不算在 `freemem` 裡。
- **怎麼偵測**：—
- **怎麼處理**：已處理。`@maderaojen/host-metrics` 在 macOS 用 `vm_stat`：已用＝App 記憶體（匿名頁－可清除頁）＋wired＋壓縮佔用，和活動監視器的「已使用記憶體」同一種算法；Linux 用 `/proc/meminfo` 的 `MemAvailable`。
- **狀態**：已處理

### `macos.no-sha256sum`

- **平台**：macOS；首次遇到 2026-10-20
- **使用者看到什麼**：安裝腳本下載 Node.js 後驗證失敗。
- **原因**：macOS 沒有 `sha256sum`。
- **怎麼偵測**：—
- **怎麼處理**：已處理。macOS 改用系統內建的 `shasum -a 256`。
- **狀態**：已處理

### `macos.nohup.no-console`

- **平台**：macOS 26（Darwin 25）；fleet 的 runner 帳號（`fleetrun1`，系統的 launchd 服務、沒有登入畫面），2026-11-20 在 quasar 看到
- **使用者看到什麼**：PR 的 checks 在 Mac 上跑時，`scripts:release` 沒過：remote-run（2026-12-10 拆掉）的測試說「the run didn't start」，部署腳本的測試說畫面目錄「didn't run on its own」。同一份測試用自己的帳號跑全部通過。
- **原因**：兩處都用 `nohup … &` 開背景工作，在這種帳號裡背景工作一直沒開始（pid 檔一直沒寫）；拿掉 `nohup` 後同一台、同一個帳號就通過。macOS 的 `nohup` 會試著和主控台脫鉤，沒有主控台的背景服務裡可能因此失敗；確切的錯誤訊息沒抓到（測試的暫存資料夾跑完就清掉了）。
- **怎麼偵測**：`scripts/detach.test.mjs` 在 `scripts/` 裡找到 `nohup` 就不過。
- **怎麼處理**：不用 `nohup`。背景工作自己忽略掛斷訊號（`bash -c "trap '' HUP; …"`，執行的程式也會沿用）；有自己的 session（Linux 的 `setsid`，macOS 用 perl 的 `POSIX::setsid`）。都經過 `scripts/lib/detach.sh`（現在用它的是 `scripts/dev/deploy.sh`）。
- **狀態**：已處理（2026-11-20；2026-12-10 拆掉 remote-run，`scripts/lib/remote-run-peer.sh` 跟著刪了）

### `macos.keychain.claude-login-expiry`

- **平台**：macOS 26，Claude Code 2.1.310；2026-10-26 在維護者的 Mac 上查到。舊憑證檔的部分 2026-11-19 以 macOS 26.7、Claude Code 2.1.325 確認並處理
- **使用者看到什麼**：額外帳號（Janus 的，例如 `claude-mad`）在額度清單與帳號詳情都沒有「登入將在 N 天後到期」的提醒，帳號照樣是「可使用」。原生預設帳號剛重新登入，AI 帳號頁卻說「需要登入才能使用這個帳號」（用量照樣查得到）。
- **原因**：Hestia 只讀帳號設定目錄下 `.credentials.json` 的 `claudeAiOauth.refreshTokenExpiresAt`（ADR 0028）。macOS 上 Claude Code 把憑證放在 Keychain：Janus 帳號的設定目錄（`~/.config/madera/janus/profiles/<name>`）沒有這個檔案；Keychain 項目名稱是 `Claude Code-credentials-<設定目錄路徑 SHA-256 的前 8 碼>`（例如 `fd97d327` 對 `…/profiles/claude-mad`，用 `shasum -a 256` 比對過；只看了項目名稱，沒有讀內容），原生預設是 `Claude Code-credentials`。原生帳號的 `~/.claude/.credentials.json` 是以前留下的舊檔：2026-11-19 重新登入後，Keychain 項目的修改時間（`mdat`）是當天，檔案還停在 11-17、裡面的到期時間也是 11-17，所以被當成「已過期」。Keychain 裡也還有 `7f04a8cb`，對應改名前的 `~/.config/acp/profiles/claude-mad`。
- **怎麼偵測**：`security find-generic-password -s <項目名稱>`（不加 `-w`，只印屬性、不印內容、不跳詢問）的 `mdat` 比憑證檔的修改時間晚，檔案就是舊的。帳號狀態裡這時（以及 Janus 帳號沒有檔案時）`login.state` 是 `unknown`。
- **怎麼處理**：後端經平台接縫 `host-platform` 的 `keychain.itemModifiedAt` 比對兩個修改時間（`account-status/login-expiry.ts`），Keychain 比較新就把到期時間當成未知，不再說要登入；檔案比較新（CLI 寫回檔案）時照舊讀它。`unknown` 不顯示到期文字，CLI 自己剩不到 3 天時仍會在對話畫面提醒。要知道真正的到期時間得讀 Keychain 的內容（就是 token），會擴大 ADR 0028「不碰 token」的例外，也可能跳出 Keychain 的存取詢問（`macos.tcc.prompt-blocks` 同類問題），等使用者決定。
- **狀態**：部分處理（原生帳號的舊憑證檔已處理，2026-11-19；macOS 上的到期時間仍是未知）

### `macos.tailscale.cli-not-on-path`

- **平台**：macOS 26.7、Tailscale 1.9x（App 版）；首次遇到 2026-10-24
- **使用者看到什麼**：（預防）桌面 App 的「用已登入的裝置核准」沒有列出 tailnet 上的主機。
- **原因**：從 Finder 或 Dock 開的 App 不讀 shell 的設定，`PATH` 只有系統目錄，`tailscale` 不在裡面。App 版的 Tailscale 把 CLI 放在 App 裡面（`/Applications/Tailscale.app/Contents/MacOS/Tailscale`，從終端機直接執行就是 CLI，從 App 執行見 `macos.tailscale.cli-needs-term`）；`/usr/local/bin/tailscale` 只是 App 選裝的一個轉呼叫的腳本，Homebrew 版在 `/opt/homebrew/bin/tailscale`。
- **怎麼偵測**：桌面 App 依序檢查這三個固定路徑（`desktop/macos/src/tailnet/core.rs` 的 `CLI_PATHS`），都沒有就回 `tailnet_unavailable`。
- **怎麼處理**：已處理。找不到時畫面說「無法讀取 Tailscale 的裝置清單，請輸入網址」；Tailscale 沒有在執行（`BackendState` 不是 `Running`）時清單是空的，畫面說「Tailscale 上沒有找到主機，請輸入網址」。
- **狀態**：已處理

### `macos.tailscale.cli-sandbox-writes`

- **平台**：macOS、Tailscale 1.104.2（App Store 版）；首次遇到 2026-10-27（comet 實測）
- **使用者看到什麼**：（預防）傳送連線的接收端要用 `tailscale cert` 取這台 Mac 的 HTTPS 憑證。指令成功（`Wrote public cert to c.pem`），但檔案不在目前資料夾；CLI 會先印 `Warning: the macOS CLI runs in a sandbox; this binary's filesystem writes go to $HOME/Library/Containers/io.tailscale.ipn.macos/Data`。
- **原因**：App Store 版的 Tailscale 是沙箱 App，它的 CLI 也跑在同一個沙箱裡，相對路徑的檔案寫進它自己的容器。Hestia 若去讀那個容器，macOS 會跳出「Hestia 想要取用其他 App 的資料」。
- **怎麼偵測**：CLI 的那一行警告；或檔案不在預期的位置。
- **怎麼處理**：已處理（設計上避開）。桌面 App 用 `tailscale cert --cert-file - --key-file - <名稱>` 從標準輸出拿 PEM，不寫檔、不讀別的 App 的容器（`desktop/macos/src/receiver/mod.rs`）；憑證只放在記憶體，Tailscale 自己會保存並更新它的那一份。名稱取自 `tailscale status --json` 的 `CertDomains`，沒有（tailnet 沒開 HTTPS）就不顯示這個方式並說明。`-` 在 App Store 版上還沒實測（實機待驗）；第一次取憑證實測 37 秒，所以新增主機畫面出現前就先在背景要，畫面顯示「準備中」。
- **狀態**：已處理（`--cert-file -` 在 App Store 版待實機驗證）

### `macos.tailscale.cli-needs-term`

- **平台**：macOS 26.7、Tailscale 1.104.1（App 版）；首次遇到 2026-10-27（quasar 實測）
- **使用者看到什麼**：桌面 App 的「用已登入的裝置核准」一直說「Tailscale 上沒有找到主機」，即使同一個 tailnet 上有開著的 Hestia；傳送連線的接收端也因此說這台 Mac 沒有 Tailscale。
- **原因**：App 版的 Tailscale 執行檔（`/Applications/Tailscale.app/Contents/MacOS/Tailscale`，`/usr/local/bin/tailscale` 也是轉呼叫它）同時是圖形介面和 CLI，靠環境變數 `TERM` 判斷：從終端機執行有 `TERM`，當 CLI；從 Dock 或 Finder 開的 App 沒有 `TERM`，它改去啟動視窗，然後以 `The Tailscale GUI failed to start … (Tailscale.CLIError error 3)` 結束，沒有輸出。
- **怎麼偵測**：`env -i HOME=$HOME /Applications/Tailscale.app/Contents/MacOS/Tailscale status --json` 會印出上面那行錯誤；加上 `TAILSCALE_BE_CLI=1` 就正常輸出。
- **怎麼處理**：已處理。桌面 App 執行 Tailscale CLI 時一律帶 `TAILSCALE_BE_CLI=1`（`desktop/macos/src/tailnet/mod.rs` 的 `run`，主機清單和接收端共用）；Homebrew 版不看這個變數。真的讀不到清單時，畫面說「無法讀取 Tailscale 的裝置清單，請輸入網址」，和「沒有找到主機」分開。後端服務和安裝腳本不受影響：前者不呼叫 Tailscale CLI，後者在終端機裡執行。
- **狀態**：已處理

### `macos.open-socket-errno`

- **平台**：macOS 26.7.1、Node.js 24.22.1；首次遇到 2026-11-05（quasar 實測）
- **使用者看到什麼**：檢視器打開一個 Unix socket（例如某個程式放在資料夾裡的 `.sock`）時，沒有說「這不是一般的檔案」，而是一般的「發生錯誤」。
- **原因**：用 `open()` 開 Unix socket，macOS 回 `EOPNOTSUPP`（errno 102），Linux 回 `ENXIO`。Node 沒有替 macOS 的 102 取名字：錯誤的 `code` 是空的，訊息是 `Unknown system error -102`，只看 `code` 的程式認不出來。
- **怎麼偵測**：`api/test/extensions/host-files/host-files.test.ts` 的「a Unix socket」案例在真的 socket 上跑。
- **怎麼處理**：已處理。主機檔案的讀取（`api/src/extensions/host-files/reader.ts`）除了 `code`，也比 `errno` 和 `os.constants.errno` 的 `EOPNOTSUPP`、`ENXIO`、`ENOTSUP`，回 400 `path_not_a_file`。列表不受影響：它用 `Dirent` 的種類，socket 根本不列。
- **狀態**：已處理

### `macos.window.controls-over-page`

- **平台**：macOS 桌面 App（Tauri 2.12 的 `TitleBarStyle::Overlay`、macOS 26）；首次遇到 2026-11-13（使用者回報）
- **使用者看到什麼**：視窗最上面那一排、紅綠燈的位置，有時候出現像錯誤訊息的文字，被紅綠燈蓋住一部分（連不上主機、SSH 重新連線中的橫幅）。
- **原因**：Mac App 把網頁畫在透明的標題列下面，紅綠燈由系統畫在網頁上面（左邊 13pt、在最上面 40pt 裡垂直置中，`desktop/macos/src/main.rs` 的 `TRAFFIC_LIGHTS`）。網頁不知道那一塊被佔走：側欄的品牌列自己留了 72px，但連線橫幅貼著視窗頂端、從左邊 16px 開始，圖示和文字就在紅綠燈底下。品牌列留的是 `rem`，字級調小時也會比紅綠燈窄；登入頁（新增主機）用手機的版面，左上角的返回鍵也在那裡。
- **怎麼偵測**：點擊測試 `scripts/fixtures/tap-targets/scenarios/windowControls.mjs` 用假的 Mac 宿主，在首頁、側欄收合、對話、最小字級、新增主機頁，連不到主機時也一樣，檢查紅綠燈的範圍裡沒有文字或按得到的東西、版面沒有往下移；`web/src/host/macWindow.spec.ts` 比對 `TRAFFIC_LIGHTS` 和網頁留的位置。
- **怎麼處理**：已處理。紅綠燈佔的位置只寫在一個地方：`web/src/design-system/tokens/global.css` 的 `--window-controls-inline-size`、`--window-controls-block-size`（Mac 視窗 72px、40px，用 px，不跟字級縮放；其他地方 0），`<html data-window-controls="mac">` 由 `web/src/host/macWindow.ts` 設定。2026-11-19 起（ADR 0091）頂端不再有連線橫幅：連不到主機、SSH 重新連線改由狀態列最左邊的項目說（整條變色），登入頁上是浮動膠囊，停在上方安全區（也就是紅綠燈那一帶）的下面，紅綠燈那一排什麼都沒有，視窗照樣從標題列拖動；側欄品牌列、收合的 rail、頂列高度都用同一組值；不在桌面版版面的頁面（登入頁）把它當成上方的安全區，整頁往下讓。
- **狀態**：已處理

### `macos.path.no-sbin`

- **平台**：macOS（`lsof` 在 `/usr/sbin`）；2026-12-08 在自己主機的 CI runner 上遇到，PATH 是 `…:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`
- **使用者看到什麼**：平常看不到。後端從 PATH 不完整的環境啟動時，查不到程式開著哪些檔案：從終端機外面開的 Codex 對話認不出來，開發伺服器在哪個資料夾也看不到。這次是 PR 上的檢查裡兩個 macOS 測試失敗（`unavailable`）。
- **原因**：`lsof` 在 `/usr/sbin`，`ps` 在 `/bin`。啟動的程式（CI runner、只帶部分 PATH 的服務）的 PATH 沒有 `/usr/sbin` 時，`execFile('lsof')` 找不到，平台層照設計把它當成「看不到」。
- **怎麼偵測**：`api/test/host-platform.test.ts`「macOS, live」用只有 `/usr/bin:/bin` 的 PATH 檢查程式開著的檔案。
- **怎麼處理**：平台層唯一的執行入口 `runCommand`（`api/src/host-platform/shared.ts`）把 `/usr/bin`、`/bin`、`/usr/sbin`、`/sbin` 補在 PATH 後面（已經有的不動，原本的優先）。
- **狀態**：已處理（2026-12-08）

### `macos.webkit.display-asleep-no-mouse`

- **平台**：macOS 26.7.1，Playwright 1.65.2（WebKit 2370）；2026-12-10 在 quasar 量到
- **使用者看到什麼**：派到 Mac 的瀏覽器測試（`web:test-browser` 的 macOS (WebKit)）與點擊測試裡，用到滑鼠的項目失敗（滑鼠停住出小卡、選單第二層、按下狀態列的格子…），沒人在電腦前時（半夜、螢幕熄了）才失敗，有人在用時又會過。
- **原因**：螢幕熄掉時，無頭的 WebKit 收不到 Playwright 送的滑鼠移動（頂層頁面只剩 click），Vitest 測試頁的 iframe 裡連 click 也沒有。螢幕亮著（`caffeinate -d -u`）時都收得到。螢幕鎖著但亮著的情況沒有量到。
- **怎麼偵測**：在 Mac 上 `pmset displaysleepnow` 之後，用 Playwright 的 WebKit 開一頁、`page.mouse.move`，頁面收不到 `pointermove`；同一段放在 `caffeinate -d -u` 底下就收得到。
- **怎麼處理**：跑瀏覽器測試與點擊測試的程式在 Mac 上自己讓螢幕保持亮著，跑完就放開：`scripts/lib/display-awake.mjs` 的 `keepDisplayAwake()` 起一個綁著這個程序的 `caffeinate -d -u -w <pid>`；Vitest 的瀏覽器測試由 `web/scripts/browserTestsSetup.mjs`（global setup）呼叫，點擊測試在開瀏覽器前（`scripts/fixtures/tap-targets/lib.mjs` 的 `browserFor`）呼叫。
- **狀態**：已處理（2026-12-10）

## 全部平台

### `all.tailscale.port-taken`

- **平台**：全部；首次遇到 2026-10-20
- **使用者看到什麼**：裝完之後原本的另一個服務（例如另一個網站）連不上，或 Hestia 的網址開到別的東西。
- **原因**：tailnet 的 HTTPS 埠（預設 443）已經轉發給其他服務。
- **怎麼偵測**：安裝腳本在建置與更換服務之前，先讀 `tailscale serve status`。
- **怎麼處理**：已處理。埠被占用時，安裝在動到任何東西前就停下，請你用 `--tailscale-https-port` 換一個埠（例如 8443）。
- **狀態**：已處理

### `all.tailscale.serve-cli-json`

- **平台**：全部（有 Tailscale 的主機）；實測 Tailscale 1.104.1（macOS 26，App 的 CLI `/usr/local/bin/tailscale`），2026-11-11
- **使用者看到什麼**：Tailscale 升版後，開發伺服器的「分享到 tailnet」可能失敗（「Tailscale 沒有分享成功」），或分享的網址在清單裡消失。
- **原因**：開發伺服器（`docs/specs/dev-servers.md` §6.1）讀 `tailscale status --json`（`BackendState`、`CertDomains`）與 `tailscale serve status --json`（`TCP`、`Web["<名稱>:<埠>"].Handlers["/"].Proxy`），並執行 `tailscale serve --bg --yes --https=<埠> <目標>`、`tailscale serve --yes --https=<埠> off`。這些 JSON 欄位與指令格式是 CLI 的輸出，Tailscale 沒有當成正式介面承諾不變。
- **怎麼偵測**：`api/test/host-platform-tailscale.test.ts`（`tailscale status --json`）與 `api/test/extensions/dev-servers/tailscale-serve.test.ts`（`serve status`）用實際抓下的輸出（`api/test/fixtures/tailscale/1.104.1/`，主機與 tailnet 名稱已換掉）測解析；升版後抓新的樣本加一個資料夾重跑。執行時讀不懂的輸出不會猜：狀態讀不到就不提供分享（「Tailscale 沒有在執行」），`serve` 之後讀不到自己的對應就當作失敗、不記錄。
- **怎麼處理**：已處理。`tailscale status --json` 只在 `api/src/host-platform/tailscale.ts` 讀與解析（SSH 連結的位址、主機軟體的版本也用它），`serve` 的呼叫與解析只在 `api/src/extensions/dev-servers/tailscale-serve.ts` 一處；只管 Hestia 自己記錄的對應（埠與目標都要一樣才移除），不碰 Hestia 本身的 serve（例如 8443、8748）或使用者自己設的。2026-11-11 在 quasar 實測：分享一個臨時的 `python3 -m http.server`、從 tailnet 網址打開（200）、停止分享後 `tailscale serve status --json` 和分享前一字不差。
- **狀態**：已處理

### `web.chromium.local-network-access`

- **平台**：Chrome 等 Chromium 瀏覽器的網頁版（實測 Chrome 155，macOS）；首次遇到 2026-10-22
- **使用者看到什麼**：打開一個新的前端網址（例如把開發版前端搬到另一個子網域）後，新增主機或登入一直失敗，像是連不上後端；同一個後端用舊網址開卻正常。
- **原因**：後端只在 Tailscale 裡（`100.x` 位址），Chromium 把它當成區域網路。公開網站要連區域網路位址，必須先由使用者允許「區域網路存取」，而這個權限是**每個網站各自記**的：舊網址允許過，新網址要重新允許。沒允許（或詢問被略過、按過封鎖）時，請求在送出前就被擋下，主控台寫 `Permission was denied for this request to access the 'local' address space`，網頁只拿到 `Failed to fetch`，和後端關機、CORS 不符看起來一樣。
- **怎麼偵測**：請求失敗本身看不出原因。登入頁在連線失敗（`TypeError`）時再看兩件事：瀏覽器是 Chromium（`navigator.userAgentData.brands` 有 `Chromium`），以及 `navigator.permissions.query({ name: 'local-network-access' })` 的結果；不是 `granted`、或瀏覽器不認得這個權限名稱時，就當作可能是這個原因（`web/src/shell/connect/loginError.ts`）。從主機端看後端正常（`curl` 本機與 ts.net 網址都回 200、CORS 預檢正確）。
- **怎麼處理**：在那個網址允許區域網路存取後重新整理：點網址列左邊的圖示 →「網站設定」→「區域網路存取權」改成「允許」（或 Chrome 設定 →「隱私權和安全性」→「網站設定」→「其他權限」→「區域網路存取權」）。App 不受影響。登入頁與新增主機的連線失敗訊息會提示這一步（介面文字 `login.error.chromiumLocalNetworkAccess`）；權限已經允許時照舊顯示一般的連線失敗訊息。
- **狀態**：有提示

### `linux.stat.f-is-filesystem`

- **平台**：Linux（GNU coreutils 的 `stat`）；Ubuntu 上首次遇到 2026-10-25
- **使用者看到什麼**：在 Linux 主機用 Android 的發布用金鑰建置（`scripts/publish-android.sh`、`scripts/install-app.sh --android`）時，密碼檔明明是 600，還是停在「要是 600：chmod 600 …」。
- **原因**：讀權限時先試 macOS 的 `stat -f %Lp`、失敗才用 Linux 的 `stat -c %a`。BSD 的 `-f` 是「指定輸出格式」；GNU 的 `-f` 是「顯示檔案所在的檔案系統」，一樣執行成功，只是印出檔案系統的資訊，所以永遠退不到 `stat -c`。以前 Android 金鑰只放在 Mac 上，沒有發現。
- **怎麼偵測**：`scripts/install-app.test.mjs` 的金鑰測試在 Linux 上跑。
- **怎麼處理**：已處理。先試 GNU 的 `stat -c %a`（BSD 不認得 `-c`，會失敗），再用 BSD 的 `stat -f %Lp`（`scripts/android-signing.sh`）。新寫的腳本照這個順序。
- **狀態**：已處理


### `linux.umask.group-writable`

- **平台**：Linux，umask `0002` 的主機（Debian／Ubuntu 的使用者私有群組預設）；pulsar 2026-11-05（非互動 ssh 與 heavy-run 的工作都是 `0002`）
- **使用者看到什麼**：在 pulsar 跑完整測試時，`api/test/ssh-access/authorizedKeys.test.ts`（5 項）與 `api/test/cli/sshAuthorize.test.ts`（3 項，「no link printed」）失敗，錯誤是 `file_mode: …/.ssh/authorized_keys`。quasar（umask `022`）都通過。
- **原因**：測試用 `writeFileSync` 建 `authorized_keys`，權限由 umask 決定：`0002` 時是 664（群組可寫）。程式照 sshd 的 StrictModes 拒絕群組可寫的檔案，這是對的；程式自己寫檔時會明確 `chmod`（`src/ssh-access/authorizedKeys.ts` 的 `writeAtomically`），所以只有測試的前置檔案受影響，正式行為不受影響。
- **怎麼偵測**：在 umask `0002` 的主機跑這兩個測試檔；`umask 022` 後同一組全部通過（2026-11-05 在 pulsar 實測）。
- **怎麼處理**：測試建 `authorized_keys`（和 `~/.ssh`）時給明確的權限（`writeFileSync(file, …, { mode: 0o600 })` 再 `chmodSync`，寫在兩個測試檔的 `writeKeyFile`），不依賴主機的 umask；正式程式的檢查沒有放寬。另外加了一項在 umask `0002` 下跑的測試：程式自己建的是 0700／0600，umask 留下的群組可寫檔案照樣拒絕。新的測試要建這個檔案時用 `writeKeyFile`。
- **狀態**：已處理（測試已修，2026-11-05；quasar 在 umask `022` 和 `0002`、pulsar 在 `0002` 都通過）

### `linux.net.dual-stack-bind`

- **平台**：Linux（`net.ipv6.bindv6only = 0`，預設）；pulsar 2026-11-05
- **使用者看到什麼**：`api/test/setup-loopback.test.ts` 的「another program holding the port on 127.0.0.1 doesn't answer for it」逾時，另外有一個 `listen EADDRINUSE: address already in use :::<port>` 的未處理錯誤。quasar 通過。
- **原因**：測試先讓一個程式在 `127.0.0.1:<port>` 聽，再讓 app 用 `listen(port)`（`::`）聽同一個 port，假設系統讓兩個都綁得上（macOS 是這樣）。Linux 的 `::` 預設同時接 IPv4，`127.0.0.1` 那個 port 已被佔用，所以失敗。這個測試重現的是 2026-10-27 在 macOS 上的狀況（Codex CLI 佔了 `127.0.0.1` 的 port），Linux 上這種情況本來就不會發生。
- **怎麼偵測**：在 Linux 跑這個測試檔。
- **怎麼處理**：測試裡的 app 改成只在 IPv6 上聽（`listen({ port, host: '::', ipv6Only: true })`），兩台都重現得出「`127.0.0.1` 被別的程式佔住」的情況，不用略過；`listen` 失敗會讓測試失敗，不再變成未處理的錯誤。被測的 `test/setup-loopback.ts` 在 Linux 沒有問題：supertest 用 port 0 讓系統挑，雙堆疊的 `::` 不會拿到 `127.0.0.1` 已被佔的 port。
- **狀態**：已處理（測試已修，2026-11-05；quasar、pulsar 都通過，沒有略過）

### `linux.jvm.localized-socket-errors`

- **平台**：Linux 主機的 JVM（OpenJDK 21.0.13.1，`LANG=zh_TW.UTF-8`）；pulsar 2026-11-22
- **使用者看到什麼**：完整測試的 `native:android-ssh-places` 沒過：`PlaceRaceTest#nothingAtEveryPlaceIsThatKindOfFailure` 預期 `connect_refused`，拿到 `connect_timeout`。quasar 通過。
- **原因**：JVM 的連線錯誤訊息用系統的 `strerror`，跟著主機語系翻譯（「連線被拒絕 (connect failed)」）；`Connector.classify` 看訊息裡有沒有 `refused` 來分辨被拒絕。Android 的訊息一律是英文，App 不受影響，只有在主機上跑的 JVM 測試會這樣。
- **怎麼偵測**：在語系不是英文的 Linux 主機跑 `scripts/ssh-tunnel-jvm-tests.sh PlaceRaceTest#nothingAtEveryPlaceIsThatKindOfFailure`。
- **怎麼處理**：`scripts/ssh-tunnel-jvm-tests.sh` 用 `LC_ALL=C` 跑 JVM，訊息和 Android 一樣是英文。
- **狀態**：已處理（2026-11-22，pulsar 通過）

### `all.tmux.missing-or-old`

- **平台**：Linux、macOS；沒有 root 的主機、RHEL 8 這類系統 tmux 比 3.0 舊的主機；2026-11-15
- **使用者看到什麼**：以前安裝腳本找不到 tmux 就停下，叫人 `sudo apt install tmux`；沒有 root 的人裝不下去。系統的 tmux 太舊（例如 2.7）時不會被擋，但 `tmux new-session -e`（3.0 起）會失敗。
- **原因**：tmux 官方只發原始碼，系統的套件管理員要 root。
- **怎麼偵測**：安裝腳本讀 `tmux -V`，比 `api/scripts/install/tmux.pin` 的 `TMUX_PIN_MINIMUM`（3.0）。
- **怎麼處理**：已處理。系統的沒有或太舊時，安裝腳本用鎖定版本、驗過 SHA-256 的 micromamba 從 conda-forge 裝一份鎖定版本的 tmux 到 `~/.local/share/hestia/tmux/`，寫進 `.env` 的 `HESTIA_TMUX_DIR`，服務與 `hestia` 指令都把它放在 `PATH` 最前面（`api/scripts/install/user-tools.sh` 的 `ensure_user_tmux`）。conda-forge 沒有這種 CPU 或連不到時才停下，並說明不用 root 的替代（從原始碼編譯放進 `~/.local/bin`）。
- **狀態**：已處理（2026-11-15；用假的 micromamba 測過流程，還沒在沒有 sudo 的真主機上跑過下載，見 `docs/plans/install-no-root.md`）

### `linux.systemd.linger-needs-admin`

- **平台**：Linux（systemd）；polkit 規定 `loginctl enable-linger` 要管理員的系統
- **使用者看到什麼**：安裝時問要不要登出後繼續執行，答是之後說要管理員權限；不開的話關掉 SSH，手機就連不到了。
- **原因**：使用者服務跟著使用者的 systemd 執行，最後一個登入結束時就停；linger 讓它一直跑，但能不能自己開由系統的 polkit 規則決定。
- **怎麼偵測**：安裝腳本用 `loginctl --no-ask-password enable-linger` 試，再讀 `loginctl show-user --property=Linger`。
- **怎麼處理**：有提示。印出給管理員跑的 `sudo loginctl enable-linger $USER`，以及不用 root 的替代：`--no-service`、在 tmux 裡前景執行（systemd-logind 預設 `KillUserProcesses=no` 時登出後繼續跑）、開機用自己的 crontab `@reboot`（安裝說明「沒有 root 的主機」）。之後打算讓安裝腳本自己設好這個替代。
- **狀態**：有提示

### `linux.tmux.login-records`

- **平台**：Ubuntu 24.04、tmux 3.4（連結 libutempter）；首次遇到 2026-11-22。macOS 的 tmux（Homebrew 3.8）沒有連結，不會發生
- **使用者看到什麼**：`last` 和 `who` 裡滿是 `tmux(<pid>).%N`，真正從外面登入的紀錄被埋在裡面；`uptime` 的使用者人數也跟著變多。pulsar 三週留下 14,341 筆：用量檢查約 1,500 筆，其餘大多是單元測試、點擊測試與 PR 檢查開的 tmux。
- **原因**：tmux 每開一個 pane，就經由 setgid utmp 的 helper（`/usr/lib/x86_64-linux-gnu/utempter/utempter`）寫一筆 utmp／wtmp。
- **怎麼偵測**：`last | grep -c 'tmux('`；某個 tmux server 會不會寫，看 `/proc/<server pid>/status` 的 `NoNewPrivs`（0 會寫）。
- **怎麼處理**：已處理。設了 no_new_privs 的程序拿不到 helper 的群組權限，tmux 就什麼都不寫、pane 照常運作。只加在沒有人在裡面打字的地方：
  - **用量檢查**：2026-12-24 起不開 tmux（ADR 0136），不再留下紀錄。
  - **測試與 CI**：`scripts/check-all.sh` 與點擊測試的 `run.sh` 在 Linux 上先試跑一次 `setpriv`，能用才在它底下重跑自己；fleet 的 CI 工作（dev-platform `fleet/lib/worker.sh`）在 Linux 上也在它底下跑。
  - **代價**：底下的程序不能用 sudo、ping、crontab 這類要提權的程式，而且會一路傳給它開出來的所有程式，包括留下來一直跑的背景程式。所以使用者自己的工作階段所在的主 tmux server 不加。在加了的地方開 Codex 一定要加 `--no-daemon`（Hestia 開的 Codex 一律如此）：沒有加，Codex 會開出帶著這個限制的背景程式，之後同一個帳號的 Codex 都連到它，裡面的 sudo 失效（2026-11-22 手動測試時發生過，已清掉）。
  - **實測**（2026-11-22，pulsar；用量檢查只跑 Claude，其他是測試與 CI 會碰到的）：Claude Code 2.1.325 的 `/status`、`/usage`、`/doctor` 與自動更新；Antigravity CLI 1.5.8 的 `/usage`、`/config`；Codex 0.171.0 的啟動、登入流程、`/status`、`/usage`、`/mcp`、`codex doctor` 與它自己的 Linux 沙盒（它本來就自己設 no_new_privs）。Codex 實際執行指令的背景程式（`codex app-server`）在這個限制下也照常：查額度（`account/rateLimits/read`）、執行指令（`command/exec`）正常，`git` 走 SSH 正常，只有 sudo 被擋（直接用它的協定驗，不經過 AI；和一般方式對照）。點擊測試照常：WebKit（Playwright webkit-2370，`iOS (WebKit)`、`iOS, two hosts (WebKit)`）通過；Playwright 內建的 Chromium 預設不開沙盒，不受影響。
  - 沒有 `setpriv` 或它不能用的主機照舊。
- **狀態**：已處理

## iOS App

### `ios.webkit.no-snapshot-gesture-off`

- **平台**：iOS App 的 `WKWebView`（WebKit 的行為；iOS Safari 沒有這個問題）；首次遇到 2026-10-21
- **使用者看到什麼**：在 App 裡從首頁打開設定，從左緣往右滑返回時，手指拉開的地方是一整片白，看不到首頁；放手後才換回首頁。頁面上的返回按鈕正常。
- **原因**：左緣右滑時，WebKit 滑開的是前一頁的「快照」，快照在離開那一頁、歷史紀錄往前走的那一刻拍下，而且只在 `allowsBackForwardNavigationGestures` 開著時才拍。App 原本在首頁把這個手勢關掉（首頁沒有可以回去的頁面），所以離開首頁時沒有快照，滑回首頁就只能畫白的。Safari 一直開著手勢，所以有快照。
- **怎麼偵測**：程式察覺不到（拍不拍快照沒有任何訊號），只能實機看。
- **怎麼處理**：已處理（網頁端，沒有改原生程式）。首頁不再關掉手勢，而是和 iOS Safari 一樣在起點擋掉：左緣 24 px 內開始的觸控在 touchstart 就 `preventDefault()`，從按鈕等控制項開始的不擋（`web/src/shell/navigation/nativeBackGesture.ts`）。對話頁為了網頁自己的左緣返回仍然關著手勢（它的返回按鈕伸進左緣，擋在起點會吃掉點擊），改成離開對話頁的那一刻（換頁的 `beforeEach`）先打開，換頁結束再設回該頁要的狀態，讓 WebKit 拍得到對話頁的快照。待實機確認。
- **狀態**：已處理

### `ios.webkit.safe-area-under-keyboard`

- **平台**：iOS App 的 `WKWebView`（`WKWebView` 一直是全螢幕，鍵盤蓋在上面）；使用者在 iPhone 上回報（2026-11-07）
- **使用者看到什麼**：鍵盤升起時，輸入框離鍵盤大約 46pt（應該 12pt）；修了第一版之後，收起鍵盤時輸入框跳一下。
- **原因**：鍵盤升起時 `env(safe-area-inset-bottom)` 仍然是 34pt（Home 指示條那一條），即使它已經被鍵盤蓋住；原生程式每一格送 `max(0, 安全區 − 被蓋住的高度)`，但網頁 2026-11-06 起（`60144fed`）不再用它，輸入框就一直替被蓋住的 Home 指示條留空間。第一版修正把這個值寫回 `<html>` 的自訂屬性，收鍵盤的最後 34pt 每一格都要重算整頁樣式，動畫卡住，看起來是跳動。
- **怎麼偵測**：程式察覺不到；`web/src/interactions/nativeViewport.spec.ts` 驗證每一格的高度與不寫 `<html>`，實際的距離要在手機上看。
- **怎麼處理**：已處理。安全區 token 維持裝置的值不改；網頁的高度在鍵盤蓋住那一條時多往下延伸被蓋住的那一段（`nativeViewport.ts`），讓開安全區的東西就停在鍵盤上，每一格只寫一次 `<body>` 的高度。
- **狀態**：已處理

### `ios.webkit.stale-overflow-scroller`

- **平台**：iOS App 的 `WKWebView`；在 iOS 27.0 模擬器重現（2026-10-31），使用者在 iPhone 上回報；iOS Safari 沒有驗證
- **使用者看到什麼**：一打開「新增工作階段」（路徑選取，輸入框自動聚焦、鍵盤升起），清單用手指拖不動；短短一拖會被當成點一下，鍵盤收起、選單跳回原本的高度，之後才拖得動。
- **原因**：選單在滑入動畫還沒結束時就因為鍵盤升起而改變大小，WebKit 留著改變大小前建好的原生捲動區。手指拖動時瀏覽器不接手捲動（沒有 `pointercancel`、沒有 scroll），短的拖動就照點擊處理、把焦點從輸入框拿走。同樣開著鍵盤，沒有滑入動畫、或鍵盤在選單停好之後才升起，都拖得動；把清單的捲動區重建一次（overflow 暫停一個畫面）也立刻恢復。
- **怎麼偵測**：程式察覺不到；原生介面測試 `testNewSessionPickerScrollsRightAfterOpening`（`web/ios/App/NativeUITests/`，`scripts/test-native-ui.mjs --ios`）在模擬器上重現與驗證。
- **怎麼處理**：已處理（繞道）。ui-vue 0.90.0 的 `BottomSheet` 滑入結束時把裡面正在捲動的區域重建一次（`overlays/refreshScrollers.ts`：overflow 停一個畫好的畫面再還原，捲動位置不變）。WebKit 修好後拿掉：拿掉之後上面的測試仍然通過就可以拆。
- **狀態**：已處理

### `ios.webkit.focus-while-sheet-opens`

- **平台**：iOS App 的 `WKWebView`；在 iOS 27.1 模擬器重現（2026-12-05），使用者在 iPhone 上回報
- **使用者看到什麼**：在新工作階段點資料夾，第一次打開的選單（輸入框自動聚焦、鍵盤跟著升起）裡，專案清單用手指拖不動；先點別處讓鍵盤收起、再點輸入框叫出鍵盤，就拖得動。
- **原因**：選單放上畫面的那幾個畫面裡就把焦點給輸入框，鍵盤在那時升起，之後 WebKit 不接手這個選單裡清單的拖動（沒有 `pointercancel`、沒有 scroll）。和 `ios.webkit.stale-overflow-scroller` 不同：關掉滑入動畫一樣會發生，鍵盤停好後把捲動區重建（overflow 暫停、選單或清單改變 1px 大小）都沒用；只有焦點在選單停好之後才給（點輸入框，或程式在約 0.3～0.8 秒後聚焦）才正常。
- **怎麼偵測**：程式察覺不到；原本由原生介面測試 `testFolderSwitcherScrollsOnFirstOpen` 在模擬器上重現，2026-12-19 隨換資料夾的選單一起拿掉（`docs/plans/project-roots.md` 第 7 步）。資料夾選取在手機上打開時不再聚焦，`testNewSessionPickerScrollsRightAfterOpening` 驗證打開後就拖得動；搜尋模式由 `testPickerSearchModeScrollsItsLastRowAboveTheKeyboard` 驗證。
- **怎麼處理**：已處理（繞道）。手機的 sheet 不在打開時聚焦輸入框，`SheetOrDialog` 在選單停好後（`web/src/components/overlays/sheetFocus.ts`，`durationMs.slow`，一個不到 1 秒的計時器，WebKit 仍算是打開它的那次點擊，所以鍵盤會升起）才聚焦；使用者已經點了同一個選單裡別的輸入框就不搶。路徑選取自己讀完資料夾後的聚焦，在手機上也等到那時（`usePathField` 的 `firstFocusAfterMs`）。WebKit 修好後拿掉：改回打開時聚焦，上面的測試仍然通過就可以拆。
- **狀態**：已處理

### `ios.webkit.held-touch-hover`

- **平台**：iOS App 的 `WKWebView`；在 iOS 27.0 模擬器重現（2026-10-31），使用者在 iPhone 上回報
- **使用者看到什麼**：手指按著清單一下再滑，捲動途中手指底下那一列一直是按下去的背景色。
- **原因**：WebKit 把按著不放的手指底下的元素同時當成 `:hover` 和 `:active`，清單開始捲動後也不拿掉；短的拖動被當成點一下時，接著送的滑鼠事件還會讓 `:hover` 留在那一列。路徑選取的列寫了沒有限定滑鼠的 `.dir-picker__row:hover`，所以亮了（點擊守衛自己的 `data-pressed` 在捲動時已經熄掉）。
- **怎麼偵測**：原生介面測試 `testScrollingThePickerListPressesNoRow` 在捲動途中讀每一列的背景色與 `:hover`／`:active`。
- **怎麼處理**：已處理。按下與指向的樣式只有一條規則（interactions-vue 0.17.0 的 README 與 `pressStyleViolations`）：按下只用 `[data-pressed]`，`:active` 只當沒有守衛時的退路，`:hover` 只寫在 `@media (hover: hover) and (pointer: fine)` 裡。`web/src/interactions/pressStyles.spec.ts` 與 ui-vue 的 `test/pressedContract.test.ts` 擋住違規，沒有例外清單。
- **狀態**：已處理

### `ios.webkit.caret-under-fixed-sheet`

- **平台**：iOS App 的 `WKWebView`；使用者在 iPhone 上回報，iOS 27.1 模擬器重現（2026-12-25）；iOS Safari 沒有驗證
- **使用者看到什麼**：從底部滑出的面板（例如「重新命名主機」）裡，點進輸入框有外框、鍵盤也開著，但沒有游標；打字之後也沒有。對話的輸入框正常。
- **原因**：面板 `position: fixed`，外面又包了一層也是 `position: fixed`、只用來傳高度的框。WebKit 把游標畫在外面那一層，被面板自己的底色蓋住。在模擬器上逐項關掉樣式比對：把外框改成不定位，或讓輸入框、面板內容自成一層（`will-change: transform`），游標就出現；改 `overflow`、`isolation`、`pointer-events`、`user-select`、拿掉遮罩都沒用。
- **怎麼偵測**：原生介面測試 `testRenamingAHostShowsTheCaret`（`web/ios/App/NativeUITests/`，`scripts/test-native-ui.mjs --ios`）：點進欄位後與打字後連拍畫面，找欄位裡游標的顏色。
- **怎麼處理**：`@maderaojen/ui-vue` 0.153.1 的 `BottomSheet` 把外框改成 `display: contents`，所有底部面板一起生效；套件的 `BottomSheet.browser.spec.ts` 檢查面板外面沒有自成一層的框。自己寫有輸入框的浮層時，不要在有底色的 `position: fixed` 外面再包一層 `position: fixed`。
- **狀態**：已處理（2026-12-25），待使用者在 iPhone 上確認

### `ios.webkit.stale-caret-in-card`

- **平台**：iOS App 的 `WKWebView`；使用者在 iPhone 上回報，iOS 27.1 模擬器重現（2026-11-06）；iOS Safari 沒有驗證
- **使用者看到什麼**：一大段文字貼上後變成物件，游標畫在物件左側，不在下面的輸入框裡。直接打字的話，字會出現在輸入框裡，游標也跟著歸位。
- **原因**：物件原本放在輸入框所在的卡片裡、輸入框上方。物件出現時卡片往上長，輸入框在畫面上沒動，在卡片裡卻往下移了；WebKit 仍照輸入框在卡片裡的舊位置畫游標（偏移量剛好等於輸入框在卡片裡的位移）。試過都沒用：同一位置重設選取範圍、blur＋focus、暫時改文字再改回、跨畫面加零寬字元、原生外掛的 `inputDelegate.textWillChange`／`textDidChange`、讓輸入框的 overflow 停一個畫面重建捲動元件。只有使用者真的輸入才會更新。
- **怎麼偵測**：原生介面測試 `testPastedCardLeavesTheTextBoxWhereItWasInTheCard`（`web/ios/App/NativeUITests/`，`scripts/test-native-ui.mjs --ios`）：貼成物件前後，量輸入框在卡片裡的位置。
- **怎麼處理**：避開。物件列改放在卡片正上方（`web/src/components/chat/ChatComposer.vue`，和方向鍵那排一樣 Teleport 到卡片上方），輸入框在卡片裡永遠不移動；送出時清掉物件也就不再讓游標跑掉。展開成全螢幕編輯時物件列仍在卡片裡（卡片蓋住上方），那時仍可能出現。WebKit 修好後可以搬回卡片裡：搬回去之後在模擬器看游標正確，再把測試改成檢查游標。
- **狀態**：已處理（2026-11-06）

### `ios.keyboard.bar-paste-stuck-ime`

- **平台**：iOS 的 `WKWebView`（Hestia Dev App，Capacitor 8）與 Safari；在 iPhone 15、iOS 18.7 上重現（2026-11-05），chatgpt.com 在 Safari 一樣，原生 App 沒有
- **使用者看到什麼**：用鍵盤上方列的貼上按鈕（不是長按選單）貼上之後，接著打注音不會出現選字，而是直接插入「ㄨ」這類符號；下一個鍵還會把剛才的內容再貼一次。收起鍵盤再打開就恢復。
- **原因**：卡住的是鍵盤和 WebKit 內容視圖（`WKContentView`）之間的輸入工作階段，不是 WebKit 插入文字的方式：頁面能做的（同一個 task 裡 blur＋focus、`setSelectionRange`、切換 `readOnly`／`inputmode`、攔下貼上自己插入）都沒用。實機測試（2026-11-06，內部的輸入法測試頁）證實，在當下有鍵盤的 `WKContentView` 上依序呼叫 `inputDelegate.textWillChange(view)`、`textDidChange(view)`，鍵盤會重新讀一次文字而恢復組字；`reloadInputViews`、`unmarkText` 沒用。
- **怎麼偵測**：貼上（`insertFromPaste`）之後，或注音的鍵以沒有組字的 `insertText` 送來（判斷在 `web/src/lib/util/ime.ts` 的 `isZhuyinKey`）。
- **怎麼處理**：iOS App（Hestia 與 Hestia Dev）已繞過：每次貼進輸入框之後，或注音的鍵沒有組字時（100ms 內最多一次），`web/src/native/imeKeyboardRefresh.ts` 請原生外掛（`web/ios/App/App/ImeResetPlugin.swift` 的 `notifyTextChanged`）通知鍵盤文字改了；鍵盤不收起、不會再貼一次。呼叫失敗記為問題代碼 `ime.refresh-failed`。第一版裝上後完全沒作用：`registerPlugin` 回傳的 Capacitor 代理物件連 `then` 都當成原生方法，從 async 函式回傳它會讓 `await` 永遠等不到；改成包一層普通物件（`plainPlugin`）才生效，`imeKeyboardRefresh.spec.ts` 有回歸測試。Safari 和網頁版沒辦法修：卡住的狀態在鍵盤裡，頁面碰不到，只能收起鍵盤再打開。拆除條件：iOS 不再在鍵盤列貼上後卡住時（用內部的輸入法測試頁重測確認），拿掉 `imeKeyboardRefresh.ts` 與外掛（拆法寫在兩個檔案的開頭）。
- **狀態**：部分處理（2026-11-06）：iOS App 已繞過，使用者實機確認（Hestia Dev build 3060）；Safari／網頁版維持原狀

### `ios.webkit.no-select-while-typing`

- **平台**：iOS 的 `WKWebView`（Hestia／Hestia Dev App）與 Safari；iPhone 15、iOS 18.7（2026-11-06），chatgpt.com 在 Safari 一樣；Claude 等原生 App 沒有
- **使用者看到什麼**：輸入框有焦點、鍵盤開著時，長按對話裡的文字不會開始選字，只能上下捲動。先點輸入框以外的地方收起鍵盤，再長按就能選。
- **原因**：WebKit 在有輸入焦點時，長按非輸入區的文字不開始選取；原生 App 是自己收起鍵盤再開始選字。頁面能做的只有在長按時收起鍵盤，但同一次按壓不會接著變成選字，還是要再按一次。
- **怎麼偵測**：程式察覺不到，只能實機看。
- **怎麼處理**：不處理（2026-11-06 決定）。試過「長按時收起鍵盤」，因為同一次按壓接不上選字，而點輸入框外面本來就會收起鍵盤，沒有多出好處，已拿掉。使用者的做法：點輸入框以外的地方收起鍵盤，再長按選字。
- **狀態**：只記錄

### `ios.webkit.file-menu-at-last-touch`

- **平台**：iOS 的 `WKWebView`（Hestia／Hestia Dev App）；使用者在 iPhone 上回報（2026-11-06），iOS 27.1 模擬器重現；Safari 用同一個 WebKit 上傳面板，應該一樣，沒有驗證
- **使用者看到什麼**：輸入框有焦點、鍵盤開著時點上傳，系統的選單（照片圖庫／拍照／選擇檔案）出現後鍵盤收起、輸入框落到底部，選單卻留在原來的高度，離上傳按鈕很遠。
- **原因**：`<input type="file">` 的選單由 WebKit 的上傳面板（`WKFileUploadPanel`）畫在 WebView 最後一次被點的位置，不是 input 的位置。模擬器量過：input 在底部（y 802），選單仍停在 454–496。延後開啟（等鍵盤收完再 `click()`）也沒用，最後一次點擊的位置還是半空中的那一點。
- **怎麼偵測**：原生介面測試 `testUploadMenuStaysBesideTheButtonAndOpensThePhotoPicker`（`web/ios/App/NativeUITests/`，`scripts/test-native-ui.mjs --ios`）：鍵盤開著時點上傳，量選單是否就在上傳按鈕旁邊，並打開照片選擇器再取消。
- **怎麼處理**：iOS App 不用系統的選單：上傳按鈕改開 Hestia 自己的選單（照片圖庫、拍照、選擇檔案），選了才由原生外掛（`web/ios/App/App/FilePickerPlugin.swift`，網頁端 `web/src/native/filePicker.ts`）打開照片、相機或檔案 App，選好的檔案複製到 App 的暫存資料夾給網頁讀。外掛不在時（網頁、Android、舊版 App）照舊用 `<input type="file">`。Safari 與網頁版沒辦法改，選單位置由 WebKit 決定。拆除條件：WebKit 改成把選單放在 input 旁邊時，拿掉外掛（拆法寫在外掛開頭）。
- **狀態**：部分處理（2026-11-06）：iOS App 改用自己的選單，選單位置與選圖使用者實機確認（Hestia Dev build 3092）；Safari／網頁版維持原狀

### `ios.webkit.long-press-selects-nearby`

- **平台**：iOS 的 `WKWebView`（Hestia／Hestia Dev App）與 Safari；使用者在 iPhone 上回報（2026-11-09）。Android 的 WebView 長按會送 `contextmenu`、也會開始選字，同一套處理。
- **使用者看到什麼**：長按有自己選單的地方（工單、工作階段、整理板的項目、送出按鈕），選單出來時畫面閃一下（使用者：「他會讓畫面閃爍一下」）。App 的長按還可能跳出連結預覽。
- **原因**：兩件事疊在一起，時間都在按下後約 0.5 秒。(1) 被按的元素不能選時，iOS 會改選附近找得到的字；舊的做法是取消 `selectstart`、在 `selectionchange` 時清掉選取，只能在選取已經出現之後才清，所以可能先畫出一格選取（與放大鏡）再消失。(2) Hestia 自己的順序（Playwright WebKit／Chromium 逐格紀錄，2026-11-09）：100ms 按下的灰底（`--color-bg-subtle`），480ms 浮起時底色一下子換成較亮的面板色並加陰影，接著底部選單的遮罩在 180ms 內把整頁（包括浮起的那一列）壓暗——亮一下再暗，就是閃。遮罩在 `<body>` 那一層，列在面板的堆疊裡，沒辦法把列放到遮罩上面。
- **怎麼偵測**：`web/src/interactions/longPressSurfaces.spec.ts`：用了 `useLongPress` 或 `@contextmenu` 的元件都要標 `data-long-press`。(1) 只能實機或模擬器真的長按才看得到，Playwright 送的觸控不會讓 WebKit 開始選字。
- **怎麼處理**：有自己長按的元素標 `data-long-press`，規則只有 `web/src/design-system/tokens/global.css` 的一條（不能選、沒有長按選單、不能拖圖，裡面的輸入框照舊）。按住的這段時間整頁也不能選：interactions-vue 0.18.0 的按壓守衛從按下到放開後 300ms 在 `<html>` 加 `data-press-active`，它自己放進一條規則；原本的清除留著當退路。工單只有標題那一行是長按的地方，展開後的內容可以選取、複製。浮起時保留按下的灰底、陰影與放大跟遮罩同時間淡入，不再先變亮。iOS App 關掉連結預覽（`capacitor.config.ts` 的 `ios.allowsLinkPreview: false`；連結本來就經過 Hestia 自己的確認）。Android 的 WebView 沒有連結預覽，不用關。2026-11-13 起整個 App 預設不能選字、沒有系統的 callout，可以複製的內容（對話、終端機、輸入框、程式碼、金鑰、交接摘要、檔案、工單細節……）明確標出來，規則同樣只在 `global.css`（盤點與規則見 `docs/specs/text-selection.md`，`web/src/interactions/textSelection.spec.ts` 擋元件自己寫 `user-select`）。
- **狀態**：部分處理（2026-11-09）：規則、守衛與自己的閃動已改，Playwright 確認浮起時底色不再跳；iOS 實機（或模擬器真的長按）確認不再選到旁邊的字、不再閃，還沒做。關掉連結預覽要重建 App 才生效。

### `ios.webkit.layer-dropped-after-slide`

- **平台**：iOS 的 `WKWebView`（Hestia／Hestia Dev App）與 Safari；使用者在 iPhone 上回報（2026-11-12）。
- **使用者看到什麼**：「手機上session清單那顆搜尋，在開啟或關閉sidebar時，他到點時，上面的icon會先消失再出現」。旁邊同樣是毛玻璃的「新工作階段」按鈕不會。
- **原因**：開關側邊欄時，被推開的頁面（`.app-main`）用 `transform` 滑動；WebKit 為這段動畫給它一個自己的合成圖層，動畫一結束就拿掉，頁面上已經是獨立圖層的東西（毛玻璃的 `backdrop-filter`）重新排一次。搜尋圓鈕的放大鏡不在毛玻璃元素裡，而是疊在它上面的兄弟元素（ui-vue `ExpandingSearch` 的 `__toggle` 疊在 `__surface` 上），重新排的那一格先畫了玻璃、還沒畫上面的圖示；「新工作階段」的圖示在毛玻璃元素自己裡面，跟著同一層畫，所以不閃。依 WebKit 的合成規則推斷，Playwright 的 WebKit 錄影與截圖抓不到這一格，還沒在實機逐格確認。
- **怎麼偵測**：點擊測試「sidebar under the page」（`scripts/fixtures/tap-targets/scenarios/sidebarLayers.mjs`）檢查 `.app-main` 在收起與打開時都宣告 `will-change: transform`。閃動本身只有實機看得到。
- **怎麼處理**：`.app-main` 一直宣告 `will-change: transform`（`web/src/phone/PhoneAppShell.vue`），靜止時也保有自己的圖層，滑到定位不再拆圖層。副作用：它一直是裡面 `position: fixed` 的定位框，和打開時一樣；它和螢幕同一個框（`body` 固定在螢幕上），位置不變。拆除條件：WebKit 動畫結束不再重排疊在毛玻璃上的內容時，可以拿掉。
- **狀態**：已處理（2026-11-12）；待 iPhone 實機確認不再閃

### `ios.webkit.keyboard-frame-oversized-inset`

- **平台**：iOS 的 Hestia／Hestia Dev App（`WKWebView`，`Keyboard.resize: None`，鍵盤高度由 `HestiaBridgeViewController.swift` 每一格送給網頁）；使用者在 iPhone 上回報（2026-11-14，一天數次）。
- **使用者看到什麼**：「感覺整個app都變高了，底部都不見了」；輸入框和側邊欄底部都在螢幕外，轉向、開關鍵盤都沒有好，重開 App 才恢復。
- **原因**：網頁把 `body` 的高度設成原生送來的高度，加上被鍵盤蓋住的那段 Home 條（底部安全區域）。那段的高度原本記成「看過最大的」，只增不減；原生算它的方法（`webView.safeAreaInsets.bottom − (webView 高度 − 鍵盤上緣)`）在 iOS 暫時改變 WebView 形狀的那一刻（推斷是 App 切換器的快照、蓋在 App 上的系統畫面）會算出遠大於 34pt 的值，記下之後每一格都加上它，`body` 一直比螢幕高（單元測試重現：一次 493 之後是 1311px，螢幕 852）。哪個系統動作送出這個值還沒在實機確認。
- **怎麼偵測**：`web/src/interactions/nativeViewport.spec.ts` 的「one oversized frame…」；內部建置的「對話頁回到前景」紀錄（`web/src/internal/chat-probe/`）在畫面比螢幕高時記下並提示，觀察清單 W20。
- **怎麼處理**：`web/src/interactions/nativeViewport.ts`：那段的高度改成「最近一次鍵盤收起時送來的」，而且不超過裝置自己的底部安全區域（`env(safe-area-inset-bottom)`）；`body` 的高度永遠不超過視窗高度。只改網頁，裝好的 App 不用重建。
- **狀態**：已處理（2026-11-14）；待 iPhone 實機一段時間沒再發生

### `ios.keychain.default-access-group`

- **平台**：iOS App（Hestia、Hestia Dev），加入 Notification Service Extension 時（2026-11-10）；依 Apple 的 Keychain 文件，還沒在實機上看過
- **使用者看到什麼**：沒處理的話看不到任何不同，但 App 存的主機清單與登入、SSH 的密碼與金鑰會存進和 extension 共用的 Keychain group，extension 讀得到。
- **原因**：App 的 entitlements 有 `keychain-access-groups` 時，沒指定 group 的 Keychain 項目存進清單裡的第一個 group。Hestia 的主機清單（`@aparajita/capacitor-secure-storage`）和 SSH 外掛都不指定 group。另外 `$(AppIdentifierPrefix)` 只在簽章時才有值，Info.plist 拿不到，group 名稱改用 Team ID（這個帳號的 App ID prefix 就是 Team ID）。
- **怎麼偵測**：看 `web/ios/App/App/App.entitlements`：`keychain-access-groups` 第一個要是 App 自己的 `$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)`。
- **怎麼處理**：App 的 entitlements 先列自己的 group、再列共用的 `<Team ID>.<bundle id>.push-notices`；通知金鑰（`NotificationService/PushNoticeStore.swift`）明確指定共用的 group。extension 的 entitlements 只列共用的 group。
- **狀態**：已處理

### `ios.app.background-suspends-forwards`

- **平台**：iOS App（Hestia Dev，手機的轉發到這台，2026-11-11）；Android App 在背景能撐久一點，但系統一樣可能停掉。依 Apple 的 App 生命週期文件與既有的 SSH 通道行為，還沒在實機上看過轉發的情況
- **使用者看到什麼**：在手機上把開發伺服器「轉發到這台」，切到 Safari 或別的 App 打開 `http://127.0.0.1:<埠>/`，一開始可以，過一陣子就打不開；回到 Hestia 才又接上。
- **原因**：iOS 在 App 進背景後很快暫停它（沒有一般 App 可以用的「背景保持網路連線」），SSH 連線和手機上聽著的埠都跟著停；Hestia 的 SSH 通道本來就在背景時暫停、回前景時重新連上（`TunnelManager.swift` 的背景處理）。
- **怎麼偵測**：開發伺服器的畫面寫「轉發已經停了」，或 `getForwards` 回的清單少了那一個。
- **怎麼處理**：手機上不把轉發的網址丟給瀏覽器，而是在 App 裡打開（`web/src/features/dev-servers/DevServerView.vue`，規格 `docs/specs/dev-servers.md` §6.3），Hestia 留在前面轉發就一直活著。通道在背景暫停時關掉轉發的監聽，回前景時在同一個本機埠開回來；開不回來時畫面說明並提供再轉發一次。畫面下方提示「轉發只在 Hestia 開著時有效」。
- **狀態**：已處理（程式與單元測試，2026-11-11）；實機上切背景再回來的情況還沒驗。

### `ios.webkit.glass-icon-during-slide`

- **平台**：iOS 的 WebKit（Safari 與 Hestia App 的 WKWebView）；2026-11-13 在 iOS 27.1 模擬器的 Safari 錄影、逐幀看到，桌機的 WebKit（Playwright）重現不出來
- **使用者看到什麼**：手機打開或關上側邊欄時，首頁底部搜尋鈕的放大鏡整段滑動都不見，只剩模糊的玻璃圓；停下約 80 毫秒後才出現，看起來像「先消失再出現」。
- **原因**：側邊欄開關時整個首頁（`.app-main`）用 `transform` 滑動，iOS 交給 GPU 的圖層去跑。搜尋鈕的毛玻璃畫在一個獨立的底層元素（ui-vue `ExpandingSearch` 的 `__surface`，有 `backdrop-filter`），放大鏡是它後面的兄弟元素、沒有自己的圖層；動畫期間毛玻璃的圖層蓋在它上面，動畫結束重新合成後才回來。DOM 上圖示一直在、透明度一直是 1；關掉毛玻璃就不會。
- **怎麼偵測**：程式察覺不到，要看畫面：iOS 模擬器開點擊測試的假主機（Safari 開 `http://127.0.0.1:<埠>/?platform=ios`），`xcrun simctl io booted recordVideo` 錄下開關側邊欄，逐幀看搜尋鈕。
- **怎麼處理**：ui-vue 0.118.0 起，`ExpandingSearch` 用 `glass` 時，圓鈕與 `beside` 的內容各自有合成圖層（`will-change: transform`），畫在毛玻璃上面；修前修後都在模擬器逐幀確認。libs 的瀏覽器測試檢查這個樣式。之後別的毛玻璃底上疊兄弟元素、而祖先會用 `transform` 滑動的，也照這樣給上面的元素自己的圖層。
- **狀態**：已處理（2026-11-13）；待實機確認

### `ios.capgo.reload-encodes-address`

- **平台**：iOS App（Hestia Dev，網頁熱更新外掛 `@capgo/capacitor-updater` 8.54.2，`keepUrlPathAfterReload: true`）；在這台 Mac 的 Foundation 實測 `URLComponents` 的行為（2026-12-05），實機上由使用者回報的現象對上
- **使用者看到什麼**：進出預覽或熱更新之後，新工作階段頁的資料夾變成 `%252FUsers%252F…`；從那一頁開的工作階段資料夾存錯，它的通知標題也是這一串。
- **原因**：外掛重新載入網頁時照原本的網址重建：`urlComponents.query = currentURL.query`。`URL.query` 給的是還編碼著的字串，`URLComponents.query` 的 setter 卻當它沒編碼，`%` 再編一次成 `%25`；每重新載入一次多一層，fragment 也一樣。9.0.2 還是同樣的寫法。
- **怎麼偵測**：網址的查詢參數出現 `%25`；後端的 `session-events.jsonl` 有 `cwd` 不是 `/` 開頭的建立紀錄。
- **怎麼處理**：用 patch-package 改外掛（`web/patches/@capgo+capacitor-updater+*.patch`，`npm ci` 時 `postinstall` 套上）：改用 `percentEncodedQuery`、`percentEncodedFragment` 照原樣放回。patch 只改 iOS 的程式，所以只算進 iOS 的原生指紋，合併後只重建 iOS 的 Hestia Dev。網頁端讀新工作階段的資料夾時把多編的解回來（`web/src/lib/launch/draft.ts` 的 `readDraft`），後端建立工作階段時只收絕對路徑（`api/src/routes/sessions.ts`）。外掛升版時 patch 套不上 `npm ci` 會失敗：上游修好就刪掉 patch，沒修就照新版重做。
- **狀態**：已處理（2026-12-05）；要重裝 Hestia Dev，待實機確認

## Android App

### `android.fcm.notification-skips-app`

- **平台**：Android App 的 Firebase Cloud Messaging；做背景先拿內容時（2026-11-10）依 FCM 文件
- **使用者看到什麼**：沒處理的話，App 在背景時收到的提醒只會是一般文字，App 沒有機會先向主機拿內容。
- **原因**：FCM 的訊息帶 `notification`（含 `android.notification`）時，App 在背景由系統直接顯示，不呼叫 App 的 `onMessageReceived`；只有 data message 會叫醒 App 的 messaging service。另外同時只能有一個 service 收 `com.google.firebase.MESSAGING_EVENT`，`@capacitor-firebase/messaging` 自己帶了一個。
- **怎麼偵測**：程式察覺不到；看 relay 送出的內容（`push-relay/src/fcm.ts`）與合併後的 manifest。
- **怎麼處理**：relay 對標了 `appFetches` 的提醒，給 Android 只送 data（舊 App 不會收到這種：訂閱時帶 `appFetches` 的才是有背景程式的 App；不認得通知鑰匙的舊主機，App 照舊訂 `reminders: 2`，relay 當成同一件事）。App 的 manifest 拿掉外掛的 service（`tools:node="remove"`），換成 `HestiaMessagingService`，其他訊息照舊交給外掛。使用者強制停止 App 後收不到 data message，這是 Android 的限制，再打開 App 就恢復。
- **狀態**：已處理

### `android.fcm.plugin-service-internals`

- **平台**：Android App 的 `@capacitor-firebase/messaging` 8.5.2（package.json 鎖死這一版）；2026-11-10 對過原始碼
- **使用者看到什麼**：沒處理的話，升級外掛後可能出現：換了推播 token 主機不知道、外掛新接的事（例如被刪掉的訊息）App 不處理，或點了 App 自己畫的通知沒有打開對應的畫面。
- **原因**：App 為了先拿內容換掉了外掛的 service（見 `android.fcm.notification-skips-app`），所以靠的是外掛沒寫進文件的內部：service 的 class 名稱、它只轉交 `onNewToken`／`onMessageReceived`、`FirebaseMessagingPlugin` 的這兩個 `public static` 方法，以及外掛把帶 `google.message_id` 的 intent 當成點了通知（`handleOnNewIntent`）。這些都可能在新版默默改掉。
- **怎麼偵測**：`web/scripts/check-firebase-messaging.mjs` 讀裝好的外掛逐項比對，對不上就列出哪裡變了；check-all 的 `web:firebase-plugin` 在 package 檔、manifest 或 `HestiaMessagingService.java` 改了時跑。
- **怎麼處理**：外掛的版本鎖死（不用 `^`），升級時這個檢查會擋下；照它列出的項目改 `HestiaMessagingService`，在實機確認換 token、收提醒、點通知都正常，再改這裡的版本。
- **狀態**：已處理

### `android.recents.pre13-snapshot`

- **平台**：Android 8–12（API 26–32）的 App；實作 App 鎖定時記下（2026-10-22），還沒在這些版本的實機上看過
- **使用者看到什麼**：App 鎖定開著，在 Android 12 以下切換 App 時，最近使用畫面的縮圖可能仍拍到 App 的內容，而不是遮罩。Android 13 以上不會。
- **原因**：只擋最近使用畫面截圖的 `Activity.setRecentsScreenshotEnabled(false)` 從 Android 13（API 33）才有。更舊的版本只能用 `FLAG_SECURE`，但一直開著會讓使用者在 App 裡也不能截圖，所以 App 只在 `onPause` 時打開、`onResume` 時關掉；部分機型在 `onPause` 之前就拍好縮圖。
- **怎麼偵測**：程式察覺不到（縮圖什麼時候拍沒有訊號），只能實機看。
- **怎麼處理**：盡力而為（`web/native-plugins/app-lock/android/…/AppLockPlugin.java` 的 `handleOnPause`）；沒有更好的做法，Android 13 以上不受影響。
- **狀態**：只記錄

### `android.webview.no-image-menu`

- **平台**：Android App（Hestia、Hestia Dev）的 WebView；依 Android WebView 的行為（長按圖片沒有系統選單、沒有 Web Share），2026-11-13 記錄，還沒在實機上看過處理後的樣子
- **使用者看到什麼**：長按全螢幕預覽的圖片什麼都不會出現；iPhone 和 Chrome 瀏覽器長按會有「儲存影像」。側邊欄的「下載」在 Android App 裡也不顯示。
- **原因**：Android 的 WebView 不像 Chrome 瀏覽器，App 沒有自己接的話，長按圖片不會有選單；`navigator.share` 也不存在，`blob:` 的下載會被丟掉。CSS 的 `-webkit-touch-callout` 只有 WebKit 認。
- **怎麼偵測**：`web/src/platform/saveFile.ts` 的 `heldImageMenu()`（Android App 是 `'page'`）與 `saveWay()`（沒有 Web Share 也沒有 App 的分享外掛時是 `null`）。
- **怎麼處理**：App 加 `FileShare` 外掛（`web/android/app/src/main/java/com/maderaotech/hestia/FileSharePlugin.java`），把檔案寫進 App 的暫存、經 FileProvider 開系統的分享面板；網頁經 `web/src/native/fileShare.ts` 接到 `saveFile()`。圖片預覽在 Android 改由頁面處理按住不動（`web/src/composables/chat/useHeldImageSave.ts`），存的是同一個 `saveFile()`。規則見 `docs/specs/text-selection.md`。
- **狀態**：已處理（2026-11-13）；要重建 Android App，待實機確認分享面板與存到相簿

### `android.webview.frame-navigation-unseen`

- **平台**：Android App（Hestia、Hestia Dev）的 WebView；依 Chromium 的規則（frame 裡的 http(s) 換頁不經 `shouldOverrideUrlLoading`）與 Android 的 `WebResourceRequest`（看不出是哪個 frame 發的），2026-11-17 記錄，還沒在實機上確認
- **使用者看到什麼**：平常看不到。檔案預覽的網頁讀進了專案裡的檔案時，它的程式可以把內容放進網址、把自己（或它裡面的 frame）換過去；iOS 和 Mac App 會擋，Android 原本擋不到。
- **原因**：WebView 只把主頁面的 http(s) 換頁交給 `shouldOverrideUrlLoading`，frame 裡的不給；其他 scheme（`mailto:`、`intent:`）會給，Capacitor 的 `launchIntent` 還會交給別的 App 打開。`shouldInterceptRequest` 每個請求都會經過，但不說是哪個 frame 發的，`isForMainFrame()` 只有主頁面自己的文件是 true，所以 App 自己對主機的請求也是 false。
- **怎麼偵測**：Logcat 的 `native.frame-navigation-refused`（`HestiaWebViewClient.java`）。
- **怎麼處理**：`HestiaWebViewClient`（接在 Capacitor 的 client 前面）依 `FrameNavigation.java`：`shouldOverrideUrlLoading` 裡 frame 的換頁，到 App 自己以外的地方一律停下，不交給別的 App；`shouldInterceptRequest` 裡要網頁（`Accept` 有 `text/html` 或帶 `Upgrade-Insecure-Requests`）、目的地不是 App 自己也不是頁面正在 frame 裡顯示的來源（開發伺服器，頁面經 `HestiaWebBridge.setFrameOrigins` 告訴 App，`web/src/platform/frames.ts`）的請求，在手機上直接回空的 403，不會送出去。圖片、程式、App 自己的 API 請求不帶這些標頭，照常通過。實機確認前，Android 上的預覽頁讀進了專案檔案時，程式也像在瀏覽器裡一樣先暫停（`web/src/platform/frames.ts` 的 `ANDROID_FRAME_GUARD_CONFIRMED`，觀察清單 W31）。
- **狀態**：部分處理（2026-11-17）；要重建 Android App，待實機確認 frame 的換頁真的帶 `Accept: text/html`（沒帶的話這一層攔不到，靠不住時改看 `Sec-Fetch-Dest`）、開發伺服器的頁面照常能用

### `android.webview.safe-area-insets`

- **平台**：Android App（targetSdk 36，Android 15 起強制全螢幕 edge-to-edge；Capacitor 8 的 SystemBars `insetsHandling: 'css'`）；iPad 的 iOS App 也是全螢幕（`contentInset: 'never'`），走同一組變數。使用者在展開的摺疊機上用桌面版面時回報（2026-10-24）
- **使用者看到什麼**：桌面版面的頂列（工具列）、停靠面板標題列尾端的按鈕（停回版面、關閉）壓在狀態列和鏡頭挖孔底下，按下去被系統拿走。手機版面沒有這個問題。
- **原因**：App 全螢幕顯示，網頁要自己讓開系統列。新的 Android WebView 由 `env(safe-area-inset-*)` 給值；較舊的 WebView 的 `env()` 給不出系統列的值，Capacitor 的 SystemBars 改把同名的 `--safe-area-inset-*` 直接寫在 `<html>` 的 inline style（蓋過設計 token 在 `:root` 的 `env()`）。iOS 的四邊都由 WKWebView 的 `env()` 給（design-tokens 0.18.0 起底部也是；之前會先看 App 寫的 `--native-safe-area-bottom`，鍵盤出現時另算，網頁啟動後只拿它算一次鍵盤下的那一段就清掉；2026-11-15 起的 App 不再寫它，網頁啟動前的那一格改留在 `window.__hestiaPendingKeyboardFrame`，舊的 App 寫的仍照讀）。所以程式直接寫 `env()` 的地方，在舊 WebView 上會是 0。桌面版面原本完全沒有讓開（只有手機版面的元件用了這些變數）。
- **怎麼偵測**：內部建置的觸控探測頁（帳號選單 › 觸控探測）在環境資訊列出 `safe area (used)`（頁面實際用到的值）和 `safe area (inline on html)`（有值代表是 SystemBars 寫的，`-` 代表用的是 WebView 自己的 `env()`）。
- **怎麼處理**：一律用 `--safe-area-inset-*` token，不直接寫 `env()`（`web/src/design-system/tokens/tokens.spec.ts` 會擋）。桌面 v2 的 shell 用 token 讓開四邊（`DesktopV2AppShell.vue`），懸浮視窗、拖曳時的懸浮預覽、rail 的預覽也都在這個範圍內。點擊測試用同樣的 inline 變數模擬狀態列與導覽列（`scripts/fixtures/tap-targets/scenarios/desktopTouch.mjs`）；真機的值待摺疊機與 iPad 確認。
  2026-10-26 起整個 App 一套做法：用程式定位的東西透過 interactions-vue 的 `createBrowserSafeAreaSource()` 把 token 讀成數字（一個用 token 當 padding 的隱藏元素 `data-safe-area-probe`，所以 `<html>` 上 SystemBars 寫的值也算到）；ui-vue 會貼著螢幕的元件（sheet、側邊面板、對話框、浮動選單）自己讓開安全區；Hestia 的浮動東西（subagent 面板、浮動視窗）以「內容範圍」為準（`web/src/app-shell/contentFrame.ts`：安全範圍再扣掉 header 與輸入框，從元素量出來）。iPhone 橫拿時手機版面也讓開左右兩側。點擊測試在模擬的 iPhone（直拿、橫拿）、Android 手機 App、折疊手機 App 上探測，安全區裡不能有可以按的東西或對話框標題（`scripts/fixtures/tap-targets/safeArea.mjs`）；固定位置的 CSS 規則要用安全區 token（`web/src/design-system/tokens/safeArea.spec.ts`）。
- **狀態**：已處理
