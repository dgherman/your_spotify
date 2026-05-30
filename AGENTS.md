# AGENTS.md

Maintenance rules for `dgherman/your_spotify`, a fork of [`Yooooomi/your_spotify`](https://github.com/Yooooomi/your_spotify).

## Fork vs Upstream — keep it current

`README.md` has a **"Fork vs Upstream"** section with three tables: "Fork has (upstream does not)", "Upstream has (fork deliberately skips)", and "Both have but differently".

**Any change that introduces, modifies, or removes a divergence from upstream MUST update these tables in the same PR.** This is not limited to upstream syncs — it includes:

- fork-only bug fixes (code upstream still has unfixed),
- CI / GitHub Actions / workflow changes,
- Dockerfile and build-tooling tweaks,
- env vars, behavior, or dependency pins that differ from upstream.

Skip only on doc-only changes or commits that merely re-align the fork with upstream.

If unsure whether a change is a divergence: if a future upstream sync would have to reconcile it, it's a divergence — document it.

## Upstream syncs

Use the `upstream-sync` skill. It writes sync logs to `docs/upstream-sync-*.md` and maintains the same README tables. The skill covers fetching, cherry-picking, sync-log format, and pickup points.

## Builds

Images build in GitHub Actions (`.github/workflows/build.yml`) and publish to GHCR. Deploy target is **amd64 only** — do not re-add `linux/arm64` (it forces slow QEMU emulation on the amd64 runner). There is no Docker Hub release flow in the fork.
