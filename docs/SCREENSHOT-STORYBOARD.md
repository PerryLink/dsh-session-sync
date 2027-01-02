# dsh-session-sync 截图与视觉资产分镜脚本

## 既有资产清单（保留不动）

- `docs/assets/dsh-session-sync-plugins-card-2026-12-13.png`：DSH Web UI 真实截图（Plugins → Installed 详情页，展示 Session Sync 与组件状态 `1 total · 1 running`）。
- `docs/assets/dsh-session-sync-flow-v5-light.svg`：工作原理流程图（设备 A 镜像提交 -> 确认门推送至自有 git 远端 -> 设备 B 拉取三方合并与 fork 保留）。
- `docs/social-preview.png`：仓库社交预览图。

## 补拍 / 迭代建议分镜（1440×900，脱敏环境）

1. **镜 1：`/sync status` 状态卡片**
   - 画面：会话中输入 `/sync status`，展示分支名、已脱敏远端地址、ahead/behind 计数与干净工作树状态。
   - 脱敏检查：远端地址使用占位仓库名，无真实 SSH/Token 凭据。
2. **镜 2：写入同步确认门（`pull` / `push`）**
   - 画面：执行 `/sync push` 或模型调用 `sync_push` 时弹出的 `userQuestions` / `approval` 确认卡片。
3. **镜 3：分歧 Fork 保留提示**
   - 画面：双端并发写入后拉取产生的 `.remote-fork-*` 通知与 `/sync diff` 只读差异视图。
