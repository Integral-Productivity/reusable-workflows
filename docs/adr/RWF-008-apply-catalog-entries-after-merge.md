# RWF-008: Apply catalog entries after merge, not in each publish pull request

## Status

Accepted — 2026-12-03. Amends RWF-007 decisions 2 and 5. The owner chose
option A below on 2026-12-03.

Provenance: Integral-Productivity/reusable-workflows#82 (owner decision
2026-12-03: build all three layers), #85.

## Context

`marketplace.json` is derived entirely from `plugins/` by `catalog.mjs`, sorted
by name. Every publish pull request committed a full rebuild of it. Two publish
pull requests open at the same time therefore edited neighbouring lines and
conflicted once one merged (#82: marketplace-internal #125 to #128 on
2026-12-03).

Two layers reduce the pain without changing what a pull request holds:

- Belt (#83): a job rebuilds `marketplace.json` on open `publish/*` branches
  when main changes.
- Suspenders (#84): `merge-driver.mjs` merges the file as data.

Both still commit the derived file in every pull request. The root cause is a
generated file committed on the branch instead of after the merge.

Two gates read the file:

- `catalog-integrity` (`integrity.mjs`, rule `catalog-stale`) fails when
  `marketplace.json` differs from what `plugins/` produces.
- marketplace-internal `catalog-check` reads the committed file against
  `deployment/expected.json`.

## Options

- **A. Post-merge commit to main by the App.** Publish pull requests add only
  `plugins/<name>/` (and the `expected.json` row). A workflow on `push` to main
  rebuilds the file and commits it straight to main with the ip-releaser App
  token. Needs the App on the bypass list of main's ruleset. The file lags
  `plugins/` for seconds after each merge.
- **B. Post-merge sync pull request.** Same as A, but the workflow opens a pull
  request that auto-merges. No bypass, but the lag grows to one CI cycle, and
  `catalog-stale` fails on main for that window.
- **C. Keep committing the file**, and rely on the belt and suspenders.

## Decision

Option A.

1. A catalog opts in by adding the caller `.github/workflows/catalog-sync.yml`
   for `reusable-catalog-sync.yml`. The publish job checks for that exact file
   and then runs `publish.mjs apply --catalog-file skip`: the pull request holds
   the folder and receipt only. Without the caller, publish writes the file as
   before, so a release of this repo changes nothing in a catalog until it opts
   in.
2. `reusable-catalog-sync.yml` runs `sync.mjs` on each push to main that
   touches `plugins/**`. Each attempt fetches main, rebuilds the file and, when
   it changed, pushes one commit with the ip-releaser App token, scoped to that
   catalog with contents write. A push that loses a race starts again from the
   new tip. A folder that fails `generate()` pushes nothing and fails the run.
3. RWF-007 decision 5 (a folder copy replaces the cross-repo entry of the same
   name from the same source repo) moves into `catalog.mjs`. The generator
   drops such an entry when the folder's receipt names the same repo, so the
   post-merge rebuild applies it. `publish.mjs` still removes the entry itself
   when it writes the file.
4. `reusable-catalog-integrity.yml` takes `catalog-sync: true`. On pull request
   and push runs, `catalog-stale` is then a warning; `catalog-invalid` and the
   receipt rules stay errors. Scheduled and manual runs keep `catalog-stale` an
   error, so a sync that never ran is still caught.

## Consequences

- A publish pull request no longer carries a diff in `marketplace.json`, so
  parallel publish pull requests do not conflict on it.
- The owner adds the ip-releaser App to the bypass list of main's ruleset in
  each catalog that opts in. Without it the sync push fails with a message that
  names this step.
- For seconds after a merge, main's `marketplace.json` lags `plugins/`. A new
  plugin is installable once the sync commit lands.
- A catalog's own checks that read the committed file (marketplace-internal
  `catalog-check`) rebuild it in the job before reading it.
- The belt (#83) and suspenders (#84) stay as fallbacks for hand-made branches.
  Once A runs in a catalog, the belt job must not add `marketplace.json` back
  to publish branches there; it can be retired after a month with no run that
  changes anything.
- Fitness function: `publish.test.mjs` proves that `--catalog-file skip` leaves
  `marketplace.json` untouched; `sync.test.mjs` proves the sync pushes one
  commit, does nothing when in sync, retries a lost race, and pushes nothing for
  an invalid folder.

## Rejected

- **A merge queue that rebuilds the file**: a merge-queue check can verify a
  commit but cannot add one.
- **Generate at install time**: Claude Code reads `marketplace.json` from the
  repo as committed; there is no install-time hook.
- **Option B**: chosen against because of the longer stale window and the
  failing main check; it stays the fallback if a bypass is ever refused.
