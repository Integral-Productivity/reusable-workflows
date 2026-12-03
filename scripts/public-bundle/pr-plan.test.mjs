import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseWarnings, planPullRequest } from './pr-plan.mjs';

// Issue #79: a later version auto-merges only when the privacy check is clean.

const CHECK_CLEAN = 'PASS\n';
const CHECK_WARN = 'WARN skills/demo/SKILL.md:12 L2 personal email address\nWARN README.md:3 L5 confidential marker\nPASS\n';
const base = { name: 'demo', version: '1.2.0', internal: true };

test('parseWarnings reads WARN lines and ignores findings and the verdict', () => {
  assert.deepEqual(parseWarnings(`a.md:1 L1 secret\n${CHECK_WARN}`), [
    { file: 'skills/demo/SKILL.md', line: 12, layer: 'L2', detail: 'personal email address' },
    { file: 'README.md', line: 3, layer: 'L5', detail: 'confidential marker' },
  ]);
  assert.deepEqual(parseWarnings(CHECK_CLEAN), []);
  assert.deepEqual(parseWarnings(''), []);
});

test('Scenario: a later version with no warnings auto-merges', () => {
  // Given a plugin that was published before, When the check is clean
  const plan = planPullRequest({ ...base, first: false, warnings: [] });
  // Then the copy uses the claude/ branch that Auto-Merge merges
  assert.equal(plan.branch, 'claude/publish-demo-v1.2.0');
  assert.equal(plan.waitsForReview, false);
  assert.equal(plan.privacy, 'passed, internal mode');
  assert.match(plan.note, /Auto-Merge merges it/);
});

test('Scenario: a later version with a warning waits for review and lists it', () => {
  // Given a plugin that was published before, When the check warns
  const plan = planPullRequest({ ...base, first: false, warnings: parseWarnings(CHECK_WARN) });
  // Then the copy uses a publish/ branch, which does not auto-merge
  assert.equal(plan.branch, 'publish/demo-v1.2.0');
  assert.equal(plan.waitsForReview, true);
  // And the PR body says so and names each warning by file, line, layer and detail
  assert.equal(plan.privacy, 'passed with 2 warnings, internal mode; review before merge');
  assert.match(plan.note, /Privacy warnings\./);
  assert.match(plan.note, /does not auto-merge/);
  assert.deepEqual(plan.warningLines, [
    '`skills/demo/SKILL.md:12` L2 personal email address',
    '`README.md:3` L5 confidential marker',
  ]);
});

test('Scenario: a first publish waits for review, with or without warnings', () => {
  const clean = planPullRequest({ ...base, first: true, warnings: [] });
  assert.equal(clean.branch, 'publish/demo-v1.2.0');
  assert.equal(clean.waitsForReview, true);
  assert.match(clean.note, /First publish of this plugin\..*org members can read it/);
  const warned = planPullRequest({ ...base, first: true, warnings: parseWarnings(CHECK_WARN) });
  assert.equal(warned.branch, 'publish/demo-v1.2.0');
  assert.equal(warned.privacy, 'passed with 2 warnings, internal mode; review before merge');
  assert.match(warned.note, /First publish of this plugin\./);
  assert.equal(warned.warningLines.length, 2);
});

test('a public first publish keeps the public-history wording', () => {
  const plan = planPullRequest({ ...base, internal: false, first: true, warnings: [] });
  assert.equal(plan.privacy, 'passed, public mode');
  assert.match(plan.note, /public repo's history/);
});

test('one warning is singular', () => {
  const plan = planPullRequest({ ...base, first: false, warnings: parseWarnings('WARN a.md:1 L4 internal locator\nPASS\n') });
  assert.equal(plan.privacy, 'passed with 1 warning, internal mode; review before merge');
});

test('the CLI prints the plan as JSON from a check output file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-plan-'));
  const checkFile = join(dir, 'check.txt');
  writeFileSync(checkFile, CHECK_WARN);
  const script = fileURLToPath(new URL('./pr-plan.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '--name', 'demo', '--version', '1.2.0', '--first', 'false', '--internal', 'true', '--check-file', checkFile], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.branch, 'publish/demo-v1.2.0');
  assert.equal(plan.waitsForReview, true);
});

test('the CLI fails closed when the check output file is missing', () => {
  const script = fileURLToPath(new URL('./pr-plan.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '--name', 'demo', '--version', '1.2.0', '--first', 'false', '--internal', 'true', '--check-file', '/nonexistent/check.txt'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});
