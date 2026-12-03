// Sourcing rules: which kind of source each catalog may serve.
// Scenarios: docs/scenarios/catalog-sourcing.feature. Decision: RWF-009.
//
// First party means the Integral-Productivity GitHub organization. A
// cross-repo entry is judged by the repo it points at; a `./plugins/<name>`
// copy is judged by the source repo its publish receipt names. A source that
// is not on GitHub counts as third party.
//
//   first-party-public  first party only, and the repo must be public
//                       (marketplace-labs: rules 1 and 2)
//   first-party         first party only (marketplace-internal: rule 4)
//   third-party         no first party (marketplace-partners-internal: rule 3)
//
// Visibility is read only for first-party-public. A repo whose visibility
// cannot be read fails the check (`sourcing-unreadable`): a lost token or an
// outage must never let a private source through.

import { spawnSync } from 'node:child_process';

export const ORG = 'integral-productivity';

export const POLICIES = {
  'first-party-public': { firstParty: true, public: true },
  'first-party': { firstParty: true, public: false },
  'third-party': { firstParty: false, public: false },
};

// The lower-case owner of a source repo, or null when it is not on GitHub.
// Takes a marketplace `source` object or an `owner/name` string.
export function ownerOf(source) {
  if (typeof source === 'string') return source.includes('/') ? source.split('/')[0].toLowerCase() : null;
  if (!source || typeof source !== 'object') return null;
  if (typeof source.repo === 'string') return source.repo.split('/')[0].toLowerCase();
  const m = typeof source.url === 'string' && source.url.match(/^(?:https:\/\/|git@)github\.com[/:]([^/]+)\//i);
  return m ? m[1].toLowerCase() : null;
}

function repoOf(source) {
  if (typeof source === 'string') return source.toLowerCase();
  if (typeof source?.repo === 'string') return source.repo.toLowerCase();
  const m = typeof source?.url === 'string' && source.url.match(/^(?:https:\/\/|git@)github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return m ? m[1].toLowerCase() : null;
}

// items: [{ plugin, source }] where source is a marketplace source object or
// the `owner/name` a receipt names. visibility(repo) returns 'public',
// another visibility string, or null when it cannot be read.
export function checkSourcing(items, policyName, visibility = ghVisibility) {
  const policy = POLICIES[policyName];
  if (!policy) throw new Error(`unknown sourcing policy '${policyName}' (use ${Object.keys(POLICIES).join(', ')})`);
  const cache = new Map();
  const seen = (repo) => {
    if (!cache.has(repo)) cache.set(repo, visibility(repo));
    return cache.get(repo);
  };
  const errors = [];
  for (const { plugin, source } of items) {
    const owner = ownerOf(source);
    const where = repoOf(source) ?? 'a source outside GitHub';
    const firstParty = owner === ORG;
    if (policy.firstParty && !firstParty) {
      errors.push({ plugin, rule: 'sourcing-third-party', detail: `${where} is not in ${ORG}` });
      continue;
    }
    if (!policy.firstParty && firstParty) {
      errors.push({ plugin, rule: 'sourcing-first-party', detail: `${where} is in ${ORG}` });
      continue;
    }
    if (policy.public) {
      const v = seen(repoOf(source));
      if (v === null || v === undefined) errors.push({ plugin, rule: 'sourcing-unreadable', detail: `could not read the visibility of ${where}` });
      else if (v !== 'public') errors.push({ plugin, rule: 'sourcing-not-public', detail: `${where} is ${v}` });
    }
  }
  return errors;
}

// Reads visibility with the GitHub CLI and the caller's token. A repo the
// token cannot see answers 404: that repo is not public, so it is reported
// as 'private'. Any other failure returns null.
export function ghVisibility(repo) {
  const r = spawnSync('gh', ['api', `repos/${repo}`, '--jq', '.visibility'], { encoding: 'utf8' });
  if (r.status === 0) return r.stdout.trim() || null;
  return /HTTP 404/.test(r.stderr) ? 'private' : null;
}

// G2 (RWF-009 decision 7): the claude.ai account skips cross-repo sources that
// point at a repo it cannot see, so every cross-repo entry must be public.
// mode 'warn' reports every finding, unreadable visibility included, as a
// warning, so turning it on can never turn a catalog red. 'error' reports
// errors and fails closed on unreadable visibility. items: [{ plugin, source }] for cross-repo entries only.
export const CROSS_REPO_MODES = ['warn', 'error'];

export function checkCrossRepoPublic(items, mode, visibility = ghVisibility) {
  if (!CROSS_REPO_MODES.includes(mode)) throw new Error(`unknown cross-repo-public mode '${mode}' (use warn or error)`);
  const cache = new Map();
  const errors = [];
  const warnings = [];
  for (const { plugin, source } of items) {
    const repo = repoOf(source);
    if (!repo) continue; // outside GitHub: visibility does not apply
    if (!cache.has(repo)) cache.set(repo, visibility(repo));
    const v = cache.get(repo);
    let finding;
    if (v === null || v === undefined) finding = { plugin, rule: 'sourcing-unreadable', detail: `could not read the visibility of ${repo}` };
    else if (v !== 'public') finding = { plugin, rule: 'cross-repo-not-public', detail: `${repo} is ${v}; the account skips it` };
    if (finding) (mode === 'error' ? errors : warnings).push(finding);
  }
  return { errors, warnings };
}
