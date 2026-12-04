// Scenarios: docs/scenarios/catalog-sourcing.feature
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from './integrity.mjs';
import { apply, RECEIPT } from './publish.mjs';
import { plugin, tree } from './test-fixtures.mjs';
import { ownerOf, POLICIES } from './sourcing.mjs';

const catalog = (plugins = []) =>
  tree({
    '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'demo-catalog', owner: { name: 'Demo' }, plugins }, null, 2)}\n`,
  });

const gh = (repo) => ({ name: repo.split('/')[1], source: { source: 'github', repo, sha: 'c'.repeat(40) } });
const subdir = (url, path) => ({ name: path.split('/').pop(), source: { source: 'git-subdir', url, path, sha: 'c'.repeat(40) } });

const FIRST = 'Integral-Productivity/demo-claude-plugin';
const THIRD = 'EveryInc/compound-engineering-plugin';

// visibility(repo) stubs: 'public', 'private', or null when GitHub cannot be read.
const seen = (map) => (repo) => map[repo.toLowerCase()] ?? 'private';
const rules = (r) => r.errors.map((e) => `${e.plugin ?? '-'}:${e.rule}`).sort();

test('the three policies are named as the workflow input takes them', () => {
  assert.deepEqual(Object.keys(POLICIES).sort(), ['first-party', 'first-party-public', 'third-party']);
});

test('ownerOf reads github repos, git-subdir urls, and treats non-GitHub urls as third party', () => {
  assert.equal(ownerOf(gh(FIRST).source), 'integral-productivity');
  assert.equal(ownerOf(subdir('https://github.com/wshobson/agents.git', 'plugins/x').source), 'wshobson');
  assert.equal(ownerOf({ source: 'url', url: 'https://gitlab.com/a/b.git' }), null);
});

test('rule 1: labs rejects a third-party plugin', () => {
  const r = audit(catalog([gh(THIRD)]), { sourcing: 'first-party-public', visibility: seen({}) });
  assert.deepEqual(rules(r), ['compound-engineering-plugin:sourcing-third-party']);
});

test('rule 2: labs rejects a plugin from a private first-party repo', () => {
  const r = audit(catalog([gh(FIRST)]), { sourcing: 'first-party-public', visibility: seen({}) });
  assert.deepEqual(rules(r), ['demo-claude-plugin:sourcing-not-public']);
});

test('labs accepts a plugin from a public first-party repo', () => {
  const r = audit(catalog([gh(FIRST)]), {
    sourcing: 'first-party-public',
    visibility: seen({ [FIRST.toLowerCase()]: 'public' }),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
});

test('a repo whose visibility cannot be read fails closed', () => {
  const r = audit(catalog([gh(FIRST)]), { sourcing: 'first-party-public', visibility: () => null });
  assert.deepEqual(rules(r), ['demo-claude-plugin:sourcing-unreadable']);
});

test('visibility is asked once per repo', () => {
  const asked = [];
  const two = [gh(FIRST), { ...gh(FIRST), name: 'demo-two' }];
  audit(catalog(two), { sourcing: 'first-party-public', visibility: (repo) => (asked.push(repo), 'public') });
  assert.deepEqual(asked, [FIRST.toLowerCase()]);
});

test('rule 3: partners rejects a first-party plugin and accepts third-party ones', () => {
  const r = audit(catalog([gh(FIRST), gh(THIRD), subdir('https://github.com/wshobson/agents.git', 'plugins/c4')]), {
    sourcing: 'third-party',
  });
  assert.deepEqual(rules(r), ['demo-claude-plugin:sourcing-first-party']);
});

test('rule 3 is case-insensitive about the org name', () => {
  const r = audit(catalog([gh('integral-productivity/demo-claude-plugin')]), { sourcing: 'third-party' });
  assert.deepEqual(rules(r), ['demo-claude-plugin:sourcing-first-party']);
});

test('rule 4: internal rejects a third-party git-subdir plugin and accepts a first-party one', () => {
  const r = audit(catalog([gh(FIRST), subdir('https://github.com/wshobson/agents.git', 'plugins/c4')]), {
    sourcing: 'first-party',
  });
  assert.deepEqual(rules(r), ['c4:sourcing-third-party']);
});

test('rule 4: internal judges a copied folder by the repo its receipt names', () => {
  const cat = catalog();
  const meta = { sourceRepo: FIRST, tag: 'v1.0.0', commit: 'a'.repeat(40), tagTime: '2026-10-22T10:00:00Z', checkVersion: 'b'.repeat(40) };
  assert.equal(apply(cat, plugin(), meta).ok, true);
  assert.equal(audit(cat, { sourcing: 'first-party' }).ok, true);
  // Changing the receipt also breaks nothing else the audit checks: the digest covers plugin files only.
  const path = join(cat, 'plugins', 'demo', RECEIPT);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), sourceRepo: THIRD }));
  assert.deepEqual(rules(audit(cat, { sourcing: 'first-party' })), ['demo:sourcing-third-party']);
});

test('no sourcing input keeps today\'s behaviour: third party only warns', () => {
  const r = audit(catalog([gh(THIRD)]));
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.map((w) => w.rule), ['other-source']);
});

test('an unknown policy is a usage error', () => {
  assert.throws(() => audit(catalog([]), { sourcing: 'everyone' }), /unknown sourcing policy/);
});

// G2: cross-repo sources must be public, or the account skips them.
test('G2 warn: a private cross-repo entry only warns', () => {
  const r = audit(catalog([gh(FIRST)]), { crossRepoPublic: 'warn', visibility: seen({}) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.filter((w) => w.rule !== 'other-source').map((w) => `${w.plugin}:${w.rule}`), [
    'demo-claude-plugin:cross-repo-not-public',
  ]);
});

test('G2 error: a private cross-repo entry fails; a public one passes', () => {
  const pub = 'Integral-Productivity/public-claude-plugin';
  const r = audit(catalog([gh(FIRST), gh(pub)]), {
    crossRepoPublic: 'error',
    visibility: seen({ [pub.toLowerCase()]: 'public' }),
  });
  assert.deepEqual(rules(r), ['demo-claude-plugin:cross-repo-not-public']);
});

test('G2 error: unreadable visibility fails closed', () => {
  const r = audit(catalog([gh(FIRST)]), { crossRepoPublic: 'error', visibility: () => null });
  assert.deepEqual(rules(r), ['demo-claude-plugin:sourcing-unreadable']);
});

test('G2 warn: unreadable visibility only warns, so warn mode never turns a catalog red', () => {
  const r = audit(catalog([gh(FIRST)]), { crossRepoPublic: 'warn', visibility: () => null });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.rule === 'sourcing-unreadable'));
});

test('G2: a copied folder is not a cross-repo source', () => {
  const cat = catalog();
  const meta = { sourceRepo: FIRST, tag: 'v1.0.0', commit: 'a'.repeat(40), tagTime: '2026-10-22T10:00:00Z', checkVersion: 'b'.repeat(40) };
  assert.equal(apply(cat, plugin(), meta).ok, true);
  const r = audit(cat, { crossRepoPublic: 'error', visibility: seen({}) });
  assert.equal(r.ok, true);
});

test('G2: an unknown mode is a usage error', () => {
  assert.throws(() => audit(catalog([]), { crossRepoPublic: 'maybe' }), /cross-repo-public/);
});
