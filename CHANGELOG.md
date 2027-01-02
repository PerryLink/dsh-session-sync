# Changelog

## [Unreleased]

### Fixed

- fix(pull): the first pull on a machine where `$DSH_HOME/sessions` does not exist yet no longer fails with `ENOENT`; the folder is created and the pull continues. A session root that disappears after this device has mirrored files from it still fails, so the loss is never pushed as a deletion (#50)

## [0.4.5] - 2027-01-02

- Docs: standardize the 11-language READMEs, market docs, and documentation gate.
- Release: patch version bump.

## [0.4.4] - 2026-12-28

- Compatibility: fix DSH `0.4.0-rc.1` typecheck/CI gates and republish.

## [0.4.3] - 2026-12-27

- Compatibility: support DeepSeek Harness `0.4.0-rc.1` and Node `>=24.9.0 <25 || >=26.13.1`.

## [0.4.2] - 2026-12-26

- fix(security): enforce fail-closed encrypted backend without plaintext fallback

## [0.4.1] - 2026-12-24

- Compatibility: align with DeepSeek Harness 0.4.0-alpha.1 (`dsh-v0.4.0-alpha.1`); refresh devDependencies/toolchain pins, append-only peer/engines clauses, and the five-language README verification stamps.

## [0.4.0] - 2026-12-24

### Changed

- feat(compat): index DSH 0.4.0 multi-folder workspace paths[] in repairGroups

## [0.3.23] - 2026-12-23

- Maintenance release: sync the latest repository state, metadata and documentation.

## [0.3.22] - 2026-12-21

- Maintenance release: sync the latest repository state, metadata and documentation.

## [0.3.21] - 2026-12-20

- Add v2 modules, tests and main-entry wiring.

## [0.3.20] - 2026-12-18

- Compatibility: verify against DeepSeek Harness 0.3.0-rc.4 and refresh the README verification stamps; devDependencies/toolchain pins are aligned to 0.3.0-rc.4 (engines.dsh/peers only append >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

## [0.3.19] - 2026-12-15

### Fixed

- Security, correctness, documentation, and DSH 0.3.x compatibility fixes from the 2026-12-14 audit; peer dependencies and docs aligned to the 0.3 line.

## [0.3.18] - 2026-12-15

### Fixed

- Security, correctness, documentation, and DSH 0.3.x compatibility fixes from the 2026-12-14 audit; peer dependencies aligned to the 0.3 line.

### Changed

- Docs: the compatibility table now describes the DeepSeek Harness `dsh-v0.3.0-rc.1` line the header already verified on 2026-12-12 — `engines.dsh` = `>=0.2.0-0 <0.4.0-0 || >=0.2.3-0 <0.3.0-0`, npm dev/test pins `0.3.0-rc.1` — instead of the retired `dsh-v0.2.2-rc.4` / `0.1.7-rc.2` line. The Spanish, Portuguese and Hindi READMEs now state the current version like the Chinese and English ones, and an incomplete duplicated verification line was removed. No code change.

## [0.3.17] - 2026-12-13

### Changed

- Images: add a **real DSH Web UI screenshot** of the installed plugin — the Plugins → Installed detail page captured from an isolated `DSH_HOME` (`dsh plugin --profile web add`, then `dsh web`), showing the name, version and the `1 total · 1 running` component status. All five READMEs link `docs/assets/dsh-session-sync-plugins-card-2026-12-13.png`; the existing demo image keeps its illustrative-mockup label. `capture.json` and `screenshots.json` record the real capture (command, selectors, assertions, SHA-256). No code/API change.

## [0.3.16] - 2026-12-13

### Fixed

- **An encrypted push no longer re-encrypts the whole session tree on every push (#41).** `encryptTree()` called `age` for every plaintext file on every push, and age output is salted — so every `encrypted/**/*.age` blob changed even when no session had changed. git therefore stored a full-tree snapshot on each push (reported: 209 MB / 294 files, 15 pushes ≈ 2.1 GB) and the default 120 s command timeout was reached. The ciphertext tree now carries `encrypted/.enc-manifest.json` (`{version: 1, entries: {<plaintext rel>: <sha256>}}`): each plaintext file is hashed (streamed, never buffered whole) and its existing ciphertext is reused whenever the hash is unchanged and the ciphertext file still exists, so `age` only runs for new and changed files. The stale-ciphertext sweep is unchanged and now treats the manifest as expected — a deleted plaintext still loses its `.age`, unknown files are still pruned — and the manifest itself is written atomically (temp file + rename), only when its bytes actually change, with entries sorted by plaintext path. A missing, corrupt, oversized (>16 MiB) or unknown-version manifest — first bootstrap, or an upgrade from a client that does not know the format — degrades to exactly one full re-encryption and rebuilds it; a legacy client that prunes the manifest as a foreign file in the ciphertext tree triggers the same single rebuild and never corrupts data. The manifest contains only paths already visible as `.age` filenames plus plaintext hashes (no session bytes), which is now documented in the five READMEs' threat model. Regression tests (`test/encrypt-incremental.test.mjs`, fake age runner — no system `age` needed) assert zero encryption calls on an unchanged push, one call per changed file, stale cleanup, manifest-loss/corruption/version rebuilds, legacy-tree upgrade, truncated-ciphertext repair, and an end-to-end real-git push sequence; a volume test over a 1,000-file tree pins 1,000 calls on bootstrap and 0 on the next unchanged push (0.3.15: 1,000 on every push).

## [0.3.15] - 2026-12-13

### Added

- **After a pull, the host's derived caches are topped up so synced sessions no longer stay "untitled / ungrouped".** The mirror carries opaque session bytes only; the title projection (`storages/session_projcache/sessions/*.json`) and the workspace grouping (`storages/workspace.json` → `tables.workspaces[].sessionIds`) live outside the session store and are never synced. Neither is rebuilt when a new session file appears, and `WorkspaceRegistry.bootstrap()` (the only code that derives a workspace from `header.cwd`) runs once behind `if (!this.state.initialized)`, so a pulled session with a previously unseen cwd was permanently ungrouped. With the new `repairAfterPull` option (default `true`), a successful merge now: writes a *predecessor* title-cache record (deliberately without `formatVersion`, so the title is served as a listing hint but can never seed a fold), and calls the host's public `workspaceRegistry.create()` + `workspace.attachSession()` to register the cwd's directory and attach its sessions. The repair is additive only — no existing workspace path, title, or ownership is modified — skips cwd-less legacy sessions, never attaches a session twice, and logs every failure as a warning instead of failing the pull. Disabled with `repairAfterPull: false`.
- **Archive-aware import (`importMode`) — sync up complete, sync down filterable.** Sync up is unchanged and never filtered: every session file, archived or not, is mirrored and pushed, and each device on the plaintext git backend now also publishes its own archive set to `status/<deviceId>.json` (`{entries: {sessionId: {archived, at}}}`, one file per device so the manifests never conflict; unarchiving writes an `archived: false` tombstone). On pull, the merged status (latest `at` per session across devices; a tie keeps the archived side) plus the local workspace archive set feed an `isSessionArchived(id)` predicate: with `importMode: non-archived`, `restoreSessionRoot` skips flagged sessions (`archivedSkipped`) and leaves the mirror untouched; `importMode: all` (default) imports everything as before. The pull's import pass now runs on every pull — after a merge, or with no new remote commits at all — so changing `importMode` (or `cwdMap`) takes effect on the next pull, and unchecking `non-archived` re-imports the full list because the backup still holds every session. Import filtering never deletes an existing local copy (its projection entry is carried forward); it only decides what is written. The archive set is read through the host's open `workspace` storage domain (`ctx.storageDomain.get('workspace').global.get()`) with a `storages/workspace.json` fallback beside the session root; when neither the local registry nor any remote manifest is readable it imports everything, and the pull warns once only when no archive status is available at all. `sync_status` reports `importMode` and `archivedFlagged` and pull reports `archivedSkipped` on the plaintext backend. Scope: the plaintext git backend performs restores, publishes archive status and filters imports; the encrypted backend still only merges the mirror and does neither. Regression tests cover manifest parse/merge/publish/read (including malformed files, tombstones, and tie-breaking), the restore filter for both native and projected layouts (existing copies preserved, unarchive re-imports), and a two-device push/pull roundtrip where the no-new-commits import pass performs the restore.
- **Fork-file retention and an explicit prune (`forkRetentionDays`, `sync_prune`, `/sync prune`).** A conflict keeps both sides and stores the remote side as a `*.remote-fork-<stamp>-<device>` file; nothing deleted those implicitly, so they accumulated at roughly one full session log per conflict. Two additive controls now manage that lifecycle without weakening keep-both: an **opt-in retention window** (`forkRetentionDays`, days, default `0` = off; `30` is the monthly policy) that prunes committed forks older than the window on each push (a pull never sweeps), and an **explicit prune** (`sync_prune` tool, `/sync prune [--older-than <days>] [--apply]`) that runs the same sweep on demand, dry-run by default. Both paths share one planner (`lib/fork-retention.mjs`): only files whose names match `FORK_NAME_RE` under the mirror, **only those already in the git index**, and the age comes from the timestamp in the filename, so no new metadata or index is written. A fork that was never committed — the residue of an interrupted write — is reported and left in place for manual review, and a merge in progress refuses the sweep. Deletion is not loss: the bytes stay in the mirror history, and the result names the recovery commit. `sync_status` now always prints the retention state and the fork count, and push reports `forkPruned`. Scope: in encrypted mode the mirror's `sessions/` tree is gitignored, so a fork there is never committed and the prune can only report it, never delete it; the configured window is forwarded to the degraded plaintext engine, where deletion works as usual. Tests cover filename parsing, collection, the plan's three buckets (candidate, uncommitted, too new), a zero-day "everything committed" window, removal of exactly the planned set, a real-git explicit-prune test (the committed fork goes, the uncommitted one stays, the deletion is committed), and a real-git push-time sweep test (with `forkRetentionDays` set, the old committed fork is pruned and committed on push, the young and uncommitted forks stay, the result reports `forkPruned`, and a pull with the same window never deletes).

### Fixed

- **A projection push can no longer splice two divergent lineages into one log (#38).** `canonicalizeProjectedFile()` rebuilt a pushable session as `mirror header frame + local body` without checking that the local body still descends from the mirror body. Session logs are append-only, so a projected copy is a restore of the mirror body plus local appends — but after one device runs context compaction (`compaction/prune` physically drops leading events and raises the seq base), the mirror body is no longer that restore-time body. The splice then produced a log neither device ever had, with a multi-thousand-row seq hole (6,031 rows in the report) that the loader refuses — and another session came out as a header-less fragment. The projection is now canonicalized only when `mirror.rest` is a byte prefix of `local.rest` (the append-only lineage invariant); otherwise the push leaves the local bytes untouched, counts the file in `cwdProjectionSkipped`, and the push result warns that a pull and inspection are needed. The merge path already keeps both lineages as keep-both + fork files, so no bytes are lost. Regression tests: `test/divergent-lineage.test.mjs`.

- **After a pull, the host's derived caches are topped up so synced sessions no longer stay "untitled / ungrouped".** The mirror carries opaque session bytes only; the title projection (`storages/session_projcache/sessions/*.json`) and the workspace grouping (`storages/workspace.json` → `tables.workspaces[].sessionIds`) live outside the session store and are never synced. Neither is rebuilt when a new session file appears, and `WorkspaceRegistry.bootstrap()` (the only code that derives a workspace from `header.cwd`) runs once behind `if (!this.state.initialized)`, so a pulled session with a previously unseen cwd was permanently ungrouped. With the new `repairAfterPull` option (default `true`), a successful merge now: writes a *predecessor* title-cache record (deliberately without `formatVersion`, so the title is served as a listing hint but can never seed a fold), and calls the host's public `workspaceRegistry.create()` + `workspace.attachSession()` to register the cwd's directory and attach its sessions. The repair is additive only — no existing workspace path, title, or ownership is modified — skips cwd-less legacy sessions, never attaches a session twice, and logs every failure as a warning instead of failing the pull. Disabled with `repairAfterPull: false`.
- **Archive-aware import (`importMode`) — sync up complete, sync down filterable.** Sync up is unchanged and never filtered: every session file, archived or not, is mirrored and pushed, and each device on the plaintext git backend now also publishes its own archive set to `status/<deviceId>.json` (`{entries: {sessionId: {archived, at}}}`, one file per device so the manifests never conflict; unarchiving writes an `archived: false` tombstone). On pull, the merged status (latest `at` per session across devices; a tie keeps the archived side) plus the local workspace archive set feed an `isSessionArchived(id)` predicate: with `importMode: non-archived`, `restoreSessionRoot` skips flagged sessions (`archivedSkipped`) and leaves the mirror untouched; `importMode: all` (default) imports everything as before. The pull's import pass now runs on every pull — after a merge, or with no new remote commits at all — so changing `importMode` (or `cwdMap`) takes effect on the next pull, and unchecking `non-archived` re-imports the full list because the backup still holds every session. Import filtering never deletes an existing local copy (its projection entry is carried forward); it only decides what is written. The archive set is read through the host's open `workspace` storage domain (`ctx.storageDomain.get('workspace').global.get()`) with a `storages/workspace.json` fallback beside the session root; when neither the local registry nor any remote manifest is readable it imports everything, and the pull warns once only when no archive status is available at all. `sync_status` reports `importMode` and `archivedFlagged` and pull reports `archivedSkipped` on the plaintext backend. Scope: the plaintext git backend performs restores, publishes archive status and filters imports; the encrypted backend still only merges the mirror and does neither. Regression tests cover manifest parse/merge/publish/read (including malformed files, tombstones, and tie-breaking), the restore filter for both native and projected layouts (existing copies preserved, unarchive re-imports), and a two-device push/pull roundtrip where the no-new-commits import pass performs the restore.
- **Fork-file retention and an explicit prune (`forkRetentionDays`, `sync_prune`, `/sync prune`).** A conflict keeps both sides and stores the remote side as a `*.remote-fork-<stamp>-<device>` file; nothing deleted those implicitly, so they accumulated at roughly one full session log per conflict. Two additive controls now manage that lifecycle without weakening keep-both: an **opt-in retention window** (`forkRetentionDays`, days, default `0` = off; `30` is the monthly policy) that prunes committed forks older than the window on each push (a pull never sweeps), and an **explicit prune** (`sync_prune` tool, `/sync prune [--older-than <days>] [--apply]`) that runs the same sweep on demand, dry-run by default. Both paths share one planner (`lib/fork-retention.mjs`): only files whose names match `FORK_NAME_RE` under the mirror, **only those already in the git index**, and the age comes from the timestamp in the filename, so no new metadata or index is written. A fork that was never committed — the residue of an interrupted write — is reported and left in place for manual review, and a merge in progress refuses the sweep. Deletion is not loss: the bytes stay in the mirror history, and the result names the recovery commit. `sync_status` now always prints the retention state and the fork count, and push reports `forkPruned`. Scope: in encrypted mode the mirror's `sessions/` tree is gitignored, so a fork there is never committed and the prune can only report it, never delete it; the configured window is forwarded to the degraded plaintext engine, where deletion works as usual. Tests cover filename parsing, collection, the plan's three buckets (candidate, uncommitted, too new), a zero-day "everything committed" window, removal of exactly the planned set, a real-git explicit-prune test (the committed fork goes, the uncommitted one stays, the deletion is committed), and a real-git push-time sweep test (with `forkRetentionDays` set, the old committed fork is pruned and committed on push, the young and uncommitted forks stay, the result reports `forkPruned`, and a pull with the same window never deletes).

## [0.3.14] - 2026-12-13

### Changed

- Image assets are now labelled as **Illustrative mockup** (frames rendered from real command output, not screenshots): README captions/alt text were corrected, and `capture.json`/`screenshots.json` record the illustrative flag. No code/API change.

## [0.3.13] - 2026-12-13

### Changed

- README language filenames switched from `README.<lang>.md` to `README-<lang>.md` so the npm package page selects `README.md` (npm takes the alphabetically last `README*` file). Five-language switch links, `package.json#files`, and packaging checks were updated accordingly. No code/API change.

## [0.3.12] - 2026-12-13

### Fixed

- **An idle pull now restores sessions that exist only in the mirror (#36).** `pull()` ran `pruneRestoredSessions()`/`restoreSessionRoot()` only after a merge, while all five "nothing to merge" early returns in `#pullInternal()` came before them — so a device whose session store was missing files already present in the mirror stayed that way forever (issue #36: six sessions existed only in the mirror, and every periodic pull answered `pulled: false` without adding them to the host list). Restore/prune are now pull's post-step on every return path: they run even when the remote has no new commits, and both branches carry `restored` / `cwdMapped` / `cwdUnmapped` / `liveSkipped` / `keptLive` / `warnings` (`pulled: false` with `restored > 0` when the mirror fills in missing sessions). The step stays idempotent — identical bytes are not rewritten — and keeps the `isSessionLive` guard, so a session held by the host is neither written nor deleted; a deferred prune (a pulled deletion kept because the session was live) is completed by a later idle pull as well. `renderPull()` now reports restores on an otherwise up-to-date pull instead of printing only "already up to date". Regression tests: `test/idle-restore.test.mjs`.

## [0.3.11] - 2026-12-12

- Compatibility: verify against DeepSeek Harness 0.3.0-rc.1 and refresh the five-language README verification stamps; declared ranges are aligned to 0.3.0-rc.1 (engines.dsh/peers only gain >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

## [0.3.10] - 2026-12-12

- Compatibility: verify against DeepSeek Harness 0.3.0-alpha.1 and refresh the five-language README verification stamps; declared ranges are aligned to 0.3.0-alpha.1 (engines.dsh/peers only gain >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

## [0.3.9] - 2026-12-09

### Fixed

- **A push no longer resurrects a session another device deleted (#39).** A remote deletion has no tombstone in the mirror — it only shows up as a missing entry, which is indistinguishable from "the remote never had this path". Push mirrored the local session store unconditionally, so a local copy kept on purpose (a live session whose deletion `pruneRestoredSessions()` deferred, or the owner device's host-created log after a pull applied a deletion made elsewhere) was written back into the mirror and pushed, silently undoing the deletion. Push now asks the mirror's own history (`GitBackend.deletedFromHead()`) whether a local-only path was ever in `HEAD` and has since been deleted; such paths are not re-added — even if the local copy changed after the deletion, since re-adding it would still resurrect the entry — and the result carries `resurrectSkipped` / `resurrectSkippedPaths` plus a warning. Genuinely new local sessions still push normally. When the history cannot be read, every local-only path is treated as a possible resurrection (fail closed): it is reported and not pushed, never guessed. Regression tests: `test/resurrect-guard.test.mjs`.
- **A live session's log is never pruned or rewritten underneath the host (#35, #39).** `pruneRestoredSessions()` deleted a restored local copy whenever the mirror entry disappeared and the bytes still matched the restore-time hash — which is exactly the state of a *live but idle* session. The host kept appending, and because the persistence layer writes the header only once, the result was a header-less fragment starting at the in-memory seq. `restoreSessionRoot()` had the mirror-image bug: writing merged bytes under a live session left the host's in-memory seq cursor stale, so its next append reused seqs already on disk and the log became unloadable. Both paths now take the optional `isSessionLive(sessionId)` probe (wired in `index.mjs` to `ctx.sessions.get(id) !== undefined`), leave a held session's bytes and restore/projection state untouched, and surface `liveSkipped` / `keptLive` in the pull result and warnings. A missing probe keeps the previous behavior; a throwing probe is treated as live (delete/overwrite nothing). Regression tests: `test/live-guard.test.mjs`.

## [0.3.8] - 2026-12-05

- Compatibility: declare DeepSeek Harness 0.2.3-alpha.4 support (>=0.2.3-0 <0.3.0-0 in engines.dsh and every @deepseek-ai/dsh-* peer range) and refresh README verification stamps.

- **Session API migration for DSH 0.2.3.** Load `Session`/`ArraySessionData` from `@deepseek-ai/dsh-session-store` / `@deepseek-ai/dsh-session-data` (the old `@deepseek-ai/dsh-session` default value export is gone), probe the `ignorable` envelope on detached data, and resolve conflict forks through `readonlyView().fork` + `prepare`/`enter`/`announce`. `onForks` is now awaited by both the git and encrypted backends; fork children keep the previous header shape (inherited cwd + `isSeeded`, no `parentSession`).

### Fixed

- **A `repoDir` inside an unrelated outer git worktree no longer hijacks the outer repository.** `isRepo()` used `rev-parse --is-inside-work-tree`, which is true for any subdirectory of any worktree, so `ensureRepo()` skipped initialization and wrote the sync identity, `core.autocrlf`, the `origin` remote, and commits into the outer repository (observed: a workspace repo's origin and identity rewritten, a stray whole-tree commit). `isRepo()` now compares `rev-parse --show-toplevel` against `repoDir` by realpath identity: a `repoDir` that is merely a subdirectory of an outer repo takes the init path and gets its own dedicated repository, leaving the outer repo's config, origin, and history untouched. Correctly-placed repoDirs behave exactly as before. Regression tests cover the outer-worktree bootstrap, the root-only `isRepo` semantics, and idempotency. An outer repository that was already hijacked before this fix is not repaired by it: the change affects only the initialization decision, so an outer repo whose `origin`, commit identity, `core.autocrlf`, or history was already written to still needs that cleanup by hand.

## [0.3.4] - 2026-11-20

### Fixed

- **Encrypted backend failed on every push and pull on DSH >= 0.2.2 because age ran without a `cwd` (#34).** `encryptTree`/`decryptTree` called `ageEncrypt`/`ageDecrypt` without forwarding a `cwd`, and `makeRunAge` forwarded `runOpts.cwd` (undefined) verbatim into `ctx.subprocess.spawn()`. DSH 0.2.2 validates the required `SubprocessSpawnSpec.cwd` unconditionally, so every encrypted push/pull died with `TypeError: Cannot read properties of undefined (reading 'includes')` wrapped as `AGE_FAILED`. The encrypted backend now passes `repoDir` into both tree walkers, `makeRunAge` falls back to `process.cwd()` when a caller omits the cwd, and tests pin both halves (a stubbed runner that requires a cwd for the roundtrip/e2e paths, plus unit coverage for the fallback). The `detectAge` probe already passed `repoDir`, which is why the binary was found and only the encryption step failed.

## [0.3.1] - 2026-11-14

### Fixed

- **An auto push no longer mirrors a `turn/end` the host has not written yet.** The JSONL backend buffers live session events for up to 200 ms (`LIVE_WRITE_BATCH_MAX_DELAY_MS`, `session-persistence-jsonl/src/storage.ts:37`) and only `persistBatch`es on the timer or a `session/flush` (`:275-282`, `:555-562`). The `turn/end` listener used to `push()` immediately, so the mirror could miss the final `turn/end` line — or the whole session file on the first append — and a cross-device restore then saw an unclosed turn. The listener now awaits the host's public durability barrier `ctx.sessions.flush(session)` (`SessionStore.flush` → `session/flush` → backend `drainLive` + `handle.flush`) before mirroring; the wait yields one microtask first so the persistence router has enqueued the very event being handled. It is bounded by the new `durabilityTimeoutMs` (default `2000`, `0` = do not wait): a timeout, a rejecting barrier, or a host without `sessions.flush` (older than 0.2.2) is logged once and the push continues with the current on-disk snapshot, so a stalled backend can never block a turn.

### Changed

- devDependencies move from the `0.2.2-rc.1` wave to `0.2.2-rc.3`, including an explicit `@deepseek-ai/dsh-session-projection` pin so the optional peer no longer keeps a `0.2.2-rc.1` copy (and its zod 4.4.3) in the lockfile. The production `zod` pin moves 4.4.3 → 4.6.6 to match `dsh-storage-domain@0.2.2-rc.3`; peer ranges and `engines.dsh` already cover `>=0.2.2-0 <0.3.0`.

## [0.3.0] - 2026-11-13

### Added

- **`cwdMap`: restore-time cwd projection so cross-OS sessions appear in the host workspace list (#28).** A session synced from another platform carries a `header.cwd` that is not natively absolute on the receiving host, so `@deepseek-ai/dsh-workspace` never indexes it (`realpathNormalize` refuses it) and `session-persistence-jsonl` cannot even parse the header — the bytes arrived but the session stayed invisible. `cwdMap: [{ from, to }]` maps an origin prefix to a local path; the longest matching prefix wins and prefixes end on a path-segment boundary (Windows prefixes compare case-insensitively, so `C:\Users\me2` does not match `C:\Users\me`). Restore rewrites the first frame of the **local copy** only and lands it at `<projectKey(mapped cwd)>/<sessionId>/<file>`, creating the mapped directory; the mirror keeps the origin device's bytes and a push reattaches the original header frame, so the other device still sees byte-identical appends and no meaningless conflicts. Cross-platform cwds with no entry land **read-only** under `<sessionRoot>/--unmapped--` and `sync_status` counts them (`cwdUnmapped`).
- **`followSessionSymlinks` (default `false`) and symlink diagnostics (#30).** Android/proot `link2symlink` reports host-written session files as symbolic links whose bytes are still readable, so the strict "never follow symlinks" mirror silently dropped every native session. `sync_status` now reports `skippedSymlinks` / `skippedSymlinkPaths` / `followedSymlinks` and push results carry the same warning; opting in follows only links whose `realpath` stays inside `sessionRoot` — links that escape are always skipped and counted.
- The auto-push listener logs its registration once at mount (`auto push listener registered …`), so a host that never delivers `session/event` is diagnosable from the outside (#30).

### Changed

- `sync_status` gains `skippedSymlinks`, `skippedSymlinkPaths`, `followedSymlinks`, `cwdMapped`, `cwdUnmapped`, `cwdProjectionSkipped`, `cwdPlaceholder`, and `followSessionSymlinks`; `sync_pull` gains `cwdMapped` / `cwdUnmapped`; `sync_push` gains `skippedSymlinks` / `skippedSymlinkPaths`. All new fields are optional and JSON-safe.
- `@deepseek-ai/dsh-session-persistence-jsonl` joins the devDependencies as a test gate: the projection tests create a session log with a Windows cwd, restore it, and assert the **real host backend** `stat()`/`list()` accepts the projected layout (the host validates `<root>/<projectKey(header.cwd)>/<sessionId>/<file>`, which pins our `projectKey` implementation and directory layout).

## [0.2.33] - 2026-11-13

### Fixed

- **`pull()` no longer dies on `fatal: stash failed`.** A tracked DSH atomic-write staging file (`.l2s.<payload>.<hash>.tmp<seq>.<seq>`) keeps the work tree stat-dirty while its content is unchanged; `git merge` then takes the autostash path, `git stash create` prints nothing, and git aborts. The index is refreshed before every merge, and host staging artifacts are now excluded from the mirror and the delete set at the source. Fixes #29.
- **A merge that never started is no longer reported as "already up to date".** `beginMerge()` treated any non-zero merge exit without `MERGE_HEAD` as a no-op, so `pull()` returned `ok: true`, `lastPullAt` advanced, and the repository stayed divergent forever. It now throws `GIT_FAILED` with the sanitized stderr tail. Fixes #29.
- **`lastError` is cleared by the next successful pull or push**, so a days-old failure no longer frames the current symptom. Fixes #29.
- **`sync_status` returns lossless JSON.** Undefined `lastPullAt` / `lastPushAt` / `lastError` (and `head` / `remoteHead` / `error` from an empty repo) were spread into the tool result, which the host rejects with `value is not lossless JSON`; undefined keys are now omitted. Fixes #29.

## [0.2.32] - 2026-11-05

### Changed

- **Host 0.2.2 line support.** devDependencies move from 0.2.1-rc.2 to 0.2.2-rc.1, cordis to 4.1.0 / include 1.1.0 / loader 1.1.0, and schemastery to ~3.19.0 so a single copy resolves against `@deepseek-ai/dsh-llm` 0.2.2. `engines.dsh` appends `>=0.2.2-0 <0.3.0` (append-only) and `engines.node` becomes `^22.19.0 || >=24.9.0`.

### Fixed

- Add `@deepseek-ai/dsh-package-manifest`: `@deepseek-ai/dsh-llm` 0.2.2's published types import it but its manifest does not declare it.

## [0.2.31] - 2026-10-24

### Fixed

- **Pin `zod` to 4.4.3 and ignore its dependabot bumps until the host packages align.** The npm-minor-patch group pulled `zod@4.6.7` alongside the host's `4.4.3`; the duplicated `ZodType` identity breaks `tsc` and the profile/bare-import gates. The exact pin keeps one zod identity.

## [0.2.30] - 2026-10-19

### Fixed

- Restore the CI type gate: complete the mirror/restore result types (`remotePreserved`, `snapshotUnknown`, `tracked`) and dedupe schemastery 3.18.5 types in the workspace. Runtime behavior is unchanged.

## [0.2.29] - 2026-10-19

### Fixed

- **Mirror writes now reject parent-directory symlink escapes (issue #13).** `writeIfDifferent` resolves the parent chain and refuses any target outside `repoDir` (or `sessionRoot` for restore), in addition to the existing final-component check.
- **`git fetch` no longer force-updates the tracking ref (issue #13).** The refspec dropped its leading `+`; a remote that rewrote history now fails the fetch instead of silently force-updating and merging the rewritten tree.
- The token-as-username redaction half had already landed in 0.2.27.

## [0.2.28] - 2026-10-18

### Fixed

- **Delete/modify conflicts now keep both sides instead of aborting a pull.** When one side deletes and the other modifies, the modified bytes are preserved (remote side as a fork file when present), the deletion intent is honored, and the merge continues; the earlier code called `checkout --ours/--theirs` on a missing stage and aborted the whole pull.
- **Pulled-only sessions are never deleted by the next local sync.** `mirrorSessionRoot` records the source snapshot under `.git/` and only deletes files it previously mirrored from the local `sessionRoot`; a file that arrived via pull is left untouched, and an unknown snapshot deletes nothing.
- **Remote deletions reach the non-owner device without being resurrected.** `restoreSessionRoot` records hashes of copies it created; a later pull prunes a pulled copy only while its bytes still match the recorded hash. A user-edited copy is kept and pushes normally.
- The three-way tree merge also tolerates a missing side instead of putting `undefined` into the merged tree.

Closes the conflict-resolution half of PR #14. The redaction half landed in 0.2.27.

## [0.2.27] - 2026-10-18

### Fixed

- **PAT-as-username is now redacted, not echoed.** `https://<token>@host/…` is the common non-interactive Git credential form, and the previous sanitizer only masked userinfo when a password was present. A password-less token-shaped username is now masked; modern token families (`github_pat_`, `gh[pousr]_`, `glpat-`, `npm_`, JWT, …) are covered, malformed remotes are run through `redactText` instead of echoed, and userinfo + query credentials are redacted in the same pass. This closes the redaction half of issue/PR #14; the delete/modify conflict half is still tracked separately.

## [0.2.26] - 2026-10-18

### Changed

- Add a 1280×720 hero and a 960×540, 4-second terminal GIF rendered from the test run; `screenshots.json` is an object array and `capture.json` records the command.

## [0.2.25] - 2026-10-17

### Fixed

- **Pull now writes merged session files back into the live session store (#15).** Previously `pull` merged only into the git mirror; the next `push` mirrored the live store and unlinked those remote-only files. The merge result is copied back (new/changed files only, no deletions, symlinks/fork/host artifacts skipped) before `pull` returns.
- **Encrypted age probe runs with a real cwd (#12).** `detectAge` no longer passes `cwd: undefined`; a probe failure is reported instead of silently degrading.
- **Sanitizer masks token-in-username remotes and mirror writes refuse target symlinks (#13).**
- Compatibility: add `@deepseek-ai/dsh-working-directory` to devDependencies; the existing 0.2.x engines/peer bands remain.

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.24] - 2026-10-10

### Changed

- The README now carries the terminal demo and an animated version of it: the same
  real run, shown assembling line by line. The static image stays as the primary
  one, because a crawler or an assistant can read a PNG and cannot read a GIF.

  Both frames are that plugin's own output — the card is generated by running its
  code over its own fixture, not drawn by hand.


## [0.2.23] - 2026-10-05

### Changed

- Correct the release date in the previous section, which was stamped with the literal string `undefined` by the release stamper. No content or behaviour change; the version is bumped only because npm will not republish an existing version.


## [0.3.6] - 2026-11-22

### Changed

- Marketplace display metadata: icon, localized title/description, author.

## [0.3.5] - 2026-11-22

- Compatibility: declare DeepSeek Harness 0.2.3-alpha.1 support (>=0.2.3-0 <0.3.0-0 in engines.dsh and every @deepseek-ai/dsh-* peer range) and refresh README verification stamps.

## [0.3.3] - 2026-11-18

## [0.2.22] - 2026-10-04

undefined

## [0.2.21] - 2026-10-04


### Changed

- Host pins move to `0.2.1-alpha.1`; re-verified against that host line. Every `@deepseek-ai/dsh-*` dev/test dependency now pins `0.2.1-alpha.1`, the `dshWorkshop.compatibility.dshVersions` timeline appends `0.2.1-alpha.1`, and the compatibility baseline in every README records the `dsh-v0.2.1-alpha.1` host. The declared host ranges (`engines.dsh` and the `peerDependencies` union) gain the `|| >=0.2.0-0 <0.3.0 || >=0.2.1-0 <0.3.0` clauses: the previous upper bound was `<0.2.0`, which under semver rejects every 0.2.x host, so the probe host itself was not installable. Nothing was narrowed — the `0.1.x` clauses are unchanged, in place and in order.

## [0.2.20] - 2026-09-25

### Changed

- Host pins move to `0.1.7-rc.2`; re-verified against that host line. Every `@deepseek-ai/dsh-*` dev/test dependency now pins `0.1.7-rc.2`, the `dshWorkshop.compatibility.dshVersions` timeline appends `0.1.7-rc.2`, and the compatibility baseline in every README records the `dsh-v0.1.7-rc.2` host. The declared host ranges (`engines.dsh` and the `peerDependencies` union) are deliberately **unchanged** — they already admit `0.1.7-rc.2`, and a range is what the manifest accepts, not what has been tested.

## [0.2.19] - 2026-09-24
### Changed

- Host pins move to `0.1.7-rc.1`; re-verified against that host line. Every `@deepseek-ai/dsh-*` dev/test dependency now pins `0.1.7-rc.1`, the `pnpm-lock.yaml` graph is regenerated, `dshWorkshop.compatibility.dshVersions` appends `0.1.7-rc.1`, the monthly Compat workflow and the CI probe install the `0.1.7-rc.1` host, and the compatibility baseline in every README records `dsh-v0.1.7-rc.1`. The declared host ranges (`engines.dsh` and the `peerDependencies` union) are deliberately **unchanged** — they already admit `0.1.7-rc.1`, and a range is what the manifest accepts, not what has been tested.

## [0.2.18] - 2026-09-23

### Changed

- **Re-verified against the `0.1.7-alpha.2` host; the `@deepseek-ai/dsh-*` host pins move to `0.1.7-alpha.2`.** The `alpha.2` wave removes nothing this plugin consumes: the published type surface of every host package it resolves is either byte-identical to `0.1.7-alpha.1` (`@deepseek-ai/cordis` `4.0.3`≡`4.0.4`, `@deepseek-ai/schemastery` `3.18.3`≡`3.18.4`) or strictly additive (`ToolDefinition.projectContent?`, `ClientModuleLoader.importError()`, six added `dsh-client-locale` keys). The wave's only removals are internals no plugin in this family references — `dsh-subprocess-local` privates and its non-entry `bindManagedProcess`, `dsh-client-web` `assertEntriesActive`, `dsh-app-boot`'s `unhandledRejection` event, `dsh-client-ui-plugin-manager` `apply()`, a refined `dsh-client-ui-primitives` `CodeBlock` signature, and the `diff.files.one`/`diff.files.other` locale key pair. Both rulers therefore stay green on the moved pin: `typecheck` against the checkout, `typecheck:ci` against the published `0.1.7-alpha.2` faces.
- The declared host range is deliberately **unchanged**. It already admits `0.1.7-alpha.2` (`0.1.7-alpha.2` satisfies the `>=0.1.7-0 <0.2.0` clause), and the family convention keeps peer ranges wider than the verified line rather than narrowing them to it; a range is what the manifest accepts, not what has been tested.
- Repo documentation (`AGENTS.md`), the workspace graph pin (`pnpm-workspace.yaml`) and the published-line workflow pins move with the manifest, so no file still claims the previous line.


## [0.2.17] - 2026-09-22

### Fixed

- The conflict fork notice no longer writes the harness-retired `{ kind: 'plugin', plugin: … }` message source. DeepSeek Harness `0.1.7-alpha.1` turned `MessageSourceMap` into a merge-extensible producer-owned union with no shared `plugin` catch-all, and `@deepseek-ai/dsh-session-format-v3-to-v4`'s `assertV4MessageSources` refuses `kind === 'plugin'` when a session is read back, so a notice written by an earlier build left the forked session readable but not continuable. `injectForkNotice` now writes `{ kind: 'dsh-session-sync', form: 'notice', summary: … }` — the plugin's own producer-owned kind, declared by declaration merging in `types.d.ts`. `form` and `summary` are unchanged, so no user-visible behavior changes.

- `scripts/loader-runner.mjs` sweeps `ctx.registry` for `FiberState.FAILED` fibers after `ctx.loader.await()` and rethrows their `_error`. `cordis-plugin-loader` 1.0.4 (the loader the 0.1.7 host vendors) catches an import failure inside `Entry._init`, logs it and returns, and `EntryTree.await` settles its tasks with `Promise.allSettled`, which never rejects — so a failed mount stopped propagating and the invalid-config and default-export regression cases were exiting non-zero for the wrong reason (`the /sync command is missing`). `FiberState` is a `const enum` with no runtime object, so its `FAILED` value (`3`) is mirrored.

### Added

- `test/source-readback.test.mjs`, a real-host read-back gate: it drives the payload captured from `injectForkNotice` through the host's own admission functions (`assertV4RowAdmission`, `releasedV4SessionFormatCodec.encodeEvent`, `restoreReleasedV4Artifact`) and through `Session.fromRestore` + `deriveMessages`. It admits the new kind, admits the V3-migrated legacy `plugin:dsh-session-sync` form, and pins that the retired `{ kind: 'plugin' }` form is refused — a source-kind regression now fails at the read-back boundary instead of only in the type gate.

### Changed

- Pin the `@deepseek-ai/dsh-*` dev/test dependencies to `0.1.7-alpha.1`, `@deepseek-ai/cordis` to `^4.0.3` (4.0.2 does not export `Volatile`, and `@deepseek-ai/dsh-session-format-v3-to-v4` peer-requires `^4.0.3`), `@deepseek-ai/schemastery` to `^3.18.3` and `@deepseek-ai/cosmokit` to `^1.8.4`. `pnpm-workspace.yaml` gains package-name `overrides` for the bare cordis/cosmokit/schemastery peer edges plus a self-referential `dsh-session-sync` entry, so one copy of each resolves and the host type graph cannot fork. `dshWorkshop.compatibility.dshVersions` now records `0.1.7-alpha.1`.

- Widen `engines.dsh` and every `peerDependencies` range with a fourth `|| >=0.1.7-0 <0.2.0` clause, and add `@deepseek-ai/dsh-session-format-v3-to-v4` to devDependencies. The clause is a bug fix rather than a gratuitous widening: under semver's prerelease rule a prerelease version satisfies a range only when some comparator shares its `major.minor.patch` tuple *and* carries a prerelease tag, so the previous three clauses excluded `0.1.7-alpha.1` — the target host itself.

- Declare `@deepseek-ai/dsh-llm` as a peer. `index.mjs` imports `createUserMessage` from it and `types.d.ts` augments its `MessageSourceMap`, so the dependency the plugin actually consumes was previously undeclared.

### Docs

- Refresh the five-language README compatibility baseline to `dsh-v0.1.7-alpha.1` (verified 2026-09-22) and record the producer-owned source kind in the session-log bullet. `AGENTS.md` gains the `MessageSourceMap` merge in the `types.d.ts` layout line, the corrected test-file count, and the accurate split between the two typecheck gates.

## [0.2.16] - 2026-09-19

### Added

- `pnpm run check:lockfile` (`scripts/check-lockfile-drift.mjs`) fails fast when `package.json` and `pnpm-lock.yaml` disagree; the probe is read-only and the documented checks chain runs it alongside the other gates.

### Changed

- The release workflow now publishes through **npm trusted publishing** (OIDC) instead of the long-lived `NPM_TOKEN` secret: `setup-node` no longer sets `registry-url` (its empty `_authToken` line made the registry answer 404 on PUT), npm is upgraded to >= 11.5.1 before publishing, and the "NPM_TOKEN is not set -> skip" guard is gone so a missing publisher cannot turn a release into a silent no-op.
## [0.2.15] - 2026-09-18

### Fixed

- The storage-domain handle no longer leaks across an unmount that lands while `ctx.storageDomain.open` is still in flight. The domain effect is registered synchronously inside the apply frame and owns the handle, so the disposer closes the domain once the open settles instead of throwing `INACTIVE_EFFECT` into a swallowed rejection. The silent `.catch(() => {})` is gone: an open or close failure now warns with its reason, and consumers still await the table promise.

- The `approval` confirmation channel reads the open-turn state from the host `turnBoundary` session projection (`openTurnStartSeq`) instead of the removed `Session.events` property. On hosts of the 0.1.6 line the previous read was always `undefined`, so `/sync pull|push` under `confirmVia: approval` failed even inside an open turn; it now proceeds there, and fails closed with an actionable reason when the projection is not composed (`@deepseek-ai/dsh-session-projection` missing) or no turn is open. The conflict path's session-level fork uses the same projection read and skips the fork when the turn state is unavailable (fork files are still preserved).

### Changed

- Host-private session artifacts are never mirrored or deleted. `session.lock` (the harness session lease) and `session.migration.*.tmp` staging files are per-host runtime state; copying them into the worktree leaked one device's transient state into shared history, and deleting them from the worktree churned commits (a previously committed lock could also be removed by a device that simply had no open session). Both mirror loops now protect them; session logs (`session.jsonl`, `session.v[1-9]*.jsonl[.zstd]`) remain the mirrored payload, and a regression test pins that they still sync. A source-side or target-side `session.lock` no longer changes the mirrored file count.

- Fork-path mapping is anchored on the fork file name itself (`forkFileName`'s pattern) instead of a fixed path depth: the session id is the fork file's parent segment, which resolves the host `<projectKey>/<sessionId>/` layout and the legacy flat layout identically and stays correct at any nesting depth.

### Added

- `dsh.manifestVersion: 1`, the canonical three-clause `engines.dsh` range, and an optional peer on `@deepseek-ai/dsh-session-projection` (the open-turn read falls back to a fail-closed reason when it is absent).

## [0.2.14] - 2026-09-12

### Changed

- Rename the four translated READMEs to `README-<lang>.md`. npm selects the package-page readme as the first markdown file matching its `{README,README.*}` glob (`@npmcli/package-json`, publish path), and that glob order puts `README.<lang>.md` ahead of `README.md` — so npm was serving the Simplified-Chinese file for this package too (measured on 15/15 sampled packages of the family). The new names sit outside the glob, so the English source is served again. No content changed apart from the language-switcher link each translation holds to its siblings, and the repo readme gate still passes. Takes effect with the next release; an already-published version cannot gain a corrected readme retroactively.
- Pin the `@deepseek-ai/dsh-*` dev/test dependencies to the published `0.1.5-rc.2` line and record `0.1.5-rc.2` in `dshWorkshop.compatibility.dshVersions`; the monthly Compat workflow now runs against `0.1.5-rc.2`. The peer range `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` is unchanged, so no supported host line is dropped.

## [0.2.13] - 2026-09-10

### Changed

- Pin the `@deepseek-ai/dsh-*` dev/test dependencies to the published `0.1.5-rc.1` line and record `0.1.5-rc.1` in `dshWorkshop.compatibility.dshVersions`; the monthly Compat workflow now runs against `0.1.5-rc.1`. The peer range `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` is unchanged, so no supported host line is dropped.

### Docs

- Refresh the five-language README compatibility baseline to `dsh-v0.1.5-rc.1` (verified 2026-09-10).

## [0.2.12] - 2026-09-09

### Fixed

- Generate the git-backend fork timestamp as strictly 14 digits: `lib/engine.mjs` stripped only `-` and `:` from `toISOString()` before slicing 14 characters, so the ISO `T` survived (`20260909T13523`), `forkFileName`'s `/^\d{14}$/` check failed, and every git-backend conflict fork silently fell back to the epoch stamp `19700101000000`. The stamp now removes `-`, `:` and `T` exactly like `lib/encrypted.mjs`, yielding a real `yyyyMMddHHmmss` UTC stamp; the encrypted backend was already correct and no other behavior changes. Regression tests assert a 14-digit non-epoch stamp on a real fork path plus the acceptance/fallback contract in `test/paths.test.mjs`.

## [0.2.11] - 2026-09-09

### Fixed

- Map fork files to sessions with the host's real session-store layout `$DSH_HOME/sessions/<projectKey>/<sessionId>/<file>`: the session-level fork lookup treated the project key as a session id, so on harness `dsh-v0.1.5-alpha.1` (session format V3, zstd by default) every session-level fork and its `sync/conflict` event was silently skipped while the fork files were still kept. `lib/paths.mjs` now exposes `sessionIdOfForkPath` and `decodeSegment` (the inverse of the host's `~XXXX` segment escaping), `handleForks` uses them and warns instead of staying silent when a fork path cannot be mapped, and the legacy flat `<mirrorDir>/<sessionId>/<file>` layout still maps when the last segment looks like a file. The byte-level mirror, merge, and encryption path is unchanged; no new dependencies.

## [0.2.10] - 2026-09-09

### Fixed

- Restore a green `pnpm install --frozen-lockfile` on pnpm 11: pnpm 11 enables `minimumReleaseAge` by default (1440 minutes) and its frozen-install lockfile supply-chain verification pass ignores `minimumReleaseAgeExclude` — both the exact `@deepseek-ai/dsh-*@0.1.5-alpha.1` entries and an `@deepseek-ai/*` pattern — so the freshly published `0.1.5-alpha.1` dev/test pins failed with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` (17 lockfile entries, reproduced locally against a clean store). `pnpm-workspace.yaml` now sets `minimumReleaseAge: 0`, matching the sibling PerryLink plugins, and keeps the exclusion list as the documented intent. The `v0.2.9` tag already carried that list and still failed at the Install step in both Release and CI, which is why `0.2.9` never reached npm; no runtime behavior changes.

## [0.2.9] - 2026-09-09

### Changed

- Align the `@deepseek-ai/dsh-*` peer ranges to `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` and pin the dev/test dependencies to the published `0.1.5-alpha.1` line: adaptation to DeepSeek Harness `dsh-v0.1.5-alpha.1` (session format V3, `ctx.agent` removal, `Inbox` type-only interface); runtime behavior is unchanged for every supported host line.
- Record `0.1.5-alpha.1` in `dshWorkshop.compatibility.dshVersions`.

### Docs

- Refresh the five-language README compatibility baseline to `dsh-v0.1.5-alpha.1` (verified 2026-09-09).

## [0.2.8] - 2026-09-07

### Docs

- Fix the DSH plugin badge URL: shields.io rejects the four-segment static badge form with "404 badge not found"; the label now uses the documented double-dash form (`dsh--plugin`), rendering identically; no behavior change.


## [0.2.7] - 2026-09-07

### Fixed

- Align the `@deepseek-ai/dsh-*` peer ranges to `>=0.1.2-rc.1 <0.2.0`: the older `>=0.1.0-rc.8 <0.2.0` band resolved to only the `0.1.0-rc.8` prerelease under registry-driven resolution and broke fresh tarball installs; no behavior change.

### Docs

- Refresh the five-language README support-version wording: the verified GitHub tag `dsh-v0.1.3-alpha.1` now leads the compatibility claim, while npm `0.1.2-rc.1` stays the published dependency-pin line (peers `>=0.1.2-rc.1 <0.2.0`); no behavior change.


## [0.2.6] - 2026-09-04

### Fixed

- Remove the `storage` / `storage-json` / `storage-domain` rows from the bundle patch: the shipped profiles compose that stack through `dsh-base`, so the inserted rows collided with the same ids and made the profile refuse to boot (`duplicate loader entry id: storage`). The patch now mounts only the `session-sync` row; bare profiles compose the storage stack themselves. The manifest test asserts the new patch contract (plugin row only).

## [0.2.4] - 2026-09-04

### Changed

- Align the devDependency pins to the published dsh `0.1.2-rc.1` line (12 `@deepseek-ai/dsh-*` packages), the `dshWorkshop` compatibility list, and the compat workflow's CLI/base/headless installs; the five-language READMEs record the rc.1 facts. No behavior change: the adaptive `sync/*` event gate stays closed on `0.1.2-rc.1` (`Session.append` still cannot stamp the `ignorable` marker).

## [0.2.3] - 2026-09-02

### Docs

- Sync the five-language READMEs to the 0.1.2-alpha.5 facts; no behavior change.

## [0.2.2] - 2026-09-02

### Changed

- Aligned the devDependency pins to the published dsh `0.1.2-alpha.5` line (12 `@deepseek-ai/dsh-*` packages) and raised the compat probe pins to `0.1.2-alpha.5`. The session-event adaptive gate stays closed on `0.1.2-alpha.5` (`Session.append` still cannot stamp the `ignorable` envelope), so behavior is unchanged.

## [0.2.1] - 2026-09-01

### Changed

- Aligned the devDependency pins to the published dsh `0.1.2-alpha.3` line (11 `@deepseek-ai/dsh-*` packages), aligned `cordis`/`schemastery` to `^4.0.2`/`^3.18.2`, and widened the `dsh-commands`/`dsh-subprocess` peers to the standard `>=0.1.0-rc.8 <0.2.0` range. The session-event adaptive gate stays closed on `0.1.2-alpha.3` (`Session.append` still cannot stamp the `ignorable` envelope), so behavior is unchanged.
- The CI compat probe now verifies against the dsh CLI and `dsh-base`/`dsh-headless` at `0.1.2-alpha.3`; the five-language READMEs and `AGENTS.md` document the alpha.3 target.

## [0.2.0] - 2026-08-26

### Added

- `backend: encrypted` — an age-encrypted git transport that encrypts mirror content before push and decrypts it before merging, with graceful fallback to plaintext git (plus an explicit warning) when `age`/`ageRecipient`/`ageIdentity` is unavailable. `object-storage` remains a reserved placeholder that fails loud at load.
- Transport backend seam (`lib/backend.mjs`: a documented `status`/`push`/`pull` contract and a pure `selectEncryptionMode`), `lib/age.mjs` (`detectAge` + file-based `ageEncrypt`/`ageDecrypt`), and `lib/encrypted.mjs` (`EncryptedBackend`). The plaintext `git` backend and its zero-dependency default path are unchanged.

### Docs

- README threat model describing the encryption boundary: age protects the mirror content, while keys/age identities stay user-managed and the remote remains a private repository in practice.

## [0.1.4] - 2026-08-23

### Fixed

- Corrected the stale test count in the Development sections (the repo runs 10 `node --test` files, not 6 suites) across the five-language READMEs and `AGENTS.md`, and fixed `ARCHITECTURE.md`'s periodic-pull description to match the code (`ctx.effect` wrapping `setInterval`, not `ctx.setInterval`). Documentation only — no behavior change.

## [0.1.3] - 2026-08-22

### Changed

- Upgraded every `@deepseek-ai/dsh-*` devDependency to `0.1.1-rc.2`: devDependencies pin exact `0.1.1-rc.2`, peerDependencies keep their `>=0.1.0-rc.8 <0.2.0` range (the plugin uses no rc.2-only API), and `dshWorkshop.compatibility.dshVersions` now lists `0.1.1-rc.2`. The session-event adaptive gate stays closed on `0.1.1-rc.2` (the harness still does not record `sync/*` types, and rc.2 `Session.append` takes no `ignorable` envelope for non-surface types), so sessions keep loading unchanged.
- CI compat probe now verifies the plugin against `@deepseek-ai/dsh-base`/`dsh-headless` at `0.1.1-rc.2`; the five-language READMEs, `AGENTS.md`, `ARCHITECTURE.md`, and `THIRD_PARTY_NOTICES.md` document the `0.1.1-rc.2` target.

## [0.1.2] - 2026-08-21

### Changed

- Upgraded every `@deepseek-ai/dsh-*` dependency to `0.1.0-rc.8`: devDependencies pin exact `0.1.0-rc.8`, peerDependencies widen to `>=0.1.0-rc.8 <0.2.0`, and `dshWorkshop.compatibility.dshVersions` now lists `0.1.0-rc.8`. The session-event adaptive gate stays closed on rc.8 (the harness still does not record `sync/*` types, and rc.8 `Session.append` takes no `ignorable` envelope for non-surface types), so sessions keep loading unchanged.
- CI compat probe now verifies the plugin against `@deepseek-ai/dsh-base`/`dsh-headless` at `0.1.0-rc.8`; the five-language READMEs, `AGENTS.md`, `ARCHITECTURE.md`, and `THIRD_PARTY_NOTICES.md` document the rc.8 target.

### Fixed

- `scripts/loader-runner.mjs` calls the rc.8 `commands.execute(agent, line, images, signal)` signature (empty image batch), so the real-Loader composition tests run against the rc.8 commands registry.

## [0.1.1] - 2026-08-17

### Fixed

- The bundle patch now composes the storage stack (`@deepseek-ai/dsh-storage` + `dsh-storage-json` + `dsh-storage-domain`) and declares all three packages, so a bare profile gets the `storageDomain` service the plugin injects instead of hanging with `pending (waiting for service: storageDomain)`.

## [0.1.0] - 2026-08-16

### Added

- Cross-device session sync for DeepSeek Harness: a dedicated git mirror of the session store, `push`/`pull`/`status` with append-only keep-both + fork conflict resolution (never silently overwrites), the `/sync` command (`status`/`pull`/`push`/`diff`/`log`/`help`), and the `sync_pull`/`sync_push`/`sync_status` model tools.
- Configurable auto modes: pull on mount (`autoPullOnStart`), push after each closed turn (`autoPushOnTurnEnd`), and periodic pull (`pullIntervalMinutes`), all reversible Cordis effects.
- Confirmation gate for mutating operations (`confirmVia: auto`/`userQuestions`/`approval`, fail closed when no answerer); read-only surfaces never ask.
- `sync/push`, `sync/pull`, and `sync/conflict` session events behind an adaptive gate (append only when the host records the types or supports the `ignorable` envelope).
- Session-level conflict fork with a persistent `user/message` notice when a diverged session is live and has no open turn.
- `session-sync` storage-domain metadata (device id, last pull/push, last push head, last error).
- Schemastery configuration with fail-loud bounds; every tunable documented in `cordis.patch.yml` and the five-language READMEs.
