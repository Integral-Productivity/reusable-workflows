---
title: "feat: internal distribution class for plugin copies in marketplace-internal"
type: feat
status: active
date: 2026-12-02
origin: marketplace-internal#118 (route D)
---

# feat: internal distribution class for plugin copies in marketplace-internal

## Summary

Private first-party plugins must reach the claude.ai account through one
catalog, `Integral-Productivity/marketplace-internal`. A test (marketplace-internal
#119) showed that the account loads a copied `./plugins/<name>` folder, and
does not load a private cross-repo source or a git submodule. This plan extends
the public-bundle pipeline with a third classification, `internal`, so a plugin
release publishes a receipted copy into marketplace-internal. Plugin ids stay
`<plugin>@integral-productivity-internal`.

## Key technical decisions

- **KTD1 (settled, user-directed).** Extend `reusable-public-bundle.yml`; do not
  add a second pipeline. Rejected: per-repo account marketplaces (account cap).
- **KTD2 (settled, user-approved).** Internal mode of the privacy check: L1
  (secret patterns and gitleaks) blocks. L2 (emails, phones), L3 (Client-name
  denylist), L4 (internal locators) and L5 (confidential markers) are reported
  as warnings. A missing or stale denylist is a warning, not a failure. The
  brief settled L1 and L3; L2, L4 and L5 follow L3 because they protect against
  publication to people outside the org, and the catalog is org-only. Recorded
  in RWF-007.
- **KTD3 (settled, user-approved).** Same receipt format as public catalogs. The
  org ruleset "Catalog integrity" stays required. `integrity.mjs` already
  checks every `./plugins` folder for a passing receipt and only warns for
  cross-repo entries, so it needs no change.
- **KTD4 (settled, user-approved).** A publish replaces an existing cross-repo
  entry of the same name in the same change, but only when that entry's source
  points at the same source repo. Another repo's entry of that name fails with
  `name-taken`.
- **KTD5.** `classification: internal` requires `catalog: internal`, `owner` and
  `reviewed`, like public. The tag and the default branch must declare the same
  classification, or the result is `reclassified` (no copy).
- **KTD6.** The prepare job's stale-folder scan stays limited to the two public
  catalogs, which it clones without a token. marketplace-internal has internal
  visibility, so an anonymous clone fails. Removing an internal copy when a
  plugin stops being internal is a follow-up.
- **KTD7.** Plugin repos reuse the existing thin caller (`publish-public.yml` in
  template-claude-plugin). The classification file picks the catalog. No new
  caller file.

## Implementation units

1. **ADR RWF-007** in `docs/adr/`.
2. **classification.mjs** (test first): accept `internal`; tests for valid,
   incomplete, wrong catalog, and cross-class reclassification.
3. **check.mjs** (test first): `--mode internal`; L1 fails; L2-L5 become
   `warnings`; denylist optional; CLI prints `WARN` lines before the final
   `PASS`/`FAIL` line.
4. **publish.mjs** (test first): same-source cross-repo entry replaced
   (`replaced: true`); other-source same name fails `name-taken`, changing
   nothing.
5. **reusable-public-bundle.yml**: map `internal` to `marketplace-internal`,
   build and check internal releases, pass `--mode`, check out
   marketplace-internal in the publish job, adjust PR and commit wording.
6. **reusable-catalog-integrity.yml**: header wording for private catalogs that
   now hold receipted copies.

## Verification

- `node --test 'scripts/public-bundle/*.test.mjs'` passes (CI runs the same).
- actionlint passes in CI.
- End-to-end proof is plan step 5 (pilot plugin), after the ip-releaser App can
  write to marketplace-internal (plan step 3).

## Out of scope

Plan steps 3 to 7: App access, the marketplace-internal ADR, the pilot and the
rollout.
