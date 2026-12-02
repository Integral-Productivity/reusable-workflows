// Pins down issue #71: reusable-auto-merge.yml takes an optional
// `allowed-authors` input. When set, the claude-branches job queues only PRs
// opened by a listed login, and says why when it does not. Unset keeps
// today's behaviour.
//
// The check runs inside a consumer repo's runner, where this repo's scripts
// are not checked out, so its logic lives inline in the workflow's `run:`.
// This test extracts that shell from the YAML and runs it with bash, so it
// tests the code that actually ships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKFLOW = fileURLToPath(new URL('../.github/workflows/reusable-auto-merge.yml', import.meta.url));
const yaml = readFileSync(WORKFLOW, 'utf8');

function jobBlock(jobId) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => l === `  ${jobId}:`);
  assert.ok(start >= 0, `job ${jobId} not found`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end])) end++;
  return lines.slice(start, end);
}

// Returns { lines, index } of the step with this id inside a job.
function stepLines(jobId, stepId) {
  const lines = jobBlock(jobId);
  const idLine = lines.findIndex((l) => l === `        id: ${stepId}`);
  if (idLine < 0) return null;
  let start = idLine;
  while (!/^ {6}- /.test(lines[start])) start--;
  let end = start + 1;
  while (end < lines.length && !/^ {6}- /.test(lines[end]) && !/^ {2}\S/.test(lines[end])) end++;
  return lines.slice(start, end);
}

function runScript(step) {
  const i = step.findIndex((l) => /^ {8}run: \|/.test(l));
  assert.ok(i >= 0, 'step has no run: | block');
  const body = [];
  for (let j = i + 1; j < step.length && (/^ {10}/.test(step[j]) || step[j].trim() === ''); j++) {
    body.push(step[j].slice(10));
  }
  return body.join('\n');
}

function check({ allowed, author }) {
  const step = stepLines('claude-branches', 'author_check');
  assert.ok(step, 'claude-branches has no author_check step');
  const dir = mkdtempSync(join(tmpdir(), 'allowed-authors-'));
  const out = join(dir, 'out');
  writeFileSync(out, '');
  const res = spawnSync('bash', ['-c', runScript(step)], {
    env: { PATH: process.env.PATH, ALLOWED_AUTHORS: allowed, PR_AUTHOR: author, GITHUB_OUTPUT: out },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `step exited ${res.status}: ${res.stderr}`);
  const outputs = Object.fromEntries(
    readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=')),
  );
  return { allowed: outputs.allowed, log: res.stdout };
}

test('the workflow declares an optional allowed-authors input defaulting to empty', () => {
  const m = yaml.match(/^ {6}allowed-authors:\n((?: {8}.*\n)+)/m);
  assert.ok(m, 'no allowed-authors input under workflow_call.inputs');
  assert.match(m[1], /required: false/);
  assert.match(m[1], /type: string/);
  assert.match(m[1], /default: ''/);
});

test('unset allowlist queues any author (no change)', () => {
  assert.equal(check({ allowed: '', author: 'stranger' }).allowed, 'true');
});

test('whitespace-only allowlist counts as unset', () => {
  assert.equal(check({ allowed: '  , ,', author: 'stranger' }).allowed, 'true');
});

test('listed author is queued', () => {
  assert.equal(check({ allowed: 'kraigparkinson,octocat', author: 'octocat' }).allowed, 'true');
});

test('spaces around entries and login case are ignored', () => {
  assert.equal(check({ allowed: ' KraigParkinson , octocat ', author: 'kraigparkinson' }).allowed, 'true');
});

test('unlisted author is not queued and the run says why', () => {
  const r = check({ allowed: 'kraigparkinson', author: 'mallory' });
  assert.equal(r.allowed, 'false');
  assert.match(r.log, /::notice::.*mallory.*allowed-authors/);
});

test('a login that is a substring of a listed login is not queued', () => {
  assert.equal(check({ allowed: 'kraigparkinson', author: 'kraig' }).allowed, 'false');
});

test('an author string with shell metacharacters is treated as data', () => {
  assert.equal(check({ allowed: 'kraigparkinson', author: '$(touch /tmp/pwned)*' }).allowed, 'false');
});

test('the author login comes from the PR opener, not the commit author', () => {
  const step = stepLines('claude-branches', 'author_check').join('\n');
  assert.match(step, /PR_AUTHOR: \$\{\{ github\.event\.pull_request\.user\.login \}\}/);
  assert.match(step, /ALLOWED_AUTHORS: \$\{\{ inputs\.allowed-authors \}\}/);
});

test('a refused author stops the credential chain: app_id_check depends on author_check', () => {
  const step = stepLines('claude-branches', 'app_id_check').join('\n');
  assert.match(step, /if: steps\.author_check\.outputs\.allowed == 'true'/);
});
