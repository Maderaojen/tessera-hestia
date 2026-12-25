# dev-platform-hooks

`settings.json`：dev-platform 的 `principles/install-hooks`（dev-platform#213）裝進使用者 Claude Code 設定（`~/.claude/settings.json`）的 `hooks`，2026-12-24 從 nova 實際的檔案取出（只留 `hooks`）。`host-load/queue-guard.ts` 靠命令開頭的 `: dev-platform-hook=heavy-run-guard;` 認出主機已經全域裝了佇列守門；dev-platform 改了寫法時，用新的檔案更新這份，`api/test/host-load/queue-guard.test.ts` 會重跑。
