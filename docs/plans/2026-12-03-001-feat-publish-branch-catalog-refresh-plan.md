---
title: Refresh open publish branches when a catalog's main moves - Plan
type: feat
date: 2026-12-03
origin: Integral-Productivity/reusable-workflows#83 (belt layer of #82)
product_contract_source: ce-plan-bootstrap
artifact_contract: ce-unified-plan/v1
execution: code
---

# Refresh open publish branches when a catalog's main moves - Plan

## Goal Capsule

- **Objective:** When one first-publish pull request merges into a catalog, the other open first-publish pull requests stay mergeable, and nobody has to edit `.claude-plugin/marketplace.json` by hand.
- **Means:** A reusable workflow that a catalog calls on every push to main. For each open `publish/*` pull request it merges main into the branch, rebuilds `marketplace.json` with `catalog.mjs` when that file is the only conflict, and pushes as ip-releaser. On any other conflict it comments on the pull request and leaves the branch alone.
- **Authority:** #83 acceptance criteria, then this plan, then RWF-007 and the existing public-bundle conventions.
- **Stop conditions:** Stop and report if the merge needs to run code from the branch, or if the ip-releaser token cannot be scoped to contents and pull-request write on the one catalog repo.
- **Remaining work owner:** Adding the caller to marketplace-internal is a separate pull request in that repo (see Scope Boundaries).

---

## Product Contract

### Summary

Publish pull requests are opened by `reusable-public-bundle.yml`. A plugin's first publish uses a `publish/<name>-v<version>` branch, which the job opens and then leaves for the owner to review (it exits right after opening the pull request). Later versions use `claude/publish-*` branches, and the job already rebuilds those on a conflict, at most twice in 30 minutes. First publishes have no such loop. Every publish pull request rewrites `marketplace.json`, and `catalog.mjs` regenerates that file from the `plugins/` folders sorted by name. So two first publishes whose plugins sort next to each other conflict as soon as one merges. On 2026-12-03 that happened to marketplace-internal #126, #127, #128 and #130.

### Problem Frame

The conflicted file is derived data. Its correct content after a merge is always `catalog.mjs` run on the merged tree. A human resolving it by hand adds nothing but delay and a chance of error, and the owner has to notice the conflict first.

### Requirements

**Refresh**
- R1. On every push to the catalog's default branch, each open pull request whose head branch starts with `publish/` and lives in the catalog repo is brought up to date with main.
- R2. When the merge has no conflicts, the merge commit is pushed. When the only conflicted path is `.claude-plugin/marketplace.json`, it is rebuilt with `catalog.mjs` on the merged tree, and the merge is committed and pushed.
- R3. A branch already containing main is left alone (no empty push).

**Safety**
- R4. When any other path conflicts, the branch is not pushed. The job comments on that pull request once per main commit, naming the conflicted paths, and goes on to the next branch.
- R5. Nothing from the branch or the catalog is executed. The scripts come from this repo's `v1` tag, as the other reusable catalog workflows do.
- R6. The token is ip-releaser scoped to the one catalog repo with contents and pull-request write only. Pushes are plain fast-forward pushes, never force.
- R7. Runs for the same catalog do not overlap.

**Proof**
- R8. Tests cover two branches whose new entries sort next to each other, a clean merge, an up-to-date branch, and a conflict in another file.

### Scope Boundaries

