# Upstream Sync Analysis

- **Date:** 2026-05-24
- **Upstream Repository:** https://github.com/Yooooomi/your_spotify
- **Fork Repository:** https://github.com/dgherman/your_spotify
- **Previous sync:** `09c07fb` (2026-05-18) — see `docs/upstream-sync-2026-05-18.md`

## Current State

| Branch | Latest Commit | Date |
|--------|---------------|------|
| Fork (origin/master) | `b766f3b` ci: bump actions to Node24-based versions | 2026-05 |
| Upstream (upstream/master) | `4a48e06` fixed missing artist checker, using retry-after header for spotify api | 2026-05-24 |

**New upstream commits since last sync:** 1 commit (`4a48e06`, 2026-05-24).

---

## Changes Implemented

The single upstream commit `4a48e06` bundles two unrelated changes. We split it and adapted the rate-limit half into a hybrid.

### 1. Missing-artist checker fix (from upstream `4a48e06`)

| Fork Commit | Description |
|-------------|-------------|
| `6068279` | `getAlbumsWithoutArtist` emits the unwound array index (`includeArrayIndex: "index"`); `fixMissingTrackData` fetches only the missing artist (`artists[index]`) instead of refetching every artist on the album; `uniq` dedup on track/album/artist ids; total-entries-fixed log |

- Adopted directly. Fork already had `uniq` (`tools/misc.ts`) and `compact` (`tools/utils.ts`), so the upstream `database.ts` changes applied cleanly.
- Real correctness fix: previously flattened **all** artists of every album-missing-artist; now targets the specific missing index.

### 2. Rate limiting: upstream interceptor adopted as a layer, NOT a replacement (from upstream `4a48e06`, adapted)

| Fork Commit | Description |
|-------------|-------------|
| `f5d478e` | New `tools/apis/spotifyApiClient.ts` (`RetryAfterAwareAxiosClient`); `Provider.getHttpClient` + `spotifyApi.ts` + `routes/oauth.ts` switched to `.instance`; removed `PromiseQueue` (`queue.ts` deleted) + `SPOTIFY_API_DELAY_MS` env var |

**Decision:** upstream's mechanism is technically better than the fork's old `PromiseQueue` throttle — it paces off Spotify's *actual* `Retry-After` header (shared static across instances), auto-retries a 429 once in-band, parses both numeric and HTTP-date headers, and drops the blanket 2s-per-request tax. So we adopted it.

**But it was layered UNDER the fork's existing resilience, not swapped in for it.** Deeper analysis showed `SpotifyRateLimitError` is load-bearing in **both importers** (`importers/privacy.ts`, `importers/full_privacy.ts`), where each catches it, waits the full retry-after, and retries the item (`i -= 1; continue`) — an effectively unbounded per-item retry loop that survives multi-hour rate-limited imports. Upstream's interceptor only retries **once**, then throws; relying on it alone would abort long imports on sustained limiting.

The two layers compose because the interceptor re-throws the original 429 with headers intact:

```
Layer 1 (NEW, interceptor): proactive global pace + one fast in-band 429 retry
Layer 2 (KEPT, fork):       retryPromise 429 -> SpotifyRateLimitError -> importer/looper
                            catch -> wait full retry-after -> retry item  (safety net)
```

**Kept (fork-specific, unchanged):**
- `SpotifyRateLimitError` + `retryPromise` 429 conversion (`tools/misc.ts`)
- importer per-item retry loops (`privacy.ts`, `full_privacy.ts`) + looper cycle-pause (`spotify/looper.ts`)
- 403/404/429 getter tolerance in `spotifyApi.ts` (orthogonal: genuinely missing / region-locked data)
- `LOOP_INTERVAL_MS` polling cadence (orthogonal)

**Removed (redundant once interceptor lands):**
- `tools/queue.ts` (`PromiseQueue`)
- `SPOTIFY_API_DELAY_MS` env var (`tools/env.ts`) — the proactive throttle is now reactive via the interceptor

Verified: `pnpm typecheck` clean; `pnpm lint` introduces no new errors (one pre-existing `no-useless-assignment` in `privacy.ts:256` exists on `origin/master`, left untouched).

