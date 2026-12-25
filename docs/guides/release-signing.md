# 後端發布簽章

- 更新：2026-11-17
- 英文版：[release-signing.en.md](release-signing.en.md)

後端版本包用 RSA／SHA-256 簽署 `SHA256SUMS`，安裝器先驗證
`SHA256SUMS.sig`，才相信 checksum、解壓或執行程式。沒有未簽章備援：
沒有簽章、或簽章驗不過的版本，安裝器一律停止。手機 App 更新金鑰是不同的
信任用途，不共用。

## 發布公鑰

目前的發布公鑰（RSA 3072）的 SHA-256 指紋（DER 格式）：

```
63decd33da1896e188725c3264e0778b7bcaf32c2d52b3e1ff1b81dfa757084a
```

同一個指紋和公鑰也放在 GitHub 以外的 Hestia 網站：
<https://hestia.maderaojen.me/release-key.txt>。網站不是從 GitHub 提供的，
只拿到 GitHub 帳號的人改不了它，所以可以用它獨立核對 `install.sh` 裡的公鑰
（方法見下面「要更強的保證」）；兩邊不一樣時不要安裝。

公鑰寫在 `install.sh` 裡（`EMBEDDED_RELEASE_PUBLIC_KEY`）。安裝器依序使用：

1. `HESTIA_RELEASE_PUBLIC_KEY` 指定的檔案；
2. `$HESTIA_HOME/release-public.pem`（預設 `~/.local/share/hestia/release-public.pem`），
   有這個檔案時；和 `install.sh` 內建的不同時會印一行說明；
3. `install.sh` 內建的公鑰。第一次安裝、本機還沒有公鑰檔時，驗證通過後把它
   存成 `$HESTIA_HOME/release-public.pem`（權限 644，資料夾只有本人可寫），
   之後的升級以這個檔案為準。升級不會改動它。

## 一行安裝信任的是什麼

一行安裝（`curl -fsSL …/install.sh | sh`）的信任根是**經 HTTPS 從 GitHub
下載的 `install.sh`**，連同寫在裡面的公鑰。GitHub 帳號或 repo 被入侵時，
攻擊者可以同時改掉安裝器與公鑰，或讓安裝器跳過所有驗證；版本包的簽章擋不住
這種情況。發布用的私鑰預設只放在維護者發版的電腦上，不放在 GitHub 的 repo
secrets 裡（見「維護者」）；改在 GitHub Actions 簽章時，私鑰只在受保護的
Environment 裡，每次簽章都要維護者核准。

簽章擋得住的是：

- 只換掉 Release 附件或鏡像（`HESTIA_DOWNLOAD_BASE`）上的版本包或 `SHA256SUMS`；
- 把舊版本簽過的檔案放到新版本的位置：簽過的 `SHA256SUMS` 寫著版本包的檔名
  （`hestia-vX.Y.Z.tar.gz`），安裝器只接受和要裝的版本同名的那一行，版本包
  裡的 `.hestia-release` 也要是那個版本；App 觸發的升級只接受比目前新的版本；
- 用已經存好公鑰的安裝器升級：本機的公鑰檔、或你保留下來的安裝器，都不會因為
  新的 Release 換了公鑰就跟著相信新的。

要更強的保證，不要直接把下載的腳本交給 `sh`：

- 先下載 `install.sh`，看過內容，再用另一個管道（GitHub 以外的
  <https://hestia.maderaojen.me/release-key.txt>、已經安裝過的機器上的
  `~/.local/share/hestia/release-public.pem`、你信任的人）核對其中公鑰的指紋：

  ```bash
  sed -n '/-----BEGIN PUBLIC KEY-----/,/-----END PUBLIC KEY-----/p' install.sh \
    | sed "s/^EMBEDDED_RELEASE_PUBLIC_KEY='//; s/'\$//" \
    | openssl pkey -pubin -outform DER | openssl dgst -sha256
  ```

- 或自己放公鑰檔：核對過指紋的公鑰放在 `$HESTIA_HOME/release-public.pem`，或用
  `HESTIA_RELEASE_PUBLIC_KEY` 指定。
- 保留一份核對過的安裝器，之後用它升級（`HESTIA_VERSION=vX.Y.Z sh install.sh`）。

簽章保證內容真實，不保證版本最新：明確指定較舊的已簽章版本仍可安裝；
沒有指定版本時，安裝器不會降版。看到的「最新版本」來自 GitHub，攻擊者如果
擋得住或改得了它，可以讓主機停在目前的版本（不會更舊）。下載一律走 HTTPS
（TLS 1.2 以上，不接受轉到其他協定的轉址），`HESTIA_DOWNLOAD_BASE`、
`HESTIA_RELEASES_API` 只接受 `https://`（測試用 `file://`）。

## 更換金鑰

新公鑰寫進 `install.sh` 的 `EMBEDDED_RELEASE_PUBLIC_KEY`，和第一個用新私鑰
簽章的版本同一個 commit；這份文件的指紋與網站上的 `release-key.txt` 一起改。

已經安裝過的機器不會自動相信新公鑰：先用原本的信任根或其他獨立的管道核對
新指紋，明確更新本機的 `release-public.pem`（或 `HESTIA_RELEASE_PUBLIC_KEY`），
再升級。不要自動相信版本包或 Release 裡附帶的新公鑰。

## 維護者：簽章與發布

- 私鑰是 RSA 3072（`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072`），
  放在 repo 外，另外安全備份；永遠不隨版本發布。在維護者發版的 Mac 上，它存在
  macOS 的登入鑰匙圈裡，不是一般檔案：項目不信任任何程式，每次讀取 macOS 都會
  先詢問。發布時只在簽章那一步取出到只有本人能讀的暫存資料夾，簽完就刪掉；
  建置與測試（會執行套件的程式）時私鑰不在任何檔案裡。
- 發布時設定 `HESTIA_RELEASE_SIGNING_KEY`（私鑰）與 `HESTIA_RELEASE_PUBLIC_KEY`
  （公鑰）。發布腳本在動到任何東西之前確認：兩個都有、公私鑰相符，而且要發布的
  commit 裡 `install.sh` 內建的公鑰就是這一把（不然發出去的安裝器驗不過自己的
  Release）；任何一項不符就停止。
- 發布腳本把公鑰指紋與一行安裝寫進 Release 說明。
- 預設在維護者自己的電腦上發布與簽章，私鑰只在那裡，不放進任何 repo 的
  secrets。
- 改由 GitHub Actions 發布時，建置、簽章、發布分成不同的 job：建置與測試
  （會執行套件的程式）拿不到任何金鑰或 token；簽章的 job 只跑 `openssl`，私鑰
  是受保護的 Environment `release-signing` 的 secret，每次都要維護者核准才會
  執行，而且只簽「這個版本的版本包＋這個 tag 的 `install.sh`」的 `SHA256SUMS`；
  發布的 job 先用 `install.sh` 內建的公鑰驗過簽章與每個檔案的 SHA-256，才
  push 與建立 Release。這時維護者的 GitHub 帳號仍然是信任的一部分（兩步驟
  驗證、只給單一 repo 的 token）。
- 沒有設定金鑰的 dry run 只供檢視，產物沒有簽章，安裝器不會接受。
