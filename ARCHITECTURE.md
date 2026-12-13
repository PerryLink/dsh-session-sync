# Architecture

## Overview

`dsh-session-sync` mirrors the DSH session store into a dedicated git worktree and syncs it to a user-provided remote, giving cross-device session continuity with no cloud service. Session files are treated as **opaque bytes**: the plugin never parses JSONL/zstd — the physical encoding belongs to the harness, and the plugin's only job is to move those bytes, merge append-only histories, and report state.

## Roles

- **Consumes public services only**: `sessions`, `commands`, `storageDomain`, `subprocess` (hard `inject`); `tools` (registered via `ctx.inject(['tools'], …)` when present); `userQuestions` / `approval` (optional `ctx.get`, fail closed when absent).
- **`lib/` is zero-DSH-dependency**: services are wired only at the boundary in `index.mjs`; `lib/` depends only on `node:` built-ins (the single sanctioned exception is `lib/domain.mjs`, which imports `zod` and `@deepseek-ai/dsh-storage-domain` because the domain record schema is a persistence-boundary validator).

## Module map

| Module | Responsibility |
|---|---|
| `index.mjs` | The single host face: `Config` schema + `resolveConfig`, `makeRunGit`, tool factories, the `/sync` command handler, auto modes, `apply()` |
| `lib/constants.mjs` | Vocabulary + protocol constants (backends, confirm channels, merge kinds, error codes, defaults, bounds) — zero dependency |
| `lib/errors.mjs` | Structured domain errors (`SyncError` with stable `code` + `details`) |
| `lib/paths.mjs` | Path resolution, nesting checks, and fork-file naming — pure |
| `lib/sanitize.mjs` | Pure display/log redaction (remote-URL credentials, tokens, `key=value` secrets, path-containment display) |
| `lib/merge.mjs` | Append-only three-way merge classification — pure |
| `lib/durability.mjs` | Host durability wait before an auto push: calls the public `ctx.sessions.flush(session)` barrier (the JSONL writer batches live events for up to 200 ms) with a timeout; never throws and never blocks the session |
| `lib/mirror.mjs` | Byte mirror from the session store into the worktree, restore back into the live store, and deletion protection (`node:fs`). Projection-aware: projected local copies are skipped as sources and reattached to the mirror's original header frame; `followSessionSymlinks` opts into contained links only |
| `lib/cwdmap.mjs` | Restore-time cwd matching/projection — pure (`cwdMap` longest-prefix + segment boundary, host-compatible `projectKey`, `--unmapped--` fallback) |
| `lib/sessionlog.mjs` | Session-log first frame read/rewrite (`node:zlib`): the header is its own zstd frame, so a projection replaces only that frame |
| `lib/projection.mjs` | Local projection state (`.git/dsh-session-sync-projection.json`): canonical↔projected path pairs, original cwd and header frame; plans restore placement and reconstructs canonical bytes on push |
| `lib/archive-status.mjs` | Per-device archive-status manifest (`status/<deviceId>.json`): read/merge (latest `at` per session wins, ties keep archived), publish on push (unarchive = tombstone), zero dependencies |
| `lib/fork-retention.mjs` | Fork-file lifecycle: collect, age from the filename stamp, plan (window + committed-only), remove. Shared by the opt-in push-time sweep and the explicit `sync_prune`; zero dependencies |
| `lib/git.mjs` | Git command layer: verb whitelist + argument assertions, never force-push/reset/rebase/branch-switch |
| `lib/backend.mjs` | Transport backend seam contract + pure `selectEncryptionMode` (backend/mode/warnings selection) |
| `lib/age.mjs` | age binary probe (`detectAge`) + file-based `ageEncrypt`/`ageDecrypt` (optional external binary, graceful degrade) |
| `lib/encrypted.mjs` | `EncryptedBackend`: age-encrypted git transport (encrypt-then-push, decrypt-then-merge on plaintext, plaintext fallback); incremental re-encryption via `encrypted/.enc-manifest.json` (#41) |
| `lib/engine.mjs` | Sync orchestration: `push` (mirror → commit → push, reconcile-and-retry once on rejection), `pull` (commit → fetch → three-way merge), `status` |
| `lib/status.mjs` | Read-only status collection (no fetch, no writes) |
| `lib/render.mjs` | Result text rendering (pure, JSON-safe inputs) |
| `lib/gate.mjs` | Confirmation gate + session-event adaptive gate |
| `lib/repair.mjs` | Post-pull top-up of the host's derived caches: session titles (`session_projcache`) and workspace grouping (`workspace.json`). Additive only; never fails a pull |
| `lib/domain.mjs` | The `session-sync` storage-domain spec (state table, singleton key) |

## Data flow

```text
$DSH_HOME/sessions ──byte mirror──▶ <repoDir>/sessions ──git──▶ custom remote
```

1. **Mirror** copies each session file as opaque bytes into the worktree (symlinks refused by default, deletions only for files that vanished at the source and are neither fork files nor host-private artifacts). Host-private artifacts (`session.lock`, the harness session lease, and `session.migration.*.tmp` staging files) are runtime state, not syncable content: the mirror neither copies them in nor deletes them from the worktree. With `followSessionSymlinks: true` only links whose `realpath` stays inside `sessionRoot` are read (still never written through), and every skipped link is reported.
2. **Commit** records the mirror as a git commit (plugin identity, never the user's git identity).
3. **Push/pull** move commits to/from the configured remote over `ctx.subprocess`-driven git.
4. **Restore projection (`cwdMap`)** — a cross-OS session's `header.cwd` is not natively absolute on the receiving host, so neither the workspace index nor the JSONL backend can read it. On restore, `lib/cwdmap.mjs` maps the origin prefix to a local path (longest prefix, segment boundary), `lib/projection.mjs` rewrites the **first frame of the local copy only**, and the file lands at `<projectKey(mapped cwd)>/<sessionId>/<file>` — the same formula the host validates. The mirror keeps the origin device's bytes; on push the original header frame is reattached, so the remote sees only the locally appended frames (byte-identical append-only merge, no fork churn). Without a mapping entry a cross-platform cwd goes read-only to `<sessionRoot>/--unmapped--` (visible, `cwdUnmapped` in status, never a push source) and its mapped directory is created so the host can group it.
5. **Import pass (every pull)** — after the merge (or with no new remote commits at all) the pull re-runs the restore into the live store. This decouples *import* from *merge*: a config change (`importMode`, `cwdMap`) takes effect on the next pull instead of waiting for the remote to advance, and unchecking `importMode: non-archived` re-imports the full list because the backup still holds every session. Existing local copies are never deleted by the import filter; it only decides what is written.

## Archive status and import filtering

Sync **up** is never filtered: every session file is mirrored and pushed, and every device publishes its own archive set at `status/<deviceId>.json` (sibling of `device.txt`, outside `sessions/`). Each file holds `{ version, deviceId, updatedAt, entries: { <sessionId>: { archived, at } } }`; a device only ever writes its own file, so git never conflicts on these. Unarchiving writes an `archived: false` tombstone. The pull merges all devices' files with **latest `at` wins per session** (a tie keeps the archived side, i.e. fails toward not importing), unions the result with the local live archive set, and — when `importMode: non-archived` — passes an `isSessionArchived(id)` predicate to `restoreSessionRoot`, which skips those sessions (counter `archivedSkipped`) while leaving the mirror untouched. Import filtering is not a deletion pass: a previously imported copy is preserved (its projection entry is carried forward), which keeps cleanup a user decision. The archive set is read through the host's already-open `workspace` storage domain (`ctx.storageDomain.get('workspace').global.get()`) with a `$DSH_HOME/storages/workspace.json` fallback; when neither is readable the plugin fails open (imports everything, one warning) rather than guessing.

## Conflict resolution — never silently overwrite

The three-way merge compares `base` (merge base), `ours` (local), and `theirs` (remote) per file:

| Verdict | Condition | Outcome |
|---|---|---|
| `identical` | `ours == theirs` | keep ours |
| `ours-only` | `theirs == base` | keep ours |
| `theirs-only` | `ours == base` | adopt theirs (remote-only append) |
| `append-both` | both appended past base | keep ours + fork file for theirs |
| `diverged` | neither is a superset | keep ours + fork file for theirs |

Fork files are named `<basename>.remote-fork-<UTC 14-digit yyyyMMddHHmmss>-<device8>` (`forkFileName` rejects any non-14-digit stamp, so both backends must strip the ISO separators `-`, `:`, and `T`); nothing deletes or overwrites them **implicitly**, so both lineages always survive a merge. Their lifecycle is the one exception, and it is additive and off by default: `forkRetentionDays` (days, `0` = off) makes each push first remove **committed** forks older than the window (a pull never sweeps), and `sync_prune` / `/sync prune` run the same sweep on demand (dry-run by default). In encrypted mode the mirror's `sessions/` tree is gitignored, so forks there are never committed and the prune can only report them; the configured window is forwarded to the degraded plaintext engine. The sweep reads age from the filename stamp, refuses while a merge is in progress, and never touches a fork that is not in the git index — an uncommitted fork is the residue of an interrupted write and is left for manual review. Deletion is not loss: the bytes remain in the mirror history, and the result names the recovery commit. `sync_status` prints the retention state and the fork count on every call. When a conflicting session is live and has no open turn, the plugin also forks the session at the harness level and injects a persistent `user/message` notice into the child. The session-level mapping follows the host's real session-store layout `$DSH_HOME/sessions/<projectKey>/<sessionId>/<file>` — `projectKey` is derived from the session `cwd` (`_no-cwd` when absent) and `sessionId` is the host's `encodeSegment` form, which `lib/paths.mjs` decodes back (`~XXXX` escapes). Fork paths that do not fit that shape (or the legacy flat `<mirrorDir>/<sessionId>/<file>` form) are reported with a warning and never silently dropped; the fork files themselves are always preserved.

## Post-pull repair of derived caches

The mirror carries **opaque session bytes only**. Two host-side caches that decide how a
session is *displayed* live outside `sessionRoot` and are never synced:

| Cache | Location | Effect when stale |
|---|---|---|
| Title projection | `storages/session_projcache/sessions/<session>.json` | list shows **untitled** until the session is opened and its log replayed |
| Workspace grouping | `storages/workspace.json` → `tables.workspaces[].sessionIds` | session shows **ungrouped** permanently |

Neither is rebuilt when a new session file appears. Grouping is the sharper case:
`WorkspaceRegistry.bootstrap()` — the only code that derives a workspace from a session's
`header.cwd` — runs **once**, guarded by `if (!this.state.initialized)`. A pulled session
whose cwd was never seen on this device therefore never gets a workspace record.

With `repairAfterPull: true` (default), `lib/repair.mjs` runs after every successful merge:

1. **Titles** — reads each session log's `session/title` events and writes a *predecessor*
   projection-cache record. The record deliberately omits `formatVersion`, which makes the
   host serve its title through `cachedPredecessorTitle()` while `cachedSnapshot()` and the
   hydration path reject it: the title is visible, but the record can never seed state
   folding. Rows are appended to an existing record when its title is empty.
2. **Grouping** — goes through the host's public API only: `workspaceRegistry.create(path)`
   plus `Workspace.attachSession(id)`, both of which re-validate the canonical cwd and refuse
   a session whose header has no cwd. No registry exposed → reported as unsupported, no
   direct writes.

Both steps are **additive**: no existing workspace path, title, or session ownership is
modified, no canonical path is registered twice, and a session is never attached to two
workspaces. Every failure is logged as a warning; a repair error never fails a pull.

## Confirmation gate

`pull`/`push` (command and tools) cross `confirmSync`. `confirmVia: auto` prefers `userQuestions` then `approval`; an explicit `userQuestions` or `approval` forces one channel. With no answerer the operation **fails closed**. Read-only surfaces (`status`/`diff`/`log`) never ask. The `approval` channel requires an open turn (tools run inside a turn; `/sync` runs between turns and is directed to mount `userQuestions`).

## Session events (adaptive gate)

`sync/push`, `sync/pull`, and `sync/conflict` are declared through `SessionEventMap` declaration merging in `types.d.ts`. At runtime the plugin appends one only when either (a) the host's `KNOWN_SESSION_EVENT_TYPES` already includes the type, or (b) the host `Session.append` exposes the `ignorable` envelope (`probeIgnorableAppend`). On `0.1.0-rc.6`, `0.1.0-rc.8`, and `0.1.1-rc.2` neither is true (rc.2's `append` takes no envelope for non-surface types; `ignorable` is a read-path marker only), so the gate stays closed and appends are skipped — sessions keep loading. Once a host records the types, appends turn on automatically; the gate is never removed by hand.

## Storage domain

Sync metadata (`deviceId`, `lastPullAt`, `lastPushAt`, `lastPushHead`, `lastError`) lives in the `session-sync` storage domain (`state` table, singleton key). The device id is a random UUID also written to `device.txt` in the sync repository for cross-device fork attribution.

## Auto modes — all reversible

Every automatic behavior is a Cordis effect, so stop/hot-reload removes it:

- `autoPullOnStart` — `ctx.effect` pulls once on mount.
- `autoPushOnTurnEnd` — `ctx.on('session/event')` pushes after `turn/end`, but only after `ctx.sessions.flush(session)` has drained the host's buffered writes (bounded by `durabilityTimeoutMs`, default 2000 ms; on timeout it logs and pushes the current on-disk snapshot).
- `pullIntervalMinutes` — `ctx.effect` wraps a `setInterval` periodic pull (the disposer clears the timer).

Auto runs are covered by the config grant and never re-confirm.

## Safety boundaries

- **Verb whitelist** in `lib/git.mjs`; `-f`/`--force`/`--force-with-lease`/`+refspec`, `reset`, `clean`, `rebase`, and branch-switch `checkout` are refused.
- **Path containment** before any join (`PATH_UNSAFE` fails loud).
- **Symlinks never followed by default** on either side of the mirror. `followSessionSymlinks: true` (opt-in) reads only links whose `realpath` stays inside `sessionRoot`; writes still refuse link targets and escape paths.
- **Restore projection never rewrites the synced bytes.** Only the local copy's first frame changes; the mirror always receives the origin header frame plus the locally appended frames, so cross-platform mapping cannot create meaningless divergence.
- **Sanitize before display/log** — remote-URL credentials, tokens, and `key=value` secrets are redacted before reaching the model or the log.
- **Bounded subprocesses** — git runs with `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0`, deadline- and signal-bounded, with a per-stream output cap.

## Upstream asks (recorded, not implemented)

- **Host-side cwd alias for session indexing.** `dsh-workspace` indexes sessions by `realpath(header.cwd)` and `session-persistence-jsonl` rejects a header whose cwd is not natively absolute, so cross-OS visibility currently requires the plugin to rewrite a local copy of the header and move the file into the projected project directory. A host-level alias/foreign-root mapping (or a `SessionHeader` cwd override at read time) would let the mirror stay byte-identical everywhere and drop the projection state.

- **Session-directory layout version marker.** The mirror maps fork files back to sessions by path shape (`<projectKey>/<sessionId>/<file>` plus the legacy flat form). A version marker in the session-directory layout would let a future plugin declare which layout it understands instead of sniffing segment shapes; recorded here per the 0.1.6 adaptation review (P2, no code change requested).

## Backend vocabulary

`backend: git` is the plaintext mirror transport. `backend: encrypted` wraps the same git transport with an **age** layer above the mirror: the plaintext mirror (`sessions/`) stays local-only (`.gitignore`), each session file is age-encrypted into `encrypted/**/*.age`, and only ciphertext is committed/pushed. Pulls decrypt the remote/base trees back to plaintext and run the same append-only three-way merge locally, then re-encrypt. Re-encryption is incremental (issue #41): `encrypted/.enc-manifest.json` (`{version: 1, entries: {<plaintext rel>: <sha256>}}`) lets `encryptTree()` reuse an existing ciphertext without invoking `age` whenever the plaintext hash and the ciphertext file are both unchanged — age output is salted, so the previous unconditional re-encryption changed every blob on every push and forced a full-tree git snapshot each time. The manifest is written atomically (temp + rename) and only when its bytes change; a missing, corrupt, oversized or unknown-version manifest (first bootstrap, or an upgrade from a client that predates the format) causes one full rebuild, and a legacy client that prunes it as a foreign file in the ciphertext tree triggers the same single rebuild without data loss. It is committed next to the ciphertext and therefore exposes relative paths (already visible as `.age` filenames) and plaintext hashes — never session bytes; the five READMEs' threat models state this. When `age` is absent or `ageRecipient`/`ageIdentity` is empty, the encrypted backend **degrades to plaintext git** and warns explicitly (status/log) — it never silently claims encryption. `object-storage` is an interface placeholder and fails loud at load.
