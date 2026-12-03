# RWF-007: Publish internal plugin copies to marketplace-internal

## Status

Accepted — 2026-12-02. Extends the public-bundle pipeline (`marketplace`
ADR 0002, the public plugin bundles plan). The owner chose this route ("route
D") for marketplace-internal #118 on 2026-12-02. Decisions 2 and 5 are
amended by RWF-008 (catalog entries applied after merge).

Provenance: Integral-Productivity/marketplace-internal#118.

## Context

The claude.ai account can hold only a few personal marketplaces. The org's
private first-party plugins are listed in `marketplace-internal` as cross-repo
entries that point at private repos. The account skips those entries: in a
test on 2026-12-02 it loaded 1 of 16. In the same test (marketplace-internal
#119), a plugin copied into the catalog as a `./plugins/<name>` folder loaded,
and a git submodule did not.

So one catalog can serve every private plugin, with no new account slots and
no change to plugin ids, if each plugin is a copied folder. The org already
has a pipeline that builds, checks and publishes copied folders with a
receipt: `reusable-public-bundle.yml`. It serves public catalogs only. The
org ruleset "Catalog integrity" fails a catalog when a `./plugins` folder has
no passing receipt, so a copy made by hand cannot merge.

## Decision

1. `.github/plugin-distribution.yml` accepts a third classification,
   `internal`, with `catalog: internal`. It needs `owner` and `reviewed`, like
   `public`. The tag and the default branch must declare the same
   classification; otherwise nothing is copied (`reclassified`).
2. An internal release goes through the same jobs as a public one: build,
   `claude plugin validate`, privacy check, publish with a receipt. The publish
   job writes to `Integral-Productivity/marketplace-internal`. The first
   publish of a plugin, or any publish whose privacy check printed warnings,
   waits on a `publish/` branch for the owner's review; clean later versions
   use `claude/publish-<name>-v<x>` and auto-merge (amended 2026-12-03).
3. The privacy check runs in `internal` mode:
   - L1 (secret patterns and gitleaks) blocks the copy.
   - L2 (personal emails and phone numbers), L3 (Client-name denylist), L4
     (internal locators) and L5 (confidential markers) are warnings in the run
     log. A missing or stale denylist is also a warning.
   The catalog is visible to org members only, so those layers do not guard a
   publication risk there. A secret in a copy is still a leak, so L1 stays a
   gate.
4. The receipt format is the one public catalogs use. `integrity.mjs` already
   checks receipts for every `./plugins` folder in a private catalog and only
   warns for cross-repo entries, so the private mode of
   `reusable-catalog-integrity.yml` needs no change.
5. When a plugin is first published as a copy, `publish.mjs` removes the
   cross-repo entry of the same name in the same change, so the plugin is
   never listed twice and its id does not change. It does this only when that
   entry points at the same source repo. An entry of that name from another
   repo stops the publish (`name-taken`).
6. Plugin repos use the same thin caller as public plugins
   (`publish-public.yml` in template-claude-plugin). The classification file
   chooses the catalog.

## Consequences

- Moving a private plugin to the account is a file change in its repo plus a
  release tag. No settings, environment or README change, and no new account
  slot.
- marketplace-internal now holds two entry shapes: cross-repo entries for
  public plugins and receipted folders for internal ones (marketplace-internal
  ADR 0005 and 0003 record this on the catalog side).
- The ip-releaser App must be able to write to marketplace-internal, and the
  catalog's Auto-Merge must merge its `claude/publish-*` branches.
- The prepare job looks for stale copies only in the two public catalogs,
  because it clones them without a token and marketplace-internal is not
  public. When a plugin stops being internal, its copy in marketplace-internal
  is removed by hand for now.
- A copy is as fresh as the last release tag. A plugin that releases without
  the caller workflow leaves an old copy; the receipt still matches, so
  integrity stays green. The agent-ops `plugin-release` check is the place to
  catch a missing caller.

## Rejected

- **One account marketplace per private repo** (#118 option B): it needs 14
  more account slots, and the account cap does not allow them. It also
  changes 14 plugin ids.
- **Keep the cross-repo entries** (#118 option A): the account keeps skipping
  them, so Chat and Cowork never get these plugins.
- **Git submodules in the catalog**: the account does not load them (#119).
- **The full public privacy check for internal copies**: it would block copies
  for Client names and internal links that org members may see, with no
  publication risk to guard.
- **A separate receipt or an exemption from Catalog integrity**: hand copies
  would then go unchecked.

## Amendment — 2026-12-03: a copy with warnings waits for review

Provenance: Integral-Productivity/reusable-workflows#79.

Decision 3 made L2 to L5 warnings. Before this amendment, a later version with
warnings still went on a `claude/publish-` branch and auto-merged, and the pull
request said "Privacy check: passed". The warnings were only in the run log, so
a personal email address added in a later release reached the catalog history
without anyone seeing it.

Now `pr-plan.mjs` chooses the branch. A first publish, or any publish with one
or more warnings, goes on `publish/<name>-v<version>`, which Auto-Merge does not
merge. The pull request body says "passed with N warnings; review before merge"
and lists each warning by file, line, layer and fixed detail, never the matched
text. A clean later version still auto-merges. Warnings still do not hold the
copy: the owner decides on the pull request, as for a first publish.

Rejected: blocking the copy on warnings (it undoes decision 3 for content org
members may see); a warning-only report issue in the source repo (the owner
would have to connect it to an already merged copy).
