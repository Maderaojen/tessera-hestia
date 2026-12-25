# 安裝 Hestia 後端

- 更新：2026-12-17（macOS：服務經由固定的 Hestia 啟動程式執行，升級 Node.js 後資料夾權限照樣有效）
- 英文版：[install.en.md](install.en.md)

前端是 Hestia App（iOS／Android），它本身不碰你的主機，也**不內建任何後端**；每個人在自己的主機上跑一個後端，再在前端「新增主機」指向它。這份文件說明怎麼安裝那個後端。整個過程不需要 root，連 Tailscale 也不需要。

> **後端不能公開到網際網路。** Hestia 後端等同這台機器的完整操作權限：登入後能以你的身分執行任何指令。後端只聽本機（`127.0.0.1`），其他裝置只透過兩種方式連到它：**Tailscale**（`--tailscale`，見「用 Tailscale 連回來」）或 **Hestia App 的 SSH 連線**（見「用 SSH 連」）。不要用反向代理、tunnel 服務、路由器埠轉發或改監聽位址等任何方式把後端公開到網際網路——那樣唯一的保護只剩帳號密碼。

## 需要什麼

- Linux（systemd 使用者服務；沒有 systemd 也能前景執行），或 macOS（launchd 的 LaunchAgent，在你登入 Mac 桌面時執行，見「macOS」）。Windows 請在 WSL 裡安裝（WSL 就是 Linux，見「Windows」）
- Node.js：**不必自己裝**。系統的 node 符合 `api/package.json` 的 `engines`（目前 24.22.1 以上，也就是 Node 24）就用它；沒有、太舊（例如 v22）或沒有附 npm 時，腳本會從 nodejs.org 下載同一個主版本的最新官方版，驗證 SHA-256 後放在 `~/.local/share/hestia/node/`，只給你這個使用者用，不動系統的 node。從用 Node 22 的舊版升級時，22 已經不符合，升級會自己換成 24 的最新版（不用加 `--update-node`；舊版本留在旁邊），macOS 上會重新詢問一次資料夾權限
- tmux：**不必自己裝**。系統的 tmux 是 3.0 以上就用它；沒有或太舊時，腳本會替你這個使用者裝一份 tmux 3.8（conda-forge 的套件，用 micromamba 安裝，先驗 SHA-256）到 `~/.local/share/hestia/tmux/`，不需要 root，系統的 tmux 不動。見「沒有 root 的主機」
- 至少一個 AI CLI：`claude`、`codex` 或 `agy`（沒有也能裝，但開不了對話）
- 建議：一個 [Tailscale](https://tailscale.com/) 帳號（個人使用免費），手機安裝 Tailscale App 並登入。Linux 上這台機器的 Tailscale 由安裝腳本處理，不用自己裝；macOS 請先安裝並登入 Tailscale App

## 安裝

### 一行安裝（已簽章的版本）

```bash
curl -fsSL https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh | sh -s -- --tailscale
```

`sh -s --` 後面的參數會原封不動交給安裝腳本（見下方的參數表）。這一行會：

1. 從 [GitHub Releases](https://github.com/maderaojen/tessera-hestia/releases) 下載最新的版本包 `hestia-vX.Y.Z.tar.gz`、`SHA256SUMS` 與 `SHA256SUMS.sig`，先用發布公鑰驗證簽章，再驗證 SHA-256，並確認版本包裡沒有跑出 `hestia-vX.Y.Z/` 的路徑或連結。發布公鑰寫在 `install.sh` 裡；第一次安裝時存成 `~/.local/share/hestia/release-public.pem`，之後的升級都用這個檔案驗證。
2. 解壓到暫存的 `~/.local/share/hestia/app.new/`，帶上現有安裝的 `.env`，執行 `npm ci --omit=dev --ignore-scripts`（版本包已經建置好，不需要 build；套件的安裝腳本不執行）。這一步失敗時，原本的安裝完全不動。
3. 換成 `~/.local/share/hestia/app/`，接著執行版本包裡的 `scripts/install.sh`（帳號密碼、使用者服務（Linux 是 systemd，macOS 是 launchd）、Tailscale、配對 QR code）。問題會問在終端機上。

可以用環境變數調整：`HESTIA_VERSION=vX.Y.Z`（裝指定版本，預設最新；測試版是 `vX.Y.Z-beta.N`）、`HESTIA_RELEASE_CHANNEL=beta`（和 `--channel beta` 相同，見「測試版」；舊的名稱 `HESTIA_CHANNEL` 也還能用）、`HESTIA_HOME`（預設 `~/.local/share/hestia`）、`HESTIA_RELEASE_PUBLIC_KEY`（改用你自己放的公鑰檔）。環境變數要給 `sh`，例如 `curl -fsSL … | HESTIA_VERSION=vX.Y.Z sh -s -- --tailscale`。

想先看過安裝器再執行：下載下來，核對其中公鑰的指紋（[發布簽章](release-signing.md)「一行安裝信任的是什麼」），再執行它：

```bash
curl -fsSLO https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh
less install.sh
sh install.sh --tailscale
```

**重跑就是升級**：設定與資料都在狀態資料夾 `~/.config/madera/hestia/`（設定是裡面的 `.env`），都會保留，服務重新啟動，tmux 裡的對話不受影響。

### 從原始碼安裝

```bash
git clone https://github.com/maderaojen/tessera-hestia.git
tessera-hestia/api/scripts/install.sh --tailscale
```

會在本機 `npm ci` 並建置。升級：`git pull` 後重跑同一個腳本。

### 安裝腳本的參數

下文的 `api/` 指程式資料夾：一行安裝是 `~/.local/share/hestia/app/`，從原始碼安裝是 repo 裡的 `api/`。

腳本會問帳號、密碼（輸入時不顯示）與埠號，其餘用預設值。不想被問，可以全部用參數給：

```bash
printf '%s\n' "$PASSWORD" | api/scripts/install.sh --yes --username me --password-stdin --tailscale
# 一行安裝也可以用環境變數：
curl -fsSL https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh | HESTIA_PASSWORD="$PASSWORD" sh -s -- --yes --username me --tailscale
```

| 參數 | 用途 |
| --- | --- |
| `--yes` / `--non-interactive` | 不詢問；沒給的值沿用上次設定或預設值 |
| `--username NAME` | 登入帳號 |
| `--password-stdin` | 從 stdin 讀密碼；也可用環境變數 `HESTIA_PASSWORD`。已有密碼時不給就沿用 |
| `--port PORT` | API 埠號，預設 4791 |
| `--cors-origins LIST` | 允許的前端來源，逗號分隔，**取代**預設值；給 `default` 改回預設。預設只有 Hestia App WebView 的四個來源：`capacitor://localhost`、`https://localhost`、`tauri://localhost`、`http://tauri.localhost`（見「連上前端」）。配對的網頁連結（`hestia connect --link web`）會跳過這四個 App 來源 |
| `--state-dir DIR` | 狀態資料夾，預設 `${MADERA_HOME:-${XDG_CONFIG_HOME:-~/.config}/madera}/hestia`（`~/.config/madera/` 是 Hestia 和 Janus 這些工具共用的位置，見「路徑與名稱」）；相對路徑會轉成絕對路徑再寫入 |
| `--session-prefix P` | 這個後端建立的 tmux 工作階段名稱字首，預設 `hestia-`；只能用英數字、`-`、`_` |
| `--tailscale` | 用 Tailscale 讓你的裝置以 HTTPS 連到 API，見「用 Tailscale 連回來」。在終端機裡安裝時不加也會用（沒裝時 macOS 會請你先裝好、登入，Linux 會自己裝）；`-y` 時要加才會用 |
| `--no-tailscale` | 不用 Tailscale，其他裝置經 SSH 連線。安裝結束時會說其他裝置能不能連、要怎麼連；兩條路都沒有時，只有這台主機自己能用 |
| `--tailscale-https-port PORT` | tailnet 上的 HTTPS 埠號，預設 443；已被別的服務占用時換一個（例如 8443）。占用的話腳本在建置、改動服務之前就會停下來說明 |
| `--service-name NAME` | 使用者服務名稱，預設 `hestia-api`（macOS 上是 LaunchAgent `me.maderaojen.hestia-api`）；同一台機器跑兩個後端時各給不同名稱 |
| `--command-name NAME` | 放進 `~/.local/bin` 的指令名稱，預設 `hestia`；只能用小寫英數字與 `-`。同一台機器跑兩個後端時各給不同名稱，這個後端交給 LLM 的指令（例如指派完成時回報）也用這個名稱。重跑沒給時沿用上次的名稱，`--uninstall` 只移除這個名稱的連結 |
| `--no-service` | 不裝使用者服務（systemd／launchd），只建置與設定 |
| `--no-linger` | Linux：不開啟 linger（見下方）；預設會問，`--yes` 時直接開啟。macOS 沒有 linger，這個參數沒有作用（見「macOS」） |
| `--bundled-node` | 即使系統的 node 夠新，也用自己下載的那份 |
| `--update-tailscale` | 只把腳本替你裝的那份 Tailscale（Linux 上沒有系統 Tailscale 時，放在 `~/.local/bin`）更新到最新的穩定版並重新啟動，其他都不動；tailnet 連線會中斷幾秒。加 `--tailscale` 重跑時也會順便更新。系統或 App 的 Tailscale 照它的安裝方式更新（Linux 例如 `sudo tailscale update`） |
| `--update-node` | 把自己下載的那份升級到同一個大版本的最新版（例如有安全修補時）。不加時只提示有新版，不會自己換：macOS 換了 node 會重新詢問資料夾權限 |
| `--with-web` | 原始碼安裝：一併建置網頁（`web/`），之後在這台電腦執行 `hestia web` 就能在瀏覽器打開（見[連到你的主機](connect.md)）。網頁的相依套件很大，預設不建置；一行安裝的版本包已經帶有網頁，不用加 |
| `--skip-build` | 跳過 `npm ci` / `npm run build`（一行安裝已經先裝好相依套件，會自動加上） |
| `--deps-only` | 只選好 Node.js 並安裝相依套件（原始碼會建置），不寫設定、不裝服務；一行安裝用它在暫存資料夾準備新版本 |
| `--status` | 只顯示目前安裝的狀況（服務、API、帳號、Tailscale 網址）與配對連結，不做任何變更 |
| `--uninstall [--purge]` | 移除，見下方 |

腳本和 `hestia` 指令的訊息是繁體中文或英文：先看 `HESTIA_LOCALE`，再看 `LC_ALL`、`LC_MESSAGES`、`LANG`（`C`／`POSIX` 不算），都沒有就是繁體中文。例如 `HESTIA_LOCALE=en api/scripts/install.sh --status`。

密碼不會出現在指令列或檔案裡——寫進去的只有 scrypt 雜湊（與 `npm run set-credentials` 相同）。之後要改密碼，重跑安裝腳本（會重啟服務）；也可以在程式資料夾執行 `npm run set-credentials`（一行安裝是 `cd ~/.local/share/hestia/app && npm run set-credentials`），再自行重啟服務。登入帳號不能包含 `#`（`.env` 會把它後面當成註解）。

## 裝了什麼、在哪裡

| 位置 | 內容 |
| --- | --- |
| `api/node_modules`、`api/dist` | 相依套件與建置結果（一行安裝：版本包附的 `dist/`，`node_modules` 只有執行所需的套件） |
| `api/web`（一行安裝）或 `web/dist/client`（原始碼加 `--with-web`） | 網頁：後端在自己的埠號提供給這台電腦的瀏覽器，`hestia web` 打開它。安裝最後一步在有桌面時直接打開（經 SSH 或 `-y` 時只印出指令） |
| `api/.hestia-release` | 只在版本包裡：它的版本號。安裝腳本看到它就只裝相依套件、不建置 |
| `~/.config/madera/hestia/.env`（權限 600；`api/.env` 是連到它的連結，讀寫都經過這個連結） | `AUTH_USERNAME`、`AUTH_PASSWORD_HASH`、`PORT`、`HOST`（一律是 `127.0.0.1`，見「安全須知」）、`CORS_ALLOWED_ORIGINS`（沒給 `--cors-origins` 時留白，代表用後端的預設值）、`HESTIA_STATE_DIR`、`HESTIA_SESSION_PREFIX`、`HESTIA_ENV_VERSION`（寫這份 `.env` 的安裝腳本版本，升級時判斷要不要搬移舊設定）、`HESTIA_NODE_BIN`（這次選用的 node 路徑，讓 `hestia` 指令和服務跑同一個 node；舊版另存在 `api/.node-bin`，重跑安裝時會移除）、`HESTIA_TMUX_DIR`（用自己裝的 tmux 時它的資料夾，服務與 `hestia` 指令都把它放在 `PATH` 最前面；用系統的 tmux 時留白）。服務用 `--env-file` 載入它，設定不見時服務會啟動失敗，不會以沒有帳號的狀態跑起來 |
| `~/.config/systemd/user/hestia-api.service` | Linux 的使用者服務：`Restart=on-failure`，`KillMode=process`（重啟 API 不會關掉 tmux 裡的對話） |
| `~/Library/LaunchAgents/me.maderaojen.hestia-api.plist`、`~/Library/Logs/Hestia/hestia-api.log` | macOS 的使用者服務（LaunchAgent）與它的紀錄：`RunAtLoad`、失敗時重啟（`KeepAlive`）、`AbandonProcessGroup`（停掉或重啟 API 不會關掉 tmux 裡的對話） |
| `~/Library/Application Support/Hestia/hestia-api/Hestia.app` | macOS 上服務經由它執行 node 的啟動程式：資料夾權限記在它身上，升級 Node.js 或 Hestia 不會換掉它（見「macOS」）；需要 Xcode 的 Command Line Tools，沒有時服務直接執行 node。`--uninstall` 會一起刪掉 |
| `~/.local/share/hestia/node/`（設了 `HESTIA_HOME` 時是它底下的 `node/`） | 只在系統 node 不夠新、沒有 npm（或 `--bundled-node`）時：下載的 Node.js，`current` 指向使用中的版本。`--update-node` 升級後舊版本留在旁邊，要退回就把 `current` 指回去 |
| `~/.local/share/hestia/tmux/`（設了 `HESTIA_HOME` 時是它底下的 `tmux/`）、`~/.local/bin/tmux` | 只在系統沒有 tmux 或比 3.0 舊時：自己裝的 tmux，`current` 指向使用中的版本。換鎖定的版本時舊版本留在旁邊（執行中的工作階段還在用）。`~/.local/bin/tmux` 連結只在系統完全沒有 tmux 時才放 |
| `api/.env` 的 `HESTIA_PUBLIC_URL` | 用 `--tailscale` 時：這個後端在 tailnet 上的網址，`hestia connect` 用它產生配對連結 |
| `~/.local/bin/hestia` | 指向 `api/bin/hestia` 的連結，在終端機開一個手機也看得到的 tmux。已經指向另一份安裝時會先問，`--yes` 時保留原本的 |
| `~/.local/bin/tailscale`、`tailscaled`、`~/.config/systemd/user/tailscaled.service`、`~/.local/share/tailscale/` | 只在 Linux、`--tailscale` 且機器上沒有可用的 Tailscale 時：官方執行檔、以使用者身分執行的服務、它的狀態（macOS 不會裝這些，用 Tailscale App） |
| `~/.config/madera/hestia/`（權限 700；見下方「路徑與名稱」） | 狀態：工作階段清單、專案、上傳的圖片、對話紀錄備份（`dialogue/`） |

### 路徑與名稱

後端用到的主機路徑與名稱都由 `api/src/config.ts` 決定，每一項都能在 `api/.env` 用環境變數覆寫（留白等於沒設）：

| 變數 | 預設值 |
| --- | --- |
| `HESTIA_STATE_DIR` | `${MADERA_HOME:-${XDG_CONFIG_HOME:-~/.config}/madera}/hestia` |
| `HESTIA_SESSION_PREFIX` | `hestia-` |
| `HESTIA_TMUX_SOCKET` | 字首去掉結尾的 `-`（`hestia`）：Hestia 自己的 tmux server，`tmux -L hestia attach` 連上 |
| `HESTIA_DIALOGUE_ROOT` | `<狀態資料夾>/dialogue` |
| `HESTIA_USER_BIN_DIR` | `~/.local/bin`（找 `janus`、`claude` 用） |
| `HESTIA_WORKTREES_DIR` | 不設：指派與支線新開的 worktree 放在 repo 旁邊的 `<repo 名>-worktrees/`；上層不能寫入時放 `${XDG_DATA_HOME:-~/.local/share}/madera/hestia/worktrees`。設了（絕對路徑）就全部放這裡 |

- 設定檔 `.env` 放在狀態資料夾裡，程式資料夾的 `api/.env` 只是連結，所以整個程式資料夾換掉也不會遺失設定。舊版把 `.env` 直接放在 `api/`；重跑安裝時會自動搬到狀態資料夾並換成連結。`--state-dir` 改到別的資料夾時，設定會複製過去，舊的那份保留。
- 安裝腳本會把實際決定的狀態資料夾與 tmux 字首寫進 `.env`，讓服務與 `hestia` 指令（兩者的環境變數不一定相同，例如 `MADERA_HOME`、`XDG_CONFIG_HOME`）永遠一致，之後重跑也不會改名。
- 後端啟動時會在紀錄（Linux：`journalctl --user -u hestia-api.service`；macOS：`~/Library/Logs/Hestia/hestia-api.log`）各印一行，說明用了哪個狀態資料夾、字首、tmux server 與對話紀錄位置，以及是否來自 `.env`。
- 字首之後改掉只影響新開的工作階段；registry 已記錄的工作階段不論字首都照常對得上 tmux。同一台機器跑兩個後端時，請給不同的狀態資料夾與字首，彼此就不會把對方的工作階段當成自己的；也給不同的服務名稱、埠號與指令名稱（`--service-name`、`--port`、`--command-name`），兩個指令就各自連自己的後端。
- [Janus](https://github.com/Maderaojen/tessera-janus) 與 Mnemosyne（還沒公開）是**選用**工具，沒有也能完整使用 Hestia：Janus 讓同一台主機用多組 Claude Code／Codex 帳號，裝了它，Hestia 會把它的帳號列進啟動選項與額度查詢；Mnemosyne 匯出 CLI 的對話紀錄。
- `MADERA_HOME` 是 Hestia、Janus、Mnemosyne 共用的資料根目錄（預設 `~/.config/madera`）；Hestia 放在它底下的 `hestia/`。只認絕對路徑。安裝時有設就會跟著，並固定寫進 `.env`；已經安裝好之後才設，不會搬動現有的狀態資料夾（要搬就用 `--state-dir`）。
- 要把對話紀錄匯出到 Mnemosyne，設定 `HESTIA_DIALOGUE_ROOT=~/.config/madera/mnemosyne/dialogue`（寫絕對路徑）。
- AI CLI 的原生資料夾：Codex 依 `CODEX_HOME`，沒設就是 `~/.codex`；Agy 是 `~/.gemini`。Claude Code 的原生帳號固定是 `~/.claude`，刻意不跟著繼承來的 `CLAUDE_CONFIG_DIR`（見 `docs/reference/account-status.md`）。

服務檔（`~/.config/systemd/user/hestia-api.service`，macOS 是 `~/Library/LaunchAgents/me.maderaojen.hestia-api.plist`）若已存在、但不是這個腳本寫的（例如手動建立的），腳本會停下來不覆蓋；確認內容後自行移走再重跑，或加 `--no-service`。

服務寫死了安裝當下的 node 路徑與 `PATH`（使用者服務看不到 nvm 或 CLI 的安裝位置）。換了 Node 版本或 CLI 裝到新地方，重跑安裝腳本即可。

使用者服務預設只在你登入時執行，登出（例如關掉 SSH）後手機就連不到了。安裝時腳本會問要不要開啟 linger（預設是），讓後端和 Tailscale 在登出、重開機後也繼續執行；多數系統允許使用者替自己開啟，需要管理員權限時腳本會印出要執行的 `sudo loginctl enable-linger $USER`，以及不用 root 的替代（見「沒有 root 的主機」）。

沒有 systemd 的機器：加 `--no-service`，再到一個 tmux 視窗裡執行 `cd api && node --env-file=.env dist/src/main.js`（用自己裝的 tmux 時，安裝腳本印出的指令會先把它放進 `PATH`）。注意 `--env-file` 不會覆蓋環境裡已經有的變數：shell 裡若已 export 了 `PORT`、`HOST` 或 `AUTH_*`，以 shell 的為準。

### 沒有 root 的主機

整個安裝都不需要 root：程式、Node.js、tmux、服務、`hestia` 指令和 Linux 上的 Tailscale 都放在你自己的家目錄。每一步怎麼做：

| 需要的 | 不用 root 的做法 | 什麼時候才要管理員 |
| --- | --- | --- |
| Node.js | 系統的不夠新就下載官方版到 `~/.local/share/hestia/node/` | 不需要 |
| tmux | 系統的沒有或比 3.0 舊就裝一份到 `~/.local/share/hestia/tmux/`：從 `github.com/mamba-org/micromamba-releases` 下載鎖定版本的 micromamba，比對 SHA-256 才執行，由它從 conda-forge（只用這個來源、不讀你的 conda 設定）安裝鎖定版本的 tmux，套件同樣驗 SHA-256；裝完確認 `tmux -V`。版本與 SHA-256 寫在 `api/scripts/install/tmux.pin` | 不需要。只有 conda-forge 沒有這種 CPU（例如 riscv64）或連不到時，腳本才停下，請你自己裝 tmux 3.0 以上：套件管理員（`sudo apt install tmux`；macOS 的 `brew install tmux` 不需要 sudo）、請管理員安裝，或不用 root 從 [tmux 的原始碼](https://github.com/tmux/tmux) 編譯放進 `~/.local/bin`，再重跑 |
| 服務 | systemd 的使用者服務、macOS 的 LaunchAgent | 不需要 |
| 登出後繼續跑（Linux） | 先替你自己開 linger（`loginctl enable-linger`） | 有些系統的權限規則（polkit）規定開 linger 要管理員，這是系統的設定，安裝腳本不會繞過；見下方的替代 |
| Tailscale | Linux 上下載官方執行檔到 `~/.local/bin`，以使用者空間網路模式執行 | 不需要。macOS 的 Tailscale App 由 Apple 的安裝程式裝，要管理員；不裝也能用 SSH 連 |

**linger 開不了時的替代（不用 root）**：Hestia 照樣能裝能用，只是你登出後服務會停。要讓它登出後繼續跑：

1. 用 `--no-service` 重跑安裝腳本。
2. 開一個 tmux，在裡面照腳本印出的指令前景執行後端，然後離開 tmux（`Ctrl-b d`）。多數發行版（Debian、Ubuntu、RHEL）的 systemd-logind 預設 `KillUserProcesses=no`，登出後 tmux 和裡面的後端繼續跑；設成 `yes` 的系統會在登出時關掉它，這時只能請管理員開 linger。
3. 開機自動啟動：`crontab -e` 加一行 `@reboot tmux new-session -d -s hestia-api '<腳本印出的前景執行指令>'`。cron 的 `PATH` 很短，指令裡的 `tmux` 與 `node` 寫完整路徑（`command -v tmux`、`.env` 的 `HESTIA_NODE_BIN`）。使用者自己的 crontab 不需要 root（少數系統用 `cron.allow` 限制誰能用）。

### macOS

在 Mac 上（Apple Silicon 或 Intel，bash 用系統內建的就好），後端裝成 launchd 的 **LaunchAgent**（`~/Library/LaunchAgents/me.maderaojen.hestia-api.plist`），每次重跑安裝都用 `launchctl bootout`／`bootstrap gui/<uid>` 重新載入。tmux 和 Node.js 都和 Linux 一樣：已經有 `brew install tmux` 裝的就用它，沒有時腳本替你裝一份 macOS 版（見「沒有 root 的主機」）；Node.js 不夠新時腳本會下載 macOS 版並用 `shasum -a 256` 驗證。

- **為什麼是 LaunchAgent**：它跑在你登入的桌面工作階段裡，後端開的 tmux 和裡面的 CLI 都拿得到登入鑰匙圈與 Xcode 的帳號（例如在這台 Mac 上讓 Claude 建置 iOS App）。開機就跑、不需要登入的 LaunchDaemon 在這個工作階段之外，`xcodebuild` 會說找不到帳號，鑰匙圈也打不開。
- **代價：要登入 Mac 桌面**。沒有 linger 這回事：你登入 Mac 時它就啟動，關掉終端機或 ssh 登出都不會停；登出桌面或重新開機後，要等下次登入才會再跑。要讓 Mac 一直提供服務，開啟自動登入（系統設定 → 使用者與群組 → 自動以此身分登入）。開著 FileVault 時無法自動登入，重新開機後要有人在 Mac 本機登入（預先安排的重開機可用 `sudo fdesetup authrestart` 自動解鎖一次）。睡眠時也連不上，建議在「系統設定 → 能源」防止自動睡眠。安裝腳本會檢查這幾項並說明。
- 只用 ssh 連進一台**沒有人登入桌面**的 Mac 時，沒有可以裝服務的工作階段，腳本會說明並印出前景執行的指令；先在 Mac 本機登入再重跑。
- 停掉或重啟後端不會關掉 tmux：LaunchAgent 設了 `AbandonProcessGroup`，和 Linux 的 `KillMode=process` 一樣只停 node。
- **「文件」「桌面」「下載項目」等資料夾**：要讀放在這些資料夾、iCloud 或外接磁碟裡的專案，服務需要「完整磁碟取用權限」。這只能由坐在 Mac 前的人在系統設定裡開啟，指令或 root 都做不到。安裝腳本在服務啟動後會說明並詢問；答「是」就開啟「系統設定 → 隱私權與安全性 → 完整磁碟取用權限」，並把要加入的程式（`Hestia.app`，見下一點）的路徑放進剪貼簿：在清單按「＋」→ ⌘⇧G → ⌘V → Enter →「開啟」，再開啟開關即可。之後在這台 Mac 的終端機執行 `hestia folder-access` 也是同樣的步驟，而且會等到允許了才結束。不允許也能照常使用，只是這些資料夾裡的專案無法讀取。之後在 App 的「設定 › 資料夾權限」看得到有沒有允許，也能按「在 Mac 上開啟設定」。
- **升級 Node.js 不用重新允許**：服務不是直接執行 `node`，而是經由一個固定的小程式 `Hestia.app`（`~/Library/Application Support/Hestia/<服務名稱>/`）啟動它，macOS 把權限記在這個 App 上。安裝腳本用 Xcode 的 Command Line Tools 建置並簽章（有 Developer ID 憑證就用它），之後重跑安裝、升級 Node.js 或 Hestia 都沿用同一個。第一次換成它時要對它允許一次。沒有 Command Line Tools 時（`xcode-select --install` 可以安裝）服務直接執行 `node`，換了 Node（例如 `--update-node`）要重新允許一次，重跑安裝時會再問。細節見[主機平台的例外狀況](../reference/host-platform-caveats.md)的 `macos.tcc.new-node-asks-again`。
- 其他 macOS 上的例外狀況（服務沒有語系、睡眠、Xcode 帳號等）見[主機平台的例外狀況](../reference/host-platform-caveats.md)。
- 常用指令：`launchctl print gui/$(id -u)/me.maderaojen.hestia-api`（狀態）、`launchctl kickstart -k gui/$(id -u)/me.maderaojen.hestia-api`（重啟）、`tail -f ~/Library/Logs/Hestia/hestia-api.log`（紀錄）。紀錄檔不會自動輪替，太大時直接清空即可。

### Windows

不支援直接在 Windows 上安裝（後端需要 tmux）。請用 WSL 2：在 PowerShell 執行 `wsl --install`，打開它的 Ubuntu 終端機，照 Linux 的方式安裝。WSL 裡要有 systemd 才能裝成使用者服務（新版 WSL 的 Ubuntu 預設已開啟；沒有的話在 `/etc/wsl.conf` 加上 `[boot]` 與 `systemd=true`，再 `wsl --shutdown`），否則用 `--no-service` 前景執行。Windows 關機或 `wsl --shutdown` 時後端也會停止。

## 連上前端

連線的方式有好幾種（掃 QR code、輸入網址、這台 Mac、用已登入的裝置帶新裝置進來、SSH），各自什麼時候用、差在哪裡，從最基本的開始說明見[連到你的主機](connect.md)。下面是安裝完之後的細節。

1. **掃碼登入（建議）**：用 `--tailscale` 安裝時，腳本最後會印出一個 **QR code**。手機裝好 Tailscale App 並登入同一個帳號後，開啟 Hestia App 按「掃描 QR code」（已經有主機時從側邊欄「新增主機」開始；也可以用手機相機掃描，會直接交給 App 開啟），App 會先顯示這台主機的名稱與完整網址，問「連到 某某（Tailscale）？」，確認是自己的主機後按「連線」即可，不用輸入帳號密碼（不認得的網址就按「取消」）。QR code 裡是一組**一次性配對碼**：3 分鐘內有效、只能用一次，放在網址的 `#` 後面（瀏覽器不會把它送給任何伺服器）。之後要加新手機或配對碼過期，見下一段。

   要再加一支手機，或配對碼過期了：在這台主機執行 `hestia connect`（安裝時用 `--command-name` 取了別的名稱的就用那個名稱；開發版是 `hestia-dev connect`）。它印的 QR code 同時帶著網址和 SSH 備用：手機先試網址，整個連不到才改走 SSH（這時要在這台主機上按 `y` 確認手機的金鑰，見下面「用 SSH 連」）。3 分鐘內有效、只讓一支手機進來；印出 QR code 後會停著倒數，連上之後印出「✓ 某某裝置 已連上 這台主機」，不是你自己掃的就照提示輸入 `r` 撤銷那次登入。不想等就加 `--no-wait`（這時沒有 SSH 備用，因為 SSH 要在這裡按 `y`）；只要網址那一半用 `--no-ssh`。 已經有一支手機連上時，也可以在那支手機的「設定 › 登入與分享 › 分享連線」開啟分享（預設關閉），按「顯示 QR code」給另一支手機掃描（要用 Face ID、Touch ID 或密碼確認，所以只能在手機或 Mac 的 Hestia App 裡開啟與分享，網頁版不行）；這只走網址，另一支手機要連得到這台主機的 Tailscale 網址。 Mac 的桌面 App 沒有相機：同一台 Mac 上有 Hestia 時，新增主機畫面會有「連到這台 Mac 上的 Hestia」；在終端機點 `hestia connect` 印出的連結也會打開桌面 App；或是在桌面 App 的「其他裝置」分頁選「用已登入的裝置核准」，在已登入的手機用 Hestia 的「掃描 QR code」（側邊欄的 ⋯，或那台主機的 ⋯）掃描它顯示的 QR code（已登入的 Mac 用「貼上連結」貼上它「複製連結」的連結），確認後按「允許」；那台主機還沒開啟「讓已登入的裝置核准其他裝置登入」（預設關閉）時，桌面 App 會先顯示開啟用的 QR code，掃描後可以在確認畫面直接開啟；要用 Face ID、Touch ID 或密碼確認，所以只有手機或 Mac 的 Hestia App 能允許，網頁版不行。之後「登入裝置」會寫著是哪一台核准的。

   用「其他連線方式 › 手動設定 SSH」新增主機時，連上之後的登入步驟也一樣按「掃描 QR code 登入」，掃 `hestia connect` 的 QR code 就好；App 只取裡面的配對碼，經 SSH 連線登入，不用帳號密碼。

   `hestia connect` 可以印兩種連結，用 `--link` 選（沒給時看 `api/.env` 的 `HESTIA_PAIR_LINK`，都沒有就是 `app`）：

   | `--link` | 印出 | QR code 裡 |
   | --- | --- | --- |
   | `app`（預設） | Hestia App 的深層連結 `hestia://pair?url=<後端網址>…#code=<配對碼>`（有 SSH 備用時也帶著它） | 這個連結（相機會直接交給 App 開啟） |
   | `web` | 網頁前端的連結 `https://<網頁前端>/login?mode=add&url=<後端網址>#pair=<配對碼>`（自己架網頁前端時用；只有網址那一半） | 這個連結 |
   | `both` | 兩種都印，同一組配對碼，先用掉的那個有效 | 網頁連結 |

   網頁連結開的是 `CORS_ALLOWED_ORIGINS` 裡第一個網頁來源（跳過 App 的來源）。App 自己的掃描器兩種連結都接受（格式見 `docs/reference/api-contract-v1.md` 的「配對連結」）。不論哪一種，App 和網頁一樣**先顯示後端網址、使用者確認後才配對**。
2. **手動**：開啟 Hestia App，第一次會看到「連到你的主機」；已經有主機時，從側邊欄「主機」區塊選「新增主機」。按「其他連線方式 › 輸入網址」，填入後端網址（`hestia connect` 或 `--status` 會顯示，例如 `機器名稱.tailnet.ts.net`；`https://` 可以省略，但 `.ts.net` 之前的部分要完整）和安裝時設的帳號密碼，按「連線」。網頁版一開啟就是這個表單；也可以按「貼上連線連結」貼上 `hestia connect --link web` 印的連結。相機不能用時，「其他連線方式 › 貼上連線連結」可以貼上 `hestia connect` 印的連結（例如用 AirDrop 傳到手機）。
3. 前端會先確認後端的 API 版本相容，不相容會說明要更新哪一邊。
4. 之後在側邊欄的「主機」區塊切換主機，也可以在那裡重新命名、登出或移除任何一台。設計細節見 `docs/reference/multi-host-design.md`。

後端只接受 `CORS_ALLOWED_ORIGINS` 列出的前端來源。留白（預設）時允許 Hestia App WebView 的四個固定來源：iOS `capacitor://localhost`、Android `https://localhost`、macOS `tauri://localhost`、Windows `http://tauri.localhost`；官方網頁前端不在預設裡。自己架網頁前端的話，用 `--cors-origins` 明確列出要允許的全部來源，**清單會取代預設值**；要讓各 App 也能連，就把相應來源一併列進去（例如 `--cors-origins "https://my-frontend.example,capacitor://localhost,https://localhost,tauri://localhost,http://tauri.localhost"`）。`*` 會被忽略，不能用萬用來源。App WebView 使用 bearer token，不會收到 `Access-Control-Allow-Credentials`。配對網頁連結會跳過四個固定 App 來源，只選清單中第一個一般網頁來源，找不到時回退官方網頁。


### 用 SSH 連（Hestia App）

Hestia App（iOS、Android）也可以經由 SSH 連到後端：App 在手機上開一條 SSH 轉送，接到這台主機的 `127.0.0.1:4791`。後端維持只聽 `127.0.0.1`，不需要 `tailscale serve`，也不需要 HTTPS 網址。網頁版沒有這個方式。

需要：

- 這台主機有在跑 sshd，而且手機連得到它（例如 Tailscale 的 `100.x` 位址或區域網路）。這條路靠的是你自己的 sshd，它的安全就是後端的安全：sshd 應該**只允許金鑰登入**（`/etc/ssh/sshd_config` 設 `PasswordAuthentication no`、`KbdInteractiveAuthentication no`），能從網際網路連到的 sshd 更是如此。
- sshd 允許 TCP 轉送：`/etc/ssh/sshd_config` 的 `AllowTcpForwarding` 不是 `no`（預設是 `yes`），也沒有 `DisableForwarding yes`。被擋的話 App 會顯示「這台主機不允許 SSH 轉送」。
- 後端維持預設，只聽 `127.0.0.1`（照上面安裝的就是）。後端改過埠的話，在 App「手動設定 SSH」的「進階」改遠端 API 的埠。
- iOS 版的限制：sshd 要有 ed25519 或 ECDSA 的主機金鑰，只有 RSA 主機金鑰的伺服器連不上（一般 Linux、macOS 的 sshd 預設就有 ed25519）；匯入有密碼的私鑰時，只讀得了以 aes128／192／256-ctr 加密的（`ssh-keygen` 的預設），其他加密方式會顯示不支援。

最快的方式是在這台主機的終端機執行 `hestia connect`（見上面「連上前端」）：手機連不到網址時它自動改走 SSH。只想用 SSH 連、不走網址時加 `--no-url`（安裝時用 `--command-name` 取了別的名稱的就用那個名稱；開發版是 `hestia-dev`）：

```bash
hestia connect --no-url
```

它會顯示一個 QR code。在 App 按「掃描 QR code」掃描（沒有相機的話用「其他連線方式 › 貼上連線連結」貼上它印出的連結），核對 App 顯示的「連到 某某（SSH）？」與位址，按「連線」；App 顯示「請在主機上按 y 確認」和這支手機的名稱，終端機問的是同一個名稱、而且是你剛剛掃描的那台，才按 `y`。不加 `--no-url` 時，`hestia connect` 的 QR code 也包含這一段（網址連不到時自動改走 SSH）。完成後這把金鑰的限制版那一行（只允許連到這套 Hestia 的連接埠）已經加進 `~/.ssh/authorized_keys`，App 也直接登入了，不用手動貼公鑰、確認主機指紋或輸入密碼。

- 它怎麼做：指令先在 `authorized_keys` 加一行只能轉送到指令自己的本機連接埠、幾分鐘後過期（`expiry-time`）的一次性金鑰，放進 QR code；App 用它連進來送出自己的公鑰，你在終端機按 `y` 之後才寫入正式的那一行，一次性的那一行在結束時（包括逾時、Ctrl-C、出錯）一定移除。所以 QR code 等同「可以送一把公鑰來」的憑證：看得到它的人也能送金鑰，擋住他們的是你只在自己剛掃描時才按 `y`（主機金鑰由 App 依 QR code 自動核對，送來的請求也用 QR code 的密鑰簽過），指令沒有略過確認的選項。QR code 3 分鐘內有效。
- `authorized_keys` 其他內容一行都不會動。同一把金鑰已經有 Hestia 寫的那一行時只補上這個連接埠；已經有沒限制的、或帶著其他選項的同一把金鑰時不改，只印出建議的那一行。檔案或 `~/.ssh` 是符號連結、不屬於你、或群組／其他人可以寫入時會停下，印出要執行的 `chmod`，不會替你改權限。
- 需要：OpenSSH 7.7 以上的 sshd 在執行（macOS 要開「系統設定 › 一般 › 共享 › 遠端登入」）、sshd 讀的是 `~/.ssh/authorized_keys`（`AuthorizedKeysFile` 是預設值）、不要用 root 執行。找不到手機連得到的位址時用 `--address` 指定（可以給多個），sshd 不在 22 連接埠時用 `--ssh-port`。
- 沒有相機、也不方便貼連結，或 sshd 比 OpenSSH 7.7 舊時：`hestia connect --public-key 'ssh-ed25519 AAAA… 名稱'` 用同樣的規則寫入你貼上的公鑰（之後照下面的步驟 2–4 新增主機）。

也可以照下面的步驟手動設定。

步驟：

1. 在 App 的「設定 › 安全 › SSH 金鑰」按「產生金鑰」（ed25519；私鑰只存在手機的安全儲存，不會離開手機），按「複製限制版（建議）」，把那一行加進這台主機的 `~/.ssh/authorized_keys`：

   ```
   restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:4791" ssh-ed25519 AAAA… hestia-…
   ```

   限制版的意思：這把金鑰只能轉送到 Hestia 的 API（`127.0.0.1:4791`），不能開 shell、不能執行指令，也不能轉送到其他埠；手機遺失時，它最多只能拿來連 Hestia，而 Hestia 仍然要帳號密碼。也可以匯入你已經有的私鑰（OpenSSH 格式的 ed25519 或 2048 位元以上的 RSA；舊的 PEM 格式先用 `ssh-keygen -p -f <私鑰檔>` 轉換）。App 也能用 SSH 密碼登入，但那要 sshd 允許密碼登入，不建議。
2. App 的「其他連線方式」選「手動設定 SSH」，填連線字串（例如 `me@my-mac`）或分欄填 SSH 主機（主機名稱或 IP）、連接埠、使用者名稱，選金鑰，按「連線」。
3. 第一次連線時，App 會顯示這台主機的主機金鑰指紋。在這台主機上核對：

   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```

   （App 會依金鑰類型顯示對應的檔名，例如 `ssh_host_ecdsa_key.pub`。）相同才按「信任並連線」。之後指紋改變時，App 會停止連線、不送出任何認證，要你重新核對並確認。
4. 用安裝時設的帳號密碼登入 Hestia；或按「改用配對碼」，貼上在這台主機執行 `hestia connect` 印出的連結或配對碼（App 只取配對碼，不管連結裡的網址）。

經 SSH 連進來，不等於人就在這台主機前面：後端另外開一個只給 SSH 用的本機埠（API 埠加 10000，例如 4791 → 14791），App 經 SSH 連的是它，從那裡來的請求和 Tailscale 一樣算其他裝置。所以**遠端控制關閉時，經 SSH 也進不來**；**限定本機使用的帳號（local-only）只能在這台主機上登入**，不能經 SSH 從手機登入（2026-11-17 起；以前可以）。App 只在前景時維持 SSH 連線，進背景 30 秒後斷開、回到 App 時自動重連；通知不需要這條連線。

已經用 SSH 連上的 App 不用重新配對：更新後端之後，App 下一次經 SSH 連上時會自己換到新的埠，換好之後那把金鑰只能連新的埠。還沒換過去的 App 在過渡期（到 2026-12-15）照舊能連，但期間它在後端看來仍然像這台主機。

## 用 Tailscale 連回來（建議）

後端預設只聽 `127.0.0.1`，網路上的任何人都連不到它。Tailscale 把你自己的裝置放進同一個私人網路（tailnet），手機不用這台機器對外開任何埠就能連回來。`--tailscale` 會：

1. **找 Tailscale**：機器上已有、而且這個使用者叫得動的系統 Tailscale 就用它。macOS 只用 Tailscale App（`tailscale` 指令，或 App 裡的 `/Applications/Tailscale.app/Contents/MacOS/Tailscale`）：沒有安裝或沒有回應時，腳本會說明要先安裝、打開並登入 App，然後停下來。Linux 上找不到時**只替你自己裝一份**：從 `pkgs.tailscale.com` 下載官方執行檔並驗證 SHA-256，放進 `~/.local/bin`，以使用者服務 `tailscaled.service` 的使用者空間網路模式執行（沒有 TUN 裝置，所以不需要 root；`tailscale serve` 照樣可用）。
2. **登入**：這台機器還沒加入 tailnet 時，印出登入網址和 QR code（可以用手機掃了登入），等你登入（最多 15 分鐘）。
3. **開放 API**：`tailscale serve --bg --https=<埠> http://127.0.0.1:<API 埠>`。tailnet 第一次使用 serve 時，Tailscale 會要你允許一次；腳本會把那個網址（和 QR code）顯示出來，允許後自動繼續。
4. 把 `https://<機器名稱>.<tailnet>.ts.net` 寫進 `api/.env` 的 `HESTIA_PUBLIC_URL`，接著印出連線用的 QR code（之後再要就執行 `hestia connect`）。

`tailscale serve` 只對你 tailnet 裡的裝置開放，並自動申請 Let's Encrypt 憑證。後端網址必須是 HTTPS：前端是 HTTPS 頁面，瀏覽器不讓它呼叫 http 的位址；IP 又拿不到瀏覽器信任的憑證，所以用 Tailscale 給的 `ts.net` 名稱。

- 系統的 Tailscale 以一般使用者執行 `tailscale serve` 被拒絕時，先授權一次：`sudo tailscale set --operator=$USER`。
- 腳本不會蓋掉 tailnet 上已經轉給別的服務（HTTPS 代理或 TCP 轉送）的埠；Tailscale 已經在跑時，會在建置、改動服務之前就停下來說明，請用 `--tailscale-https-port` 換一個（例如 `--tailscale-https-port 8443`）。
- Linux：Tailscale 也是使用者服務，和後端一樣靠 linger 在登出、重開機後繼續執行（見上方）。
- macOS：Tailscale App 不需要 sudo 就能用 `tailscale serve` 代理到後端；要先在 tailnet 開啟 HTTPS 憑證（Tailscale 管理後台的 DNS 頁）。

## 安全須知

- 這個後端能開 tmux、瀏覽檔案、啟動 AI CLI——**拿到帳密就等於拿到這台機器你這個使用者的 shell**。請用夠長、沒在別處用過的密碼。
- **不要把後端公開到網際網路**：只透過 Tailscale 或 Hestia App 的 SSH 連線使用。不要用反向代理、tunnel 服務、路由器埠轉發或改監聽位址等任何方式把後端公開出去——那樣唯一的保護只剩帳號密碼。
- 後端只聽本機：`HOST` 只能是 `127.0.0.1`（或 `::1`、`localhost`），設成其他位址時後端會拒絕啟動。舊版安裝的 `.env` 裡如果是其他位址，重跑安裝腳本時會改回 `127.0.0.1` 並印出警告；如果你原本另外架了反向代理、tunnel 服務或埠轉發，請一併停用。
- **不要用 Tailscale Funnel**（`tailscale funnel`）：Funnel 會把服務公開給整個網際網路，正好違背上面那條。用 `serve`，只給自己的 tailnet。
- 設定（`.env`）與狀態資料夾只有你自己讀得到；不要把 `.env` 提交進 git（已在 `.gitignore`）。
- 用 SSH 連（App）時，安全靠的是你自己的 sshd：讓它只允許金鑰登入（見「用 SSH 連」），`authorized_keys` 建議用 App 提供的限制版那一行（`restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:14791"`，正式版；Hestia Dev 是 14792），讓那把金鑰只能轉送到 Hestia 給 SSH 用的埠、不能在主機上執行任何指令（只寫 `restrict` 擋不住執行指令，所以要有 `command="/usr/bin/false"`；Hestia 以前寫的行，更新後端後會自動補上）。
- App 經 SSH 連線期間，會在手機的 `127.0.0.1` 開一個本機埠（隨機、只在 App 位於前景時開著）。手機上的其他 App 也連得到它：它們拿不到登入 token，仍然要帳號密碼，而且對後端來說是「經 SSH」、不是本機，所以進不了限定本機的帳號，遠端控制關閉時也進不來。它們猜錯密碼算在「經 SSH」的登入次數裡，不會鎖住這台主機前面的人。

## 重跑、升級與改設定

```bash
# 一行安裝的：重跑同一行
curl -fsSL https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh | sh
# 從原始碼安裝的
cd tessera-hestia && git pull
api/scripts/install.sh
```

只改設定、不換版本：直接執行程式資料夾裡的 `scripts/install.sh`（一行安裝是 `~/.local/share/hestia/app/scripts/install.sh --skip-build`）。

已經安裝過時，腳本會先列出目前的狀況（和 `--status` 相同），只問一題「保持現在的設定，只更新程式並重新啟動？」。按 Enter 就沿用全部設定與密碼、重新建置並重啟服務，原本的 Tailscale 網址也照舊；tmux 裡的對話不受影響。不想被問就加 `--yes`。

選 n 才逐項修改。密碼有三個選擇：Enter 沿用、`v` 驗證你記得的密碼是否正確（不正確時會問要不要重新設定）、`r` 重新設定。腳本不要求先輸入舊密碼：能在這台機器執行它的人本來就能直接改 `api/.env`，這道關卡擋不住誰，這個密碼防的是遠端登入。

### 測試版

測試版是還沒正式發布、先給願意幫忙試用的人的版本（版本號像 `v0.3.0-beta.2`，在 GitHub 上標成 Pre-release）。可能有還沒修好的問題，資料格式也可能在正式版之前再改。

```bash
# 改成跟著測試版（之後重跑同一行都會跟著測試版）
curl -fsSL https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh | sh -s -- --channel beta
# 回到正式版
curl -fsSL https://github.com/maderaojen/tessera-hestia/releases/latest/download/install.sh | sh -s -- --channel stable
```

- 選擇存在 `~/.local/share/hestia/channel`，之後升級不用再加 `--channel`。
- 跟著測試版時，正式版一發布就會換到正式版（它比同一號碼的測試版新），之後再有新的測試版才又換過去。
- 回到正式版不會裝比現在舊的版本：現在的測試版比最新的正式版新時，先保持原樣，等正式版追上，重跑就會換過去。一定要現在退回舊版時用 `HESTIA_VERSION=vX.Y.Z` 指定，退回前先備份 `~/.config/madera/hestia`。

## 移除

一行安裝的：

```bash
~/.local/share/hestia/app/scripts/install.sh --uninstall           # 停止並移除服務與 hestia 指令，保留設定與狀態
~/.local/share/hestia/app/scripts/install.sh --uninstall --purge   # 連設定（.env）與狀態資料夾一起刪除
rm -rf ~/.local/share/hestia                                       # 最後刪掉程式與自己下載的 Node.js
```

從原始碼安裝的，在 repo 裡執行 `api/scripts/install.sh --uninstall`（或加 `--purge`），再自行刪掉 repo。

`--uninstall` 不會刪掉正在執行的自己，最後會印出刪除程式資料夾的指令（`--purge` 之後裡面已經沒有 `.env`）。安裝腳本在系統 Node.js 不夠新時自己下載的那份在 `~/.local/share/hestia/node/`（設了 `HESTIA_HOME` 時在它底下的 `node/`），`--uninstall` 不會動它：上面最後一行會連它一起刪；從原始碼安裝的，不需要時自行 `rm -rf ~/.local/share/hestia/node`。

`--purge` 只刪確定是 Hestia 的狀態資料夾：安裝時會在裡面放一個 `.hestia-state` 標記檔，刪除前會檢查這個標記。沒有標記、是 `/`、家目錄、包含家目錄的資料夾，或家目錄底下第一層的資料夾（例如 `~/work`、`~/.config`）時，一律拒絕並說明原因，什麼都不刪；需要的話請自行刪除。

`--state-dir` 指到一個已經有其他檔案的資料夾時，安裝程式不會改它的權限（只會警告，建議改用專用的空資料夾），並在裡面放 `.hestia-shared`，之後 `--purge` 也不會刪它。

macOS 上 `--uninstall` 會卸載並刪掉 LaunchAgent，`~/Library/Logs/Hestia/` 的紀錄保留。

移除時會關掉轉到這個後端的 `tailscale serve`；Tailscale 本身保留（它可能還在服務別的東西）。Linux 上要連自己裝的 Tailscale 一起移除：`systemctl --user disable --now tailscaled.service`，再刪掉 `~/.local/bin/tailscale*`、`~/.config/systemd/user/tailscaled.service` 與 `~/.local/share/tailscale/`，並在 Tailscale 管理後台移除這台機器。tmux 工作階段不會被關閉。
