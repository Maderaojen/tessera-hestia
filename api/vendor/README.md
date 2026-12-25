# 隨 Hestia 一起安裝的 Janus

此處放 Janus 的安裝包（`janus-<版本>.tar.gz`）與它的 `janus.json`（版本、SHA-256、來源 commit）。`scripts/install/janus.sh` 先核對 SHA-256 再安裝；不接受來源修改，換版時連同 `janus.json` 一起換。

共用套件（`@maderaojen/*`）不放這裡：開發時從私有套件庫用 `npm install` 安裝。公開版匯出時，`scripts/release-public.sh` 才把鎖定的版本打包進匯出內容的 `vendor/`，讓公開 repo 單獨就能建置。
