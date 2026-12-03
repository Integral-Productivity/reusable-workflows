# RWF-009: Check that each catalog serves only its allowed kind of plugin source

## Status

Proposed — 2026-12-03. Extends the catalog integrity check (`integrity.mjs`,
`reusable-catalog-integrity.yml`). The owner asked for these four rules on
2026-12-03.

## Context

The operator keeps three private plugin catalogs apart by where their plugins
come from:

1. marketplace-labs holds no third-party plugins.
2. marketplace-labs holds no plugins from private repos.
3. marketplace-partners-internal holds no first-party plugins.
4. marketplace-internal holds no third-party plugins.

Nothing checked these rules. The integrity audit only warned on cross-repo
entries (`other-source`), so a plugin in the wrong catalog merged green.

## Decision

1. **One audit, one new option.** `integrity.mjs audit` takes
   `--sourcing <policy>`, and the reusable workflow takes a `sourcing` input.
   No parallel check: the rule runs in the job the org ruleset already
   requires ("Catalog integrity").
2. **Three policies.** `first-party-public` (rules 1 and 2, for labs),
   `first-party` (rule 4, for internal) and `third-party` (rule 3, for
   partners-internal). Each catalog opts in by passing its policy. An empty
   input keeps the old behaviour, so no catalog turns red on release.
3. **First party is the Integral-Productivity GitHub organization**, compared
   without case. A source outside GitHub is third party.
4. **A copied folder is judged by its receipt.** A `./plugins/<name>` folder
   counts as the `sourceRepo` its publish receipt names. A folder without a
   readable receipt already fails the audit.
5. **Public means GitHub says `public` to the caller's own token.** The audit
   reads `repos/<owner>/<name>` with `GITHUB_TOKEN`. That token sees public
   repos and its own repo only, so any other first-party repo answers 404 and
   counts as not public. No new secret and no wider token is needed.
6. **Fail closed.** Any other read failure is an error
   (`sourcing-unreadable`), never a pass.

7. **Cross-repo entries must be public (G2).** The claude.ai account skips a
   cross-repo source that points at a private repo (tested 2026-12-02), so
   the plugin never loads and nothing reports it. `--cross-repo-public
   warn|error` (workflow input `cross-repo-public`) flags each such entry as
   `cross-repo-not-public`. Copied folders are not cross-repo and are exempt.
   marketplace-internal starts with `warn`, because `praxis` stays a private
   cross-repo entry until its copy lands; it moves to `error` after that.
   The owner chose this guard on 2026-12-03 (brainstorm option G1 + G2).

## Consequences

- New error rules: `sourcing-third-party`, `sourcing-first-party`,
  `sourcing-not-public`, `sourcing-unreadable`.
- marketplace-labs fails `first-party-public` today on `compound-engineering`
  (third party) and `omnifocus` (a non-public first-party repo). Both already
  live in another catalog. Remove them before labs turns the policy on.
- marketplace-partners-internal has no integrity caller yet, so rule 3 runs
  there only once a caller is added and the org ruleset requires its check.
- The `sourcing-not-public` rule depends on GitHub answering 404 for repos the
  token cannot see. If GitHub ever lets `GITHUB_TOKEN` read internal repos,
  the audit still reads `visibility` and rejects anything but `public`.

## Scenarios

`docs/scenarios/catalog-sourcing.feature`, tested by
`scripts/public-bundle/sourcing.test.mjs`.
