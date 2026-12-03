# public-bundle

Scripts behind the `reusable-public-bundle.yml` workflow: copy a plugin
release classified `public` into a public catalog (`marketplace` or
`marketplace-labs-public`) as a folder, after a privacy check.
Design: `marketplace` ADR 0002 (public plugin copies live in catalog folders).

| Script | Status | Job |
|---|---|---|
| `classification.mjs` | done | Decide public or private from `.github/plugin-distribution.yml` |
| `build.mjs` | done | Build the allowlisted copy from `git archive`; fail closed on a symlink, a missing licence, a broken `${CLAUDE_PLUGIN_ROOT}` reference or an upload limit |
| `check.mjs`, `patterns.mjs` | done | Privacy check over the copy (L1 secrets, L2 email and phone, L3 hashed name denylist, L4 internal locators, L5 confidential markers); fail closed |
| `denylist-build.mjs` | done | Operator-only: turn a name list into the hashed denylist secret |
| `catalog.mjs` | done | Regenerate a catalog's `marketplace.json` from its `plugins/<name>/` folders, keeping entries with other sources |
| `publish.mjs` | done | Put a checked copy into a catalog checkout with its receipt (and point the plugin's `deployment/expected.json` row at the copy, when the catalog has one), take one out, or find the folders a source repo published |
| `integrity.mjs` | done | Audit a public catalog: every folder has a passing receipt for its version, its digest matches, and `marketplace.json` matches the folders; other sources only warn. Weekly, list folders whose source is no longer public for this catalog |
| `sync.mjs` | done | Rebuild a catalog's `marketplace.json` on main after a merge and push one commit, retrying from the new tip on a lost race (RWF-008, #85) |
| `merge-driver.mjs` | done | Git merge driver for `marketplace.json`: merges the entries by name, so two publish branches that add neighbouring plugins merge without a conflict (#84) |

## The classification file

Each plugin repo declares its classification in `.github/plugin-distribution.yml`.
A repo without the file is private.

```yaml
classification: public        # or: private
owner: Product Engineering    # role accountable for this classification
reviewed: 2026-10-22          # ISO date of the last review
catalog: labs                 # core = marketplace, labs = marketplace-labs-public
plugin-root: plugins/demo     # optional: where the plugin lives, default `.` (the repo root)
include:                      # optional: extra paths the plugin needs at run time
  - lib/
```

`plugin-root` is for a plugin kept in a subdirectory of a larger repo. The copy
is built from that directory, so the copy has the plugin at its root, and the
`include` paths are relative to it. The release tag must still match the
`version` in `<plugin-root>/.claude-plugin/plugin.json`. A `plugin-root` that
leaves the repo, names `.github` or `.git`, or is reached through a symlink
stops the build.

A release is copied only when the file says `public`, with all of `owner`,
`reviewed` and `catalog`, both at the tagged commit and on the default branch.
So a tag cut before a change to `private` cannot publish. Any other content,
including a typo in a key, reads as private with a reason.
`plugin-distribution.schema.json` gives editors completion for the same rules.

Run the tests with `node --test 'scripts/public-bundle/*.test.mjs'`.

## The privacy check

`check.mjs <copy-dir> [--gitleaks <bin>]` reads two secrets from the environment:

- `PUBLIC_BUNDLE_DENYLIST`: the JSON that `denylist-build.mjs` prints.
- `PUBLIC_BUNDLE_DENYLIST_KEY`: the HMAC key used to build it.

A report names file, line, layer and a fixed detail. It never prints the matched
text. The check fails when a secret is missing, when the denylist was built more
than 30 whole UTC days ago, or when any file cannot be read. Rebuild the denylist
at least monthly, on the operator's machine only:

```bash
PUBLIC_BUNDLE_DENYLIST_KEY=... node denylist-build.mjs < names.txt
```

## The publish workflow

`.github/workflows/reusable-public-bundle.yml` runs these scripts in order. A
plugin repo calls it from a thin caller; the workflow header holds the caller
and the rules for each job.

- A copy is built and checked inside the private repo's run. Only a copy that
  passed is pushed, because a branch in a public repo is public once pushed.
- A plugin's first publish opens a `publish/<name>-v<version>` pull request,
  which does not auto-merge: the owner reviews the first copy by hand. A later
  version with privacy warnings (internal mode) does the same, and the pull
  request lists each warning (issue #79, `pr-plan.mjs`). A clean later version
  uses `claude/publish-<name>-v<version>` and auto-merges.
- Each folder carries `.publish-receipt.json`: source repo, version, source
  commit, tag time, check version, check result and a SHA-256 digest of the
  folder. The catalog integrity check reads it.
- A held copy opens or updates one issue in the source repo, titled
  `Public copy held: <tag>`.
- In a catalog with the caller `.github/workflows/catalog-sync.yml`, the pull
  request holds the folder and receipt only (`publish.mjs apply --catalog-file
  skip`); the catalog sync adds the entry after merge (RWF-008).
- Run it by hand with `dry-run: true` to see the planned catalog diff without
  pushing anything.

## The publish branch refresh workflow

`.github/workflows/reusable-catalog-publish-refresh.yml` keeps open first-publish
pull requests mergeable. Every publish pull request rewrites `marketplace.json`,
so two first publishes whose plugins sort next to each other conflict once one
merges. On each push to a catalog's `main`, the workflow runs `refresh.mjs` on
every open `publish/*` pull request from the same repo:

- It merges `main` into the branch and pushes the merge commit.
- When `marketplace.json` is the only conflict, it takes `main`'s side, drops
  cross-repo entries that now have a `plugins/` folder, and rebuilds the file
  with `catalog.mjs`. The plugin folders and their receipts stay byte-identical.
- Any other conflict, `deployment/expected.json` included, is left for a person:
  nothing is pushed, and the pull request gets one comment per `main` commit
  naming the files.
- A push the remote rejects, most often because `main` changed a file under
  `.github/workflows/` and the ip-releaser token may not write workflows, fails
  the run and asks on the pull request for a manual merge, once per `main`
  commit.

It always merges the default branch, even from a manual run started elsewhere. It never touches `claude/publish-*` branches, which the publish job rebuilds
itself. The workflow header holds the caller.

## The catalog integrity workflow

`.github/workflows/reusable-catalog-integrity.yml` runs `integrity.mjs` in each
catalog on every pull request, every push to `main` and weekly. The private
catalogs use `catalog: private`, which runs the audit only. On a public catalog the
weekly run also opens a removal pull request for reclassified plugins. A source repo it
cannot read is never removed; the run fails instead. The workflow header holds the
caller. A catalog that runs the catalog sync passes `catalog-sync: true`: on pull
request and push runs a stale `marketplace.json` is then a warning
(`integrity.mjs audit --stale warn`), and on scheduled runs it stays an error.

## The catalog sync

`.github/workflows/reusable-catalog-sync.yml` applies catalog entries after
merge (RWF-008, #85). A catalog calls it from
`.github/workflows/catalog-sync.yml` on each push to main that touches
`plugins/**`; the workflow header holds the caller. It runs `sync.mjs`, which
fetches main, rebuilds `marketplace.json` and, when it changed, pushes one
commit with an ip-releaser App token. A lost race starts again from the new
tip. The App must be on the bypass list of main's ruleset in that catalog.

## Merging catalog branches

`marketplace.json` is derived from `plugins/` and sorted by name, so two
publish branches that add plugins next to each other change the same lines and
git's text merge conflicts (#82). `merge-driver.mjs` merges the file as data
instead: entries by name, other keys one by one. A change on one side wins; the
same entry changed differently on both sides is still a conflict.

A catalog repo marks the file in `.gitattributes`:

```
.claude-plugin/marketplace.json merge=catalog
```

Each clone that merges catalog branches, locally or in a job, then configures
the driver once. Point it at a checkout of this repo:

```sh
git config merge.catalog.name "Catalog marketplace.json merge driver"
git config merge.catalog.driver "node /path/to/reusable-workflows/scripts/public-bundle/merge-driver.mjs %O %A %B %P"
```

Without the config, git ignores the attribute and falls back to its text merge,
so the attribute is safe to commit before every clone has the driver. After a
merge, `node catalog.mjs <catalog-dir> --check` proves the file matches the
folders; the catalog integrity check runs the same test on the pull request.
