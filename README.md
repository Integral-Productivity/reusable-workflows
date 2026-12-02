# reusable-workflows

Public reusable GitHub Actions workflows for the **Integral-Productivity** org,
consumable by **public** and **internal** repos (e.g. the `*-claude-plugin` repos
and the plugin `marketplace`).

**Host-choice rule: if any public *or* internal repo will call the reusable, it
belongs here.** Only private callers can reach a private host.

## Why this repo exists

Reachability is decided by the **caller's** visibility, not only by whether the
caller is public:

| Caller visibility | Private host (`devops-excellence`) | Public host (this repo) |
|---|---|---|
| private | reachable | reachable |
| **internal** | **not reachable** | reachable |
| **public** | **not reachable** | reachable |

So a **private** host is reachable only by **private** same-org callers;
**public and internal** callers both need a public host. An unreachable call
fails at startup with a "workflow file issue" — `startup_failure`, zero jobs, no
logs — so there is nothing to read but the `uses:` line.

`access_level: organization` on the private host does **not** change this. It is
the specific setting that misleads: it admits **private** same-org callers and
does **not** admit internal ones. `devops-excellence` has it set, and an internal
caller pointed at it still fails at startup.

Our org's private
[`devops-excellence`](https://github.com/Integral-Productivity/devops-excellence)
repo hosts the reusable workflows that **private** repos consume. This repo is
the **public** counterpart: the canonical home for reusable workflows that
public and internal repos need.

See devops-excellence **ADR-038** for the decision and context, and
[`docs/solutions/workflow-issues/tier3-automerge-silent-green-and-internal-private-reusable.md`](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/solutions/workflow-issues/tier3-automerge-silent-green-and-internal-private-reusable.md)
for the full diagnosis — the live-run evidence and the causes ruled out.
(`devops-excellence` is private, so that link is internal-only and 404s for
anonymous readers.)

## Versioning

**Pin the moving major tag: `@v1`.** Consumers reference these reusables at a
semver major alias, not at `@main`:

```yaml
uses: Integral-Productivity/reusable-workflows/.github/workflows/<name>.yml@v1
```

The decision and its rationale — why not `@main`, why one repo-wide major rather
than one per unit, and what was rejected — live in
[**RWF-002**](docs/adr/RWF-002-pin-consumers-to-the-moving-v1-major-alias.md).
It implements the org-wide convention of devops-excellence
[ADR-046](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-046-semver-tags-for-reusables.md).
What follows is the operational summary.

### Which ref to pin

| Pin | Behaviour | Use when |
|---|---|---|
| `@v1` | Moving major — always the latest `v1.x.y`; auto-inherits non-breaking fixes. **Default.** | Almost always. |
| `@v1.2.3` | Immutable exact release. | Reproducibility-critical callers that want to bump deliberately. |
| `@<full-sha>` | Immutable commit; ignores all tag movement. | Supply-chain-hardened callers. |

**Releases happen on every merge to `main`.** `release-on-merge.yml` picks the
next version from the Conventional Commits (feat: minor, breaking: major, other
code: patch, Markdown only: none) and publishes the Release; `major-tag-mover.yml`
then moves `v1`. Nobody publishes a release by hand. See
[**RWF-006**](docs/adr/RWF-006-release-on-every-merge-to-main.md).

Avoid `@main` in new callers. Moving major tags are mutable refs — an inherent
`@vN` supply-chain consideration; callers needing immutability pin `@v1.2.3` or a
SHA per the table above.

One repo-wide major covers **all** reusable workflows and the `read-pem-from-1p`
composite action. A breaking change to **any** unit is a major bump (`v2`);
backward-compatible fixes and additions are minor/patch and reach `@v1` callers
automatically.

### Release process

1. [`release-on-merge.yml`](.github/workflows/release-on-merge.yml) runs on
   every push to `main`. It computes the next `vX.Y.Z` from the Conventional
   Commits since the last tag (`scripts/next-release.mjs`) and publishes the
   GitHub Release with an `ip-releaser` App token. A merge that changes only
   Markdown makes no release ([RWF-006](docs/adr/RWF-006-release-on-every-merge-to-main.md)).
2. [`major-tag-mover.yml`](.github/workflows/major-tag-mover.yml) fires on
   `release: published` and fast-forwards the moving major (`vX`) to that commit
   — using `git` + `GITHUB_TOKEN` only, no marketplace action
   ([ADR-012](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-012-actions-allow-list-policy.md)).

No step is manual. The merge is the release gate, so the PR title (the squash
commit subject) decides the bump: `feat:` is minor, `type!:` or a
`BREAKING CHANGE:` footer is major, anything else is patch.

## Architecture decisions

This repo's ADRs live in [`docs/adr/`](docs/adr/), numbered `RWF-NNN`.
[RWF-001](docs/adr/RWF-001-record-architecture-decisions-with-the-rwf-prefix.md)
states the numbering convention and the scope boundary: decisions **specific to
hosting these reusables** (caller contracts, versioning, why a unit here diverges
from its private counterpart) are recorded here; org-wide policy that merely
happens to be implemented here stays in
[`devops-excellence`](https://github.com/Integral-Productivity/devops-excellence/tree/main/docs/adr)
and is cited rather than restated.

| ADR | Decision |
|---|---|
| [RWF-001](docs/adr/RWF-001-record-architecture-decisions-with-the-rwf-prefix.md) | Record ADRs here, numbered `RWF-NNN`, scoped to hosting concerns. |
| [RWF-002](docs/adr/RWF-002-pin-consumers-to-the-moving-v1-major-alias.md) | Pin consumers to the moving `@v1` major alias, not `@main`. |
| [RWF-003](docs/adr/RWF-003-enforce-the-no-required-auto-merge-check-invariant.md) | Enforce with a scheduled sweep that no consumer requires an auto-merge status check. |

### Creating a new ADR

```bash
./scripts/new-adr.sh "Title of the decision"
```

[`scripts/new-adr.sh`](scripts/new-adr.sh) computes the next `RWF-NNN` by
scanning `docs/adr/`, runs the four reservation checks from RWF-001 clause 3
(working tree, `origin/main`, open PRs, project memory), then generates the
record via [adr-tools](https://github.com/npryce/adr-tools) and rewrites its
header into the house format. Add `--dry-run` to see the number it would claim
without creating anything.

Use the wrapper rather than `adr new` directly — adr-tools numbers from
filenames starting with a digit, so it cannot see the `RWF-` prefix and would
restart at `0001`. After creating a record, fill in Context / Decision /
Consequences and add a row to the table above.

## Available workflows

| Workflow | Purpose |
|---|---|
| [`validate-plugin-manifest.yml`](.github/workflows/validate-plugin-manifest.yml) | Run `claude plugin validate <manifest>` and Claude's plugin upload limits as a PR gate (auth-free, no secrets). |
| [`reusable-dependency-review.yml`](.github/workflows/reusable-dependency-review.yml) | Fail a PR if a dependency change adds a `moderate`+ vulnerability (auth-free, no secrets). |
| [`reusable-claude.yml`](.github/workflows/reusable-claude.yml) | The `@claude` on-demand bot. Needs the org secret `CLAUDE_CODE_OAUTH_TOKEN` (visibility:all). |
| [`reusable-auto-merge.yml`](.github/workflows/reusable-auto-merge.yml) | Queue `claude/*` + `release-please--*` + Dependabot (patch/minor) PRs for auto-merge. Needs the **scoped** org secret `OP_AUTOMERGE_PUBLIC_TOKEN` (read-only on the `ip-automerge` PEM only). |
| [`reusable-git-ai-notes.yml`](.github/workflows/reusable-git-ai-notes.yml) | Carry [Git AI](https://usegitai.com) attribution notes (`refs/notes/ai`) onto squash-merge commits. Installs a version- and SHA-256-pinned, attestation-verified git-ai binary; no secrets. devops-excellence ADR-095. |

### `validate-plugin-manifest.yml`

```yaml
name: Validate plugin manifest
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  validate:
    uses: Integral-Productivity/reusable-workflows/.github/workflows/validate-plugin-manifest.yml@v1
    # with:
    #   manifest-path: .claude-plugin/marketplace.json   # default: .claude-plugin/plugin.json
```

| Input | Default | Description |
|---|---|---|
| `manifest-path` | `.claude-plugin/plugin.json` | Path to the manifest to validate. The marketplace repo passes `.claude-plugin/marketplace.json`. |
| `upload-limits` | `error` | `error`, `warn` or `off`. Also checks the limits Claude's plugin upload validator enforces and `claude plugin validate` does not: `plugin.json` `description` ≤ 500 characters, and every `skills/*/SKILL.md` has a `name` and a `description` ≤ 1024 characters. Runs only for a `plugin.json` manifest. `warn` annotates without failing, for a caller that cannot fix a violation yet (devops-excellence#777). |

The caller must grant `permissions: contents: read` (reusable workflows can only
use permissions the caller grants). No secrets are needed — `claude plugin
validate` is a local, auth-free schema check.

### `reusable-git-ai-notes.yml`

```yaml
name: Git AI notes
on:
  pull_request:
    types: [closed, synchronize]
permissions: {}
jobs:
  git-ai-notes:
    permissions:
      contents: write
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-git-ai-notes.yml@<sha> # vX.Y.Z
```

Squash-merge gives the merged commit a new SHA, and Git AI keys its notes by
SHA, so without this job attribution never reaches `main`. On a merged PR it
runs `git-ai ci github run`, which rewrites the PR's notes onto the squash
commit and pushes `refs/notes/ai`; on `synchronize` it carries notes across a
server-side branch rewrite. Fork PRs are skipped.

The caller grants `contents: write` on the calling job only (the notes push).
`GITHUB_TOKEN` is enough: `refs/notes/ai` is not a branch, so branch rulesets do
not apply. Telemetry to usegitai.com is turned off inside the job. Read notes
back with `git-ai fetch-notes` then `git-ai stats <sha>`. Decision and
verification design: devops-excellence
[ADR-095](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-095-git-ai-notes-carried-across-squash-merges-by-a-pinned-reusable.md).

### `reusable-dependency-review.yml`

```yaml
name: CI
on:
  pull_request:
    branches: [main]
jobs:
  dependency-review:
    if: github.event_name == 'pull_request'
    permissions:
      contents: read
      pull-requests: write
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-dependency-review.yml@v1
```

Takes no secrets and references no private-repo actions, so it is fully
auth-safe for public callers. The caller grants `contents: read` +
`pull-requests: write` (the latter lets the action post its on-failure summary).

### `reusable-claude.yml`

The `@claude` on-demand bot. The caller declares the event triggers, the
`@claude` mention gate (`if:`), and a `permissions:` block mirroring the
reusable's — see the header comment in the workflow file for the verbatim
caller pattern.

```yaml
name: Claude Code
on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]
  pull_request_review:
    types: [submitted]
jobs:
  claude:
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review' && contains(github.event.review.body, '@claude')) ||
      (github.event_name == 'issues' && (contains(github.event.issue.body, '@claude') || contains(github.event.issue.title, '@claude')))
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-claude.yml@v1
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

Needs the org secret `CLAUDE_CODE_OAUTH_TOKEN` (provisioned org-wide with
visibility:all, so it reaches public repos). References no private-repo
composite actions.

**Actor gate.** The reusable's `claude` job has its own `if:` that requires
the commenter's (or, for `issues`, the issue author's) `author_association` to
be `OWNER`, `MEMBER` or `COLLABORATOR`. An `issues` event with action
`assigned` also passes, because assigning needs triage access. So a `@claude`
mention from a non-collaborator on a public repo skips the job before any
runner receives `CLAUDE_CODE_OAUTH_TOKEN`. Before this gate, only
`claude-code-action` refused such an actor, and only after the job had
started. Callers do not need to change their own `if:`.

Caveat: an org member whose membership is private can appear as
`CONTRIBUTOR`, not `MEMBER`, and is refused. Make the membership public, or
add the person to the repo as a collaborator.

`anthropics/claude-code-action` is pinned by full commit SHA, with the
release version in a trailing comment, because the `v1` tag can move and the
step holds the token. `scripts/reusable-claude-gate.test.mjs` evaluates the
gate against sample event payloads and checks the pin; CI runs it.

### `reusable-auto-merge.yml`

Queues `claude/*`, `release-please--*`, and Dependabot (patch/minor) PRs for
auto-merge, minting a GitHub App token (not `GITHUB_TOKEN`) so the merge
re-triggers downstream CI. The `release-please--*` path (issue #12) matches on
branch-name prefix only — release-please derives the branch name from its
`branch` + `package-name` config, so it differs per repo — and applies to
every consumer of this reusable with no opt-in input; a release PR that goes
green auto-merges and publishes to the marketplace with no human beat by
design. Use the `hold-for-review` label (same escape hatch as `claude/*`) to
opt a specific release PR out. The PEM read uses the public
[`read-pem-from-1p`](.github/actions/read-pem-from-1p/action.yml) composite
action in this repo (referenced by full public path).

```yaml
name: Auto-Merge
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  contents: write
  pull-requests: write
jobs:
  auto-merge:
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-auto-merge.yml@v1
    secrets:
      OP_AUTOMERGE_PUBLIC_TOKEN: ${{ secrets.OP_AUTOMERGE_PUBLIC_TOKEN }}
```

**Optional `allowed-authors` input (issue #71).** A comma-separated list of
GitHub logins. When set, the `claude/*` path queues only PRs whose opener
(`github.event.pull_request.user.login`) is on the list. Any other `claude/*`
PR gets a `::notice::` naming the opener and is left for a human; no App token
is minted for it. Entries are trimmed and compared case-insensitively, one
whole login at a time. Unset or empty keeps today's behaviour. Dependabot and
release-please PRs keep their own paths and are not checked against the list.

```yaml
jobs:
  auto-merge:
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-auto-merge.yml@v1
    with:
      allowed-authors: kraigparkinson
    secrets:
      OP_AUTOMERGE_PUBLIC_TOKEN: ${{ secrets.OP_AUTOMERGE_PUBLIC_TOKEN }}
```

Why the PR opener and not the commit author: GitHub authenticates the account
that opens a PR, but a git commit's author name and email are free text that
anyone can set. A person's Claude sessions open PRs under that person's login,
so listing a person also covers their Claude use. The list narrows one link
in the chain "leaked key opens a `claude/*` PR, auto-merge merges it,
promote-stable ships it"; it does not replace branch protection.

**Security surface (read [devops-excellence ADR-045](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-045-route-1p-token-through-public-actions-for-auto-merge.md)).**
Unlike the auth-free reusables above, this one forwards a 1Password token to a
public runner. To keep the blast radius minimal, it forwards a **scoped**
service-account token — `OP_AUTOMERGE_PUBLIC_TOKEN`, read-only on
`op://ip-automation/ip-automerge/private_key` **alone**, not the whole vault.
A leak mints only `ip-automerge` (contents/pull_requests:write). The broad
`OP_SERVICE_ACCOUNT_TOKEN` is **never** forwarded here.

The scoped token is provisioned by
[ip-bots#207](https://github.com/Integral-Productivity/ip-bots/issues/207) (the
**precondition**). Until it lands, the secret resolves empty and the workflow
fails closed (the PEM read errors and the merge is skipped) — it never blocks a
PR. The caller also needs the `ip-automerge` App installed on its repo and the
`vars.IP_AUTOMERGE_APP_{ID,CLIENT_ID}` org variables (visibility:all). Fork PRs
receive no secrets and fall through to manual review.

Why a public copy at all: GitHub blocks a public repo from calling a private
reusable **or** a private composite action, so both the workflow and its
`read-pem-from-1p` dependency live here. Tracked in
[devops-excellence#192](https://github.com/Integral-Productivity/devops-excellence/issues/192)
(umbrella #189).

### `reusable-promote-stable.yml`

Advances a plugin repo's `stable` branch to a tagged release commit by a
**fast-forward push authenticating as the `ip-releaser` App**. The internal
marketplace tracks `stable`, so pushing a `vX.Y.Z` tag is what publishes a
release to users. The PEM read uses the same public
[`read-pem-from-1p`](.github/actions/read-pem-from-1p/action.yml) composite
action as auto-merge.

```yaml
name: Promote to stable
on:
  push:
    tags: ['v[0-9]+.[0-9]+.[0-9]+']   # pre-release suffixes excluded
jobs:
  promote:
    uses: Integral-Productivity/reusable-workflows/.github/workflows/reusable-promote-stable.yml@v1
    secrets:
      OP_RELEASER_PUBLIC_TOKEN: ${{ secrets.OP_RELEASER_PUBLIC_TOKEN }}
```

**Security surface (read [devops-excellence ADR-064](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-064-protected-but-app-bypassable-stable-for-plugin-repos.md)).**
`stable` is protected by an org ruleset (require-PR + non-fast-forward) that
lists `ip-releaser` as a bypass actor, so the push must be made **as that App** —
the default `GITHUB_TOKEN` is declined (`GH006`). Like auto-merge, this forwards
a **scoped** service-account token — `OP_RELEASER_PUBLIC_TOKEN`, read-only on
`op://ip-automation-public/ip-releaser/private_key` **alone**, not the whole
vault. A leak mints only `ip-releaser` (contents:write); `OP_SERVICE_ACCOUNT_TOKEN`
is **never** forwarded here (the scoping rationale mirrors
[ADR-045](https://github.com/Integral-Productivity/devops-excellence/blob/main/docs/adr/ADR-045-route-1p-token-through-public-actions-for-auto-merge.md)).

**Unlike auto-merge, promote-stable hard-fails.** A missing token, unreadable
PEM, or tag-↔-manifest version mismatch fails the job loudly and leaves `stable`
untouched — a silent no-op would ship a stale release to marketplace users. The
push is fast-forward only (no `--force`); `stable` is never rewound.

Preconditions: the `OP_RELEASER_PUBLIC_TOKEN` scoped token (provisioned), the
`vars.IP_RELEASER_APP_{ID,CLIENT_ID}` org variables (visibility:all), and
`ip-releaser` installed on the target repo with `contents:write`. Standardization
tracked in
[devops-excellence#415](https://github.com/Integral-Productivity/devops-excellence/issues/415).

## Self-checks

Unlike everything above, these run against **this repo only** — they are not
consumable by other repos.

| Workflow | Purpose |
|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | Lints this repo's own workflow YAML and `run:` shell with actionlint + shellcheck, on every PR (issue #19). |
| [`check-auto-merge-required-status.yml`](.github/workflows/check-auto-merge-required-status.yml) | Weekly sweep (+ `workflow_dispatch`) that fails loudly if any consumer requires an auto-merge status check, enforcing the invariant `reusable-auto-merge.yml`'s red-path failure contract depends on. See [RWF-003](docs/adr/RWF-003-enforce-the-no-required-auto-merge-check-invariant.md) (issue #24). |
