# dsh-session-sync

> 將工作階段儲存庫鏡像為你自己掌控的 git 倉庫——跨裝置同步，衝突兩邊都保留，絕不遺失任何一輪對話。

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

```sh
dsh plugin --profile web add dsh-session-sync
```

> 社群外掛，與 DeepSeek 官方無關。唯一上游倉庫：`PerryLink/dsh-session-sync`（另提供 Gitee 鏡像）。

![dsh-session-sync 實機 DSH Web UI 截圖：Plugins → Installed 外掛詳情頁，顯示 Session Sync 與元件狀態 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*實機 DSH Web UI 截圖（2026-12-13，DSH `dsh-v0.3.0-rc.1`）：Plugins → Installed 外掛詳情頁與元件執行狀態。*

### 裝完後第一句試試

> 輸入 `/sync status` 查看目前工作階段鏡像分支、遠端同步狀態與未提交變更，或呼叫 `sync_status` 工具取得結構化同步摘要。

## 簡介

`dsh-session-sync` 是面向 DeepSeek Harness 的純主機端跨裝置工作階段同步外掛。它將 `$DSH_HOME/sessions` 以不透明位元組鏡像至專用 git 工作樹，並同步到你自己掌控的私有 git 遠端，無需第三方雲端服務；發生分歧時採用 append-only 三方合併保留雙方版本（遠端版本另存為 fork 檔案），並支援可選 `age` 端對端遠端加密與跨平台 `cwdMap` 路徑投影。

## 快速上手

1. 將外掛安裝至目標 profile：

```sh
dsh plugin --profile web add dsh-session-sync
```

2. 在 profile patch 中指向你的私有 git 遠端：

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. 重新啟動 profile 後，在工作階段中執行 `/sync status` 檢查鏡像狀態，再依需求執行 `/sync pull` 或 `/sync push`。

> **前置驗證提示**：底層 git 子行程以 `GIT_TERMINAL_PROMPT=0` 非互動模式執行，使用 `/sync pull` 或 `/sync push` 前請先確認已設定免互動 SSH Key 或 Git Credential Manager，並已填寫 `remote`。

## 核心能力

- **不透明位元組鏡像與零解析**：直接搬運工作階段實體位元組，不解析 JSONL/zstd 內容，相容宿主後續格式演進且零額外模型呼叫開銷。
- **append-only 三方合併（Keep-Both + Fork）**：分歧時本機版本維持原路徑，遠端版本另存為 `<basename>.remote-fork-<UTC>-<device8>` 並發出工作階段通知，絕不靜默覆寫或 `force-push`。
- **可選 `age` 遠端加密**：啟用 `backend: encrypted` 後在提交前將鏡像加密為 `encrypted/**/*.age`，拉取合併前於本機解密；缺少 `age` 或金鑰時會明確告警並降級為明文 git。
- **跨平台 `cwdMap` 投影與自動模式**：支援 Windows ↔ Linux 路徑前綴投影還原，並可按需開啟啟動拉取、每輪結束自動推送（附 `ctx.sessions.flush` 落盤屏障）與定時拉取。

## 工作原理

![dsh-session-sync 工作流程：裝置 A 將工作階段鏡像提交並經確認門推送至自有 git 遠端，裝置 B 拉取後逐檔三方合併並保留分歧 fork 檔案](docs/assets/dsh-session-sync-flow-v5-light.svg)

每次寫入同步（`pull` / `push` / `prune --apply`）皆先通過確認門（`userQuestions` 或 `approval`，無應答者時 fail-closed）；本機專用工作樹獨立初始化，不污染外層倉庫，git 子行程於 `GIT_TERMINAL_PROMPT=0` 與逾時邊界下執行。

## 指令、工具與介面

| 入口 | 唯讀 | 需確認 | 作用說明 |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | 是 | 否 | 查看分支、脫敏遠端、領先/落後、未提交變更、fork 清單與提交紀錄 |
| `/sync` (`pull` / `push` / `prune`) | 否 | 是 | 拉取合併（keep-both）、鏡像提交推送、預演或清理已提交舊 fork |
| `sync_status` | 是 | 否 | 模型可呼叫的鏡像狀態查詢工具 |
| `sync_pull` / `sync_push` / `sync_prune` | 否 | 是 | 模型於輪次內可呼叫的拉取、推送與 fork 清理工具 |

## 設定

以下列出最常用的 8 個核心設定鍵；全部 27 個設定鍵、預設值與加密/投影說明見 [docs/configuration.md](docs/configuration.md)。

| 設定鍵 | 預設值 | 說明 |
|---|---|---|
| `remote` | `''` | 私有 git 遠端位址（`pull`/`push` 前必填） |
| `backend` | `'git'` | 同步後端：`git`（明文鏡像）或 `encrypted`（`age` 加密） |
| `branch` | `'main'` | 遠端分支名稱 |
| `autoPushOnTurnEnd` | `false` | 每個關閉輪次後自動推送 |
| `pullIntervalMinutes` | `0` | 每 N 分鐘週期拉取（`0` 為關閉，最大 `10080`） |
| `cwdMap` | `[]` | 還原期跨平台 cwd 前綴投影表 `[{from, to}]` |
| `forkRetentionDays` | `0` | 已提交舊 fork 保留天數（`0` 為永久保留） |
| `confirmVia` | `'auto'` | 確認通道：`auto` / `userQuestions` / `approval` |

## 安全邊界、權限與已知限制

- **宣告權限**：`filesystem:read`、`filesystem:write`、`session-log:read`、`network:git-remote`、`subprocess:git`、`credentials:none`。
- **憑證與脫敏**：外掛不儲存 git 或 `age` 金鑰；輸出至模型與日誌的遠端位址憑證與金鑰欄位全面脫敏，並嚴格執行路徑收容檢查（拒絕符號連結與根目錄外路徑）。
- **加密邊界**：`backend: encrypted` 保護遠端工作階段內容，但 git 中繼資料（提交時間、路徑結構、`encrypted/.enc-manifest.json` 雜湊）仍對遠端可見，請務必使用私有倉庫。
- **確認門前提**：`/sync` 指令於兩輪之間執行，若無開啟輪次請使用 `confirmVia: userQuestions`，或於輪次內呼叫 `sync_*` 工具。

## 相容性

DSH `>=0.4.0-rc.1 <0.5.0-0`（已對齊 `0.4.1-alpha.1` PTC 預設模式：唯讀 `sync_status` 標註 `isConcurrencySafe`）· Node `^24.22.3 || >=26.13.1` · 協定 `harness-profile` · 授權 `Apache-2.0` · 最近核驗 `dsh-v0.4.1-alpha.1`（2026-12-29）

## 擴充與進階

- **跨系統協作**：透過 `cwdMap` 將本機前綴映射為另一作業系統路徑，拉取時自動投影本機副本，推送時還原原始首幀位元組，避免產生多餘分叉。
- **定期收斂舊 fork**：設定 `forkRetentionDays: 30` 或執行 `/sync prune --older-than 30 --apply` 清理已提交的舊 fork 檔案，歷史位元組仍保留於 git 提交紀錄中。

## FAQ

**Q：雙端同時修改同一工作階段會覆寫遺失嗎？**
不會。append-only 三方合併會保留本機原路徑並將遠端版本另存為 `.remote-fork-*` 檔案，絕不執行 `force-push`、`reset` 或 `rebase`。

**Q：`backend: encrypted` 缺少 `age` 時會靜默明文上傳嗎？**
外掛會明確告警並降級為明文 git，絕不假裝已加密；請先透過 `/sync status` 確認無告警再啟用推送。

## 生態與互操作

`dsh-session-sync` 是 PerryLink DSH 外掛家族成員，可與記憶、備份與工作流外掛協同使用。完整外掛目錄見 [docs/family.md](docs/family.md)。

## 開發與授權

```sh
pnpm install
pnpm run check
```

採用 [Apache-2.0](LICENSE) 授權條款開源。