- `claude/publish-*` branches are out of scope: the publish job owns them and already rebuilds on conflict. Touching them here would race that loop.
- Adding the caller workflow to marketplace-internal (and later the public catalogs) is a separate pull request in each catalog repo. This plan ships the reusable workflow, the script, its tests and a documented caller snippet.
- The suspenders layer (merge driver, #84) and the root-cause layer (stop committing the derived file, #85) are separate issues.
- `deployment/expected.json` conflicts are not auto-resolved. They are reported like any other conflict, because their correct content needs judgment (marketplace-internal #129 kept a labs row by hand).

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Ship only the belt layer here.** (session-settled: user-directed — chosen over choosing one layer: the owner prefers layered belt + suspenders + root-cause fixes, each as its own issue.) This plan is #83; #84 and #85 are separate.
- KTD2. **A reusable workflow plus a testable script**, not inline shell only. The git logic lives in `scripts/public-bundle/refresh.mjs` so `node:test` can drive it against real temporary git repos, as `classification.test.mjs` already does. The workflow only mints the token, checks out the catalog, runs the script per branch and posts comments.
- KTD3. **Merge, not rebase or rebuild-from-copy.** The publish job rebuilds from the bundle artifact, which this job does not have. A merge keeps the reviewed plugin files byte-identical (the receipts stay valid) and needs no force push.
- KTD4. **Reuse the publish job's credential pattern**: `read-pem-from-1p` with `OP_RELEASER_PUBLIC_TOKEN`, then `create-github-app-token` with `repositories: <catalog>`, `permission-contents: write`, `permission-pull-requests: write`. Pushes by the App trigger the catalog's checks, which a `GITHUB_TOKEN` push would not.
- KTD5. **Only `marketplace.json` is auto-resolved.** It is fully derived from `plugins/` (`catalog.mjs` header). `expected.json` is reported instead (see Scope Boundaries).

### Assumptions

- Pipeline run with no one present to confirm scope: the call-outs above (workflow + script shape, `publish/*` only, `expected.json` reported not resolved) are recorded as assumptions rather than confirmed.
- A bot push to a `publish/*` branch does not reset an auto-merge the owner armed. GitHub keeps auto-merge armed across pushes by a user with write access, and the 2026-12-03 run of #126 (merged two seconds after another session's merge-from-main push) supports this.
- Research was gathered inline from the repository; no research subagents were dispatched.

### Sequencing

U1 (script + tests) before U2 (workflow, which calls the script). U3 (docs) last.

---

## Implementation Units

### U1. refresh.mjs: merge main into one branch and resolve the catalog

- **Goal:** Given a catalog checkout, a branch name and the default branch, return one of `up-to-date`, `merged`, `rebuilt` (the catalog was rebuilt), or `conflict` with the conflicted paths. Leave the working tree clean and the branch committed (or untouched on `conflict` / `up-to-date`).
- **Files:** `scripts/public-bundle/refresh.mjs`, `scripts/public-bundle/refresh.test.mjs`.
- **Patterns:** `catalog.mjs` exports `write(dir)` and `CATALOG_PATH`. CLI shape follows `catalog.mjs` and `publish.mjs` (prints one JSON object, exit code 0/1). Git calls via `spawnSync('git', …)` like `classification.test.mjs`.
- **Approach (directional):** check out the branch from `origin/<branch>`; if `merge-base --is-ancestor origin/<base> HEAD` → `up-to-date`. Otherwise `git merge --no-ff --no-edit origin/<base>`. On failure list `git diff --name-only --diff-filter=U`; if exactly `[CATALOG_PATH]`: take main's side of the file (`git checkout --theirs -- .claude-plugin/marketplace.json`; the working copy holds conflict markers, and `catalog.mjs` `generate()` parses the current file first, so it would throw). Then drop every non-folder entry whose name now has a `plugins/<name>` folder. This is the same replacement rule `publish.mjs` `apply` uses (RWF-007); without it, `generate()` throws `"<name>" is already listed with another source` for the branch's own cross-repo entry. Then `write(dir)`, `git add` it, commit with a fixed message. If `write` still throws, `git merge --abort` → `conflict`. Any other conflict set → `git merge --abort` → `conflict`. Pushing stays in the workflow, so the script never holds credentials.
- **Test scenarios:**
  - Two branches add `alpha-two` and `alpha-three` next to each other. Merge one into main; refreshing the other returns `rebuilt`, and `catalog.mjs --check` passes on the result with both entries.
  - Both branches replace a cross-repo entry of their own name (main lists both as cross-repo entries before either merges). After one merges, refreshing the other returns `rebuilt`, the replaced cross-repo entry is gone, and `catalog.mjs --check` passes.
  - A branch whose files do not overlap main's change returns `merged`.
  - A branch already containing main returns `up-to-date` and creates no commit.
  - A branch that also conflicts in `deployment/expected.json` returns `conflict` listing both paths, and leaves the branch at its original commit with a clean tree.
  - A conflict only in another file (e.g. a plugin file) returns `conflict` and leaves the branch untouched.
  - The plugin files on a `rebuilt` branch are byte-identical to the branch before the merge.

### U2. reusable-catalog-publish-refresh.yml

- **Goal:** Run U1 for every open `publish/*` pull request on push to the catalog's main, push results, comment on conflicts.
- **Files:** `.github/workflows/reusable-catalog-publish-refresh.yml`.
- **Patterns:** Header comment with a thin caller snippet, as `reusable-catalog-integrity.yml`. Scripts checked out from this repo at the literal `v1` ref. Token and bot identity steps copied from the publish job (KTD4). `concurrency: group: publish-refresh-${{ github.repository }}`, `cancel-in-progress: false` (R7).
- **Approach (directional):** list open PRs with `gh pr list --state open --json number,headRefName,isCrossRepository`; keep same-repo heads starting with `publish/`. For each: run `refresh.mjs`; on `merged`/`rebuilt` push with `git push origin HEAD:refs/heads/<branch>` (no force; a rejected push means the branch moved, so skip it with a notice); on `conflict` post one comment unless one already exists for this main SHA (marker comment `<!-- publish-refresh:<sha> -->`). Write a step summary table of branch → result.
- **Test scenarios:** `actionlint` passes (CI already runs it). The script tests in U1 carry the behavior.
- **Verification:** `./actionlint` and a `workflow_dispatch`-free dry read of the YAML in review; live proof comes when the marketplace-internal caller lands (follow-up).

### U3. Documentation

- **Goal:** Make the job discoverable and say where it stops.
- **Files:** `scripts/public-bundle/README.md` (new section for refresh.mjs), header of `reusable-public-bundle.yml` (one line noting that first-publish branches are refreshed by the new workflow).
- **Test scenarios:** none (docs).

---

## Verification Contract

| Check | Command | Covers |
|---|---|---|
| Script tests | `node --test 'scripts/public-bundle/*.test.mjs'` | U1, R2–R4, R8 |
| Workflow lint | `actionlint` (as in `ci.yml`) | U2 |

## Definition of Done

- U1 tests pass, including the adjacent-sort case.
- The new workflow lints and its header documents the caller and its secrets.
- The PR body carries `Closes #83` and links the marketplace-internal caller follow-up issue.

## Deferred / Open Questions

- The marketplace-internal caller workflow (follow-up issue to file at PR time).

### From 2026-12-03 review

- Decision for the owner (P3): R2 pushes a merge commit even on a clean merge, so every open first-publish pull request gets a bot commit and a CI rerun on every push to main. marketplace-internal does not require up-to-date branches, so pushing only on `rebuilt` would still meet #83. Kept as written because #83's description says to merge main into each branch; narrowing it is the owner's call.
- Residual risk: marketplace-internal's ruleset sets `require_extra_approval_for_unattributed_changes`. A push by ip-releaser to a `publish/*` branch may need an extra approval or clear auto-merge. This would show only when the caller lands; check it on the first live run.
