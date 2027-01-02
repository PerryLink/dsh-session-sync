# dsh-session-sync

Mirror your session store into a git repository you control—sync across devices, keep both sides on conflict, never lose a turn.

![dsh-session-sync real DSH Web UI screenshot: Plugins → Installed detail page](assets/dsh-session-sync-plugins-card-2026-12-13.png)

## What It Does

Mirrors `$DSH_HOME/sessions` as opaque bytes into a dedicated git worktree synced to your own private git remote with no third-party cloud service. Conflicts use append-only three-way merge with keep-both fork preservation (`.remote-fork-*`), plus optional `age` remote encryption and cross-platform `cwdMap` path projection.

## Try Right After Installing

- Type `/sync status` to inspect branch state, redacted remote URL, ahead/behind counts, and pending changes.
- After configuring `remote` and non-interactive SSH keys, run `/sync pull` or `/sync push`.
- Agents can also call `sync_status`, `sync_pull`, `sync_push`, and `sync_prune` during a turn.

## Highlights

- **Opaque Byte Mirroring**: Copies physical session bytes without parsing JSONL/zstd and with zero extra LLM cost.
- **Keep-Both + Fork Three-Way Merge**: Never runs `force-push`, `reset`, or silent overwrites; divergent remote files are saved as `<basename>.remote-fork-<UTC>-<device8>`.
- **Optional `age` Remote Encryption**: With `backend: encrypted`, encrypts files to `encrypted/**/*.age` before commit; explicitly warns and falls back to plain git if `age` or keys are missing.
- **Cross-Platform `cwdMap` & Confirmation Gate**: Projects Windows ↔ Linux path prefixes on restore and gates every mutating sync (`pull` / `push` / `prune --apply`) fail-closed.

## Install

```sh
dsh plugin --profile web add dsh-session-sync
```

## Key Configuration

| Key | Default | Description |
|---|---|---|
| `remote` | `''` | Private git remote URL (required before `pull`/`push`) |
| `backend` | `'git'` | Sync backend: `git` (plain mirror) or `encrypted` (`age`) |
| `branch` | `'main'` | Remote branch name |
| `autoPushOnTurnEnd` | `false` | Auto-push after each closed turn |
| `pullIntervalMinutes` | `0` | Periodic pull interval in minutes (`0` disables, max `10080`) |
| `cwdMap` | `[]` | Cross-platform cwd prefix projection table `[{from, to}]` |
| `forkRetentionDays` | `0` | Retention days for committed old forks (`0` keeps forever) |
| `confirmVia` | `'auto'` | Confirmation channel: `auto` / `userQuestions` / `approval` |

See `docs/configuration.md` for all 27 configuration keys. Licensed under Apache-2.0.
