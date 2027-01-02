# dsh-session-sync

> Mirror your session store into a git repository you control—sync across devices, keep both sides on conflict, never lose a turn.

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)

```sh
dsh plugin --profile web add dsh-session-sync
```

> Community plugin, unaffiliated with DeepSeek. Canonical repository: [PerryLink/dsh-session-sync](https://github.com/PerryLink/dsh-session-sync) ([Gitee mirror](https://gitee.com/perrylink/dsh-session-sync)).

![dsh-session-sync real DSH Web UI screenshot: Plugins → Installed detail page showing Session Sync and component status 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*Real DSH Web UI capture (2026-12-13, DSH `dsh-v0.3.0-rc.1`): Plugins → Installed detail page and running component status.*

<!-- automd:npm-downloads -->
> npm total downloads: **22,500** (2026-08-16 to 2026-12-21, [official API](https://api.npmjs.org/downloads/point/2026-08-16:2026-12-21/dsh-session-sync); raw npm count incl. CI/mirrors/bots)
<!-- /automd:npm-downloads -->

## Introduction

`dsh-session-sync` is a host-side cross-device session sync plugin for DeepSeek Harness. It mirrors `$DSH_HOME/sessions` as opaque bytes into a dedicated git worktree and syncs to your own private git remote with no third-party cloud service—using append-only three-way merge with keep-both fork preservation, optional `age` remote encryption, and cross-platform `cwdMap` projection.

## Quick Start

1. Install the plugin into your target profile:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. Point the plugin to your private git remote in your profile patch:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. Restart the profile, run `/sync status` to inspect the mirror state, and use `/sync pull` or `/sync push` when ready.

> **Auth prerequisite**: Because git runs non-interactively with `GIT_TERMINAL_PROMPT=0`, verify that your SSH key (e.g. `ssh -T git@github.com`) or Git Credential Manager works without interactive password prompts before running `/sync pull` or `/sync push`.

## Core Capabilities

- **Opaque-Byte Mirroring**: Copies session files verbatim without parsing JSONL/zstd internals, staying forward-compatible with harness storage changes at zero model-call overhead.
- **Append-Only Three-Way Merge (Keep-Both + Fork)**: Keeps the local version at its original path and preserves the remote side as `<basename>.remote-fork-<UTC>-<device8>` with a session-level fork notice—never silently overwriting or force-pushing.
- **Optional `age` Remote Encryption**: Setting `backend: encrypted` encrypts mirrored bytes into `encrypted/**/*.age` before commit/push and decrypts locally before merge; missing `age` or keys trigger explicit warnings and plaintext fallback.
- **Cross-Platform `cwdMap` & Auto Modes**: Projects Windows ↔ Linux working-directory prefixes on restore and supports optional pull-on-start, push-on-turn-end (with `ctx.sessions.flush` durability barrier), and scheduled periodic pulls.

## How It Works

![dsh-session-sync workflow: device A mirrors and pushes sessions through the confirmation gate to your private git remote; device B pulls, runs per-file three-way merge, and preserves divergent remote bytes as fork files](docs/assets/dsh-session-sync-flow-v5-light.svg)

Every mutating sync operation (`pull`, `push`, `prune --apply`) passes through a confirmation gate (`userQuestions` or `approval`, failing closed if no responder exists). The mirror repo initializes independently inside `repoDir` and runs git with `GIT_TERMINAL_PROMPT=0` and strict timeouts.

## Commands, Tools & UI

| Surface | Read-Only | Confirmation | Purpose |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | Yes | No | Inspect branch, redacted remote, ahead/behind counts, dirty files, forks, and git log |
| `/sync` (`pull` / `push` / `prune`) | No | Yes | Fetch/merge (keep-both), mirror/commit/push, or dry-run/prune old committed forks |
| `sync_status` | Yes | No | Model-callable mirror status tool |
| `sync_pull` / `sync_push` / `sync_prune` | No | Yes | Model-callable pull, push, and fork pruning tools |

## Configuration

The 8 most common configuration keys are listed below. For all 27 keys, defaults, and encryption/projection details, see [docs/configuration.md](docs/configuration.md).

| Key | Default | Description |
|---|---|---|
| `remote` | `''` | Private git remote URL (required before `pull`/`push`) |
| `backend` | `'git'` | Sync backend: `git` (plaintext mirror) or `encrypted` (`age` encryption) |
| `branch` | `'main'` | Target remote branch name |
| `autoPushOnTurnEnd` | `false` | Automatically push after each closed turn |
| `pullIntervalMinutes` | `0` | Periodic pull interval in minutes (`0` disables; max `10080`) |
| `cwdMap` | `[]` | Cross-platform cwd prefix projection table `[{from, to}]` on restore |
| `forkRetentionDays` | `0` | Retention window in days for committed forks (`0` keeps all) |
| `confirmVia` | `'auto'` | Confirmation channel: `auto`, `userQuestions`, or `approval` |

## Security Boundaries, Permissions & Known Limitations

- **Declared Permissions**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`.
- **Credential & Path Safety**: Never stores git or `age` keys; redacts remote URL credentials and secrets before logging or returning to the model, and enforces strict path containment (rejecting symlinks and root escapes).
- **Encryption Scope**: `backend: encrypted` encrypts mirrored session bytes on the remote, while git metadata (commit timestamps, path layout, and `encrypted/.enc-manifest.json` hashes) remains visible—always use a private repository.
- **Confirmation Gate**: Because `/sync` runs between turns without an open turn for `approval`, mount `userQuestions` (or set `confirmVia: userQuestions`), or invoke `sync_*` tools inside a turn.

## Compatibility

<!-- automd:compat -->
DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `>=24.9.0 <25 || >=26.13.1` · Protocol `harness-profile` · License `Apache-2.0`
<!-- automd:compat -->

## Extensions & Advanced Usage

- **Windows ↔ Linux Sync**: Map `C:\Users\me` to `/home/me/win` via `cwdMap` so restored sessions appear under local workspaces while keeping source headers intact on push to avoid spurious forks.
- **Scheduled Fork Cleanup**: Set `forkRetentionDays: 30` or run `/sync prune --older-than 30 --apply` to clean up older committed fork files while keeping their history recoverable in git.

## FAQ

**Q: Can concurrent edits on two devices overwrite a session?**
No. Append-only three-way merge keeps the local file at its original path and saves the remote version as `.remote-fork-*`, never running `force-push`, `reset`, or `rebase`.

**Q: What happens if `age` is missing when `backend: encrypted` is configured?**
The plugin emits an explicit warning and falls back to plaintext git rather than pretending encryption succeeded. Check `/sync status` for warnings before pushing.

## Ecosystem & Interoperability

`dsh-session-sync` is part of the PerryLink DSH plugin family and composes cleanly with memory, backup, and workflow plugins. See the full 99-plugin catalog in [docs/family.md](docs/family.md).

## Development & License

```sh
pnpm install
pnpm run check
```

Licensed under [Apache-2.0](LICENSE).

<!-- automd:footer -->