### 3. Post-deploy hardening of the interceptor (fork-only)

**Found on first deploy:** the as-adopted interceptor froze the server. `fixMissingTrackData` runs as a startup migration inside `connect()` (before `server.listen`), firing ~600 enrichment requests at full speed (the proactive throttle had been removed). Spotify responded with a hard ban — `Retry-After: 70918` (~19.7h). The interceptor's unbounded `waitForSharedRetryAfter()` then `await wait`-ed 19.7h on every request, so the migration never finished and the server never listened — web UI down, re-freezing on every restart until the ban expired.

```
[info]  Checking database for missing track data...
[info]  Fixing missing tracks (1HDaEN...,<~600 ids>)
[debug] Delaying request for 70918000ms due to Retry-After   <- ~19.7h freeze
```

Two root causes, both from the initial adoption: (a) removing the proactive throttle let bulk work trigger the ban; (b) the interceptor wait was unbounded.

| Fork Commit | Description |
|-------------|-------------|
| `68f586b` | Re-add proactive `SPOTIFY_API_DELAY_MS` spacing **inside** the interceptor (replaces `PromiseQueue`); cap any single interceptor wait at `MAX_RETRY_AFTER_WAIT_MS` (60s); only store short Retry-Afters in the shared gate; re-throw long bans so getters swallow, looper cycle-pauses, importers wait the real window |

- `SPOTIFY_API_DELAY_MS` env var **re-instated** (`tools/env.ts`, default 2000ms) — now the proactive spacing knob, enforced in `RetryAfterAwareAxiosClient` rather than the deleted `PromiseQueue`.
- Verified via numeric simulation of the static decision math: `Retry-After: 70918` → not stored, no in-band retry, next-request block 0ms (spacing only); `Retry-After: 5` → in-band retry, ~6s bounded; back-to-back fresh requests spaced 2s. Max single-request block = spacing + 60s, never hours.

### 4. Move heavy DB maintenance out of the blocking migrate phase (fork-only)

Follow-up to the freeze: the root *amplifier* was that `Database.startup()` ran inside the `--migrate` process (`run.sh` runs `node index.js --migrate` then the server, with `set -e`) and bundled two heavy, non-schema jobs alongside the schema check — `fixMissingTrackData` (hundreds of Spotify calls) and `deletePossibleDuplicates` (full per-user scan). A slow backfill or a ban there blocks the server from ever starting, and `startup()` re-ran the backfill on **every boot** (it is not migration-tracked).

| Fork Commit | Description |
|-------------|-------------|
| `37c63f1` | `startup()` now runs only `detectUpgrade()` (fast schema check, still gates migrations); new `backgroundMaintenance()` (`fixMissingTrackData` + `deletePossibleDuplicates`) fired after `server.listen` in `www.ts`, non-blocking; `deletePossibleDuplicates` locks `longWriteDbLock` around its delete (now concurrent with the polling loop; read-only scan left lock-free) |

- Migrate-before-serve order kept (schema must match before serving). Only the heavy data jobs moved off the startup gate.
- Result: UI comes up immediately; backfill/dedup run async; a Spotify ban can no longer block startup.

---

## Deliberately Skipped

| Feature | Upstream portion of `4a48e06` | Reason |
|---------|-------------------------------|--------|
| Drop `SpotifyRateLimitError` / `retryPromise` 429 branch | spotifyApi.ts + misc.ts rewrite | Load-bearing in both importers; removing regresses long-import durability. Kept as Layer 2 safety net under the interceptor. |
| Remove 403/404/429 getter tolerance | spotifyApi.ts getters | Orthogonal to rate limiting; handles genuinely missing / region-locked data. |
| README removal of `SPOTIFY_API_DELAY_MS` doc row | README.md | Already removed here as part of dropping the env var (aligned, not skipped). |
| `monorepo.code-workspace` formatter swap (`dbaeumer.vscode-eslint` -> `vscode.typescript-language-features`) | monorepo.code-workspace | Non-functional editor config. |
| `oauth.ts` whitespace / comment reorder in `checkToken` | spotifyApi.ts | Cosmetic; fork keeps its own formatting. |

---

## Pickup Point

Next sync starts from upstream commit `4a48e06` (2026-05-24).
