# dsh-session-sync

> セッションストアを自分で管理する git リポジトリへミラーリング——デバイス間同期でも競合時は双方を保持し、1 ターンも失いません。

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

```sh
dsh plugin --profile web add dsh-session-sync
```

> コミュニティ製プラグインであり、DeepSeek 公式とは無関係です。正規リポジトリ：`PerryLink/dsh-session-sync`（Gitee ミラーあり）。

![dsh-session-sync 実機 DSH Web UI スクリーンショット：Plugins → Installed 詳細ページで Session Sync と 1 total · 1 running を表示](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*実機 DSH Web UI キャプチャ（2026-12-13、DSH `dsh-v0.3.0-rc.1`）：Plugins → Installed 詳細ページと稼働中コンポーネントの状態。*

### インストール直後に試す最初の一言

> `/sync status` を実行してミラーブランチ・リモート状態・未コミット変更を確認するか、`sync_status` ツールで構造化サマリーを取得してください。

## 概要

`dsh-session-sync` は DeepSeek Harness 向けのホスト専用クロスデバイス同期プラグインです。`$DSH_HOME/sessions` を不透明なバイト列のまま専用 git ワークツリーへミラーリングし、自分で管理するプライベート git リモートと同期します。分岐が発生しても append-only 三方マージで双方を保持（リモート側は fork ファイルとして保存）し、オプションの `age` 暗号化やクロスプラットフォーム `cwdMap` パス投影にも対応します。

## クイックスタート

1. 対象プロファイルにプラグインをインストールします：

```sh
dsh plugin --profile web add dsh-session-sync
```

2. プロファイルパッチでプライベート git リモートを指定します：

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. プロファイルを再起動し、`/sync status` で状態を確認したうえで `/sync pull` または `/sync push` を実行します。

> **事前認証の注意**：内部の git サブプロセスは `GIT_TERMINAL_PROMPT=0` の非対話モードで動作します。`/sync pull` / `/sync push` の前に非対話 SSH 鍵または Git Credential Manager と `remote` 設定を確認してください。

## 主な機能

- **不透明バイトミラーリング**：JSONL/zstd の中身を解釈せず物理バイトをそのまま同期し、将来の形式変更にも耐え、追加のモデル呼び出しコストもゼロです。
- **append-only 三方マージ（Keep-Both + Fork）**：競合時はローカルを元パスに残し、リモート版を `<basename>.remote-fork-<UTC>-<device8>` として保存。暗黙の上書きや `force-push` は一切行いません。
- **オプションの `age` リモート暗号化**：`backend: encrypted` でコミット前に `encrypted/**/*.age` へ暗号化。`age` や鍵が不足する場合は明示的に警告し、平文 git へフォールバックします。
- **クロスプラットフォーム `cwdMap` と自動モード**：Windows ↔ Linux 間のパス接頭辞投影に加え、起動時 pull・ターン終了時自動 push（`ctx.sessions.flush` バリア付き）・定期 pull を設定できます。

## 動作の仕組み

![dsh-session-sync ワークフロー：デバイス A が確認ゲート経由で自有 git リモートへ push し、デバイス B が pull して三方マージと fork 保持を実施](docs/assets/dsh-session-sync-flow-v5-light.svg)

すべての書き込み同期（`pull` / `push` / `prune --apply`）は確認ゲート（`userQuestions` または `approval`、応答者なしは fail-closed）を通過します。専用ワークツリーは独立初期化され、git サブプロセスは `GIT_TERMINAL_PROMPT=0` とタイムアウト境界で実行されます。

## コマンド・ツール・UI

| エントリー | 読み取り専用 | 要確認 | 説明 |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | はい | いいえ | ブランチ、伏字リモート、ahead/behind、未コミット変更、fork 一覧、ログを確認 |
| `/sync` (`pull` / `push` / `prune`) | いいえ | はい | 三方マージ pull（keep-both）、ミラー commit & push、古い fork のプレビュー/整理 |
| `sync_status` | はい | いいえ | モデルから呼び出せるミラー状態取得ツール |
| `sync_pull` / `sync_push` / `sync_prune` | いいえ | はい | ターン内で呼び出せる pull・push・fork 整理ツール |

## 設定

代表的な 8 個の設定キーを以下に示します。全 27 キーと暗号化・投影の詳細は [docs/configuration.md](docs/configuration.md) を参照してください。

| 設定キー | デフォルト | 説明 |
|---|---|---|
| `remote` | `''` | プライベート git リモート URL（`pull`/`push` 前に必須） |
| `backend` | `'git'` | 同期バックエンド：`git`（平文ミラー）または `encrypted`（`age` 暗号化） |
| `branch` | `'main'` | リモートブランチ名 |
| `autoPushOnTurnEnd` | `false` | 各ターン終了後に自動 push |
| `pullIntervalMinutes` | `0` | N 分ごとの定期 pull（`0` で無効、最大 `10080`） |
| `cwdMap` | `[]` | 復元時のクロスプラットフォーム cwd 接頭辞投影 `[{from, to}]` |
| `forkRetentionDays` | `0` | コミット済み旧 fork の保持日数（`0` で無期限保持） |
| `confirmVia` | `'auto'` | 確認チャネル：`auto` / `userQuestions` / `approval` |

## セキュリティ境界・権限・既知の制限

- **宣言権限**：`filesystem:read`、`filesystem:write`、`session-log:read`、`network:git-remote`、`subprocess:git`、`credentials:none`。
- **認証情報とマスキング**：git や `age` の秘密鍵は保存せず、リモート資格情報や鍵フィールドは出力・ログでマスクします。シンボリックリンクやルート外パスも拒否します。
- **暗号化の境界**：`backend: encrypted` はセッション本文を保護しますが、git メタデータ（コミット時刻、パス構造、`encrypted/.enc-manifest.json` のハッシュ）はリモートから見えるため、必ずプライベートリポジトリを使用してください。
- **確認ゲートの前提**：`/sync` はターン間で動作するため、開いたターンがない場合は `confirmVia: userQuestions` を使うか、ターン内で `sync_*` ツールを呼び出してください。

## 互換性

DSH `>=0.4.0-rc.1 <0.5.0-0`（`0.4.1-alpha.1` PTC デフォルトモード対応：読み取り専用 `sync_status` に `isConcurrencySafe` を付与）· Node `^24.22.3 || >=26.13.1` · プロトコル `harness-profile` · ライセンス `Apache-2.0` · 最終検証 `dsh-v0.4.1-alpha.1`（2026-12-29）

## 拡張と応用

- **クロス OS 運用**：`cwdMap` で Windows と Linux のディレクトリ接頭辞を対応づけると、pull 時にローカルへ投影し push 時に元のヘッダバイトを復元するため余計な分岐が起きません。
- **古い fork の定期整理**：`forkRetentionDays: 30` または `/sync prune --older-than 30 --apply` で古い fork ファイルを整理できます（履歴は git コミットに残ります）。

## FAQ

**Q：複数端末から同じセッションを同時に編集すると上書きされますか？**
いいえ。append-only 三方マージがローカルを元パスに保ち、リモート側を `.remote-fork-*` に保存します。`force-push`、`reset`、`rebase` は実行しません。

**Q：`backend: encrypted` で `age` が見つからない場合、黙って平文送信されますか？**
明示的に警告を出して平文 git へフォールバックし、暗号化済みと偽ることはありません。`/sync status` で警告がないことを確認してから push してください。

## エコシステムと相互運用

`dsh-session-sync` は PerryLink DSH プラグインファミリーの一員で、メモリ・バックアップ・ワークフロー系プラグインと併用できます。全一覧は [docs/family.md](docs/family.md) をご覧ください。

## 開発とライセンス

```sh
pnpm install
pnpm run check
```

[Apache-2.0](LICENSE) ライセンスのもとで公開されています。
