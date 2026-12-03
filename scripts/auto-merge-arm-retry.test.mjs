// Pins down issue #70: `gh pr merge --auto` can fail with "Pull request is in
// unstable status" (or "clean status") when the PR's merge state changes
// between gh reading it and gh calling enablePullRequestAutoMerge. Example:
// required checks finish while non-required ones (CodeQL) still run, so the
// PR turns UNSTABLE. A second call reads the new state and merges directly,
// because gh treats CLEAN, HAS_HOOKS and UNSTABLE as immediately mergeable.
//
// So every "Enable auto-merge" step retries on that error with backoff, and
// names the cause in its error text instead of pointing at the repo setting.
//
// The step runs in a consumer repo's runner, where this repo's scripts are not
// checked out, so the logic lives inline in the workflow. This test extracts
// that shell from the YAML and runs it with a fake `gh` on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKFLOW = fileURLToPath(new URL('../.github/workflows/reusable-auto-merge.yml', import.meta.url));
const yaml = readFileSync(WORKFLOW, 'utf8');

const JOBS = ['dependabot', 'claude-branches', 'release-please-branches'];

function jobBlock(jobId) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => l === `  ${jobId}:`);
  assert.ok(start >= 0, `job ${jobId} not found`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end])) end++;
  return lines.slice(start, end);
}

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

// A fake `gh`. `pr merge` fails with FAIL_MSG for the first FAIL_TIMES calls,
// then succeeds. `pr view` prints VIEW_JSON. Each merge call is logged.
const FAKE_GH = `#!/usr/bin/env bash
dir="$(dirname "$0")"
if [ "$1 $2" = "pr merge" ]; then
  n=$(( $(cat "$dir/count" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$dir/count"
  if [ "$n" -le "\${FAIL_TIMES:-0}" ]; then
    echo "\${FAIL_MSG}" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1 $2" = "pr view" ]; then
  printf '%s\\n' "\${VIEW_JSON}"
  exit 0
fi
echo "unexpected gh call: $*" >&2
exit 2
`;

const UNSTABLE = 'GraphQL: Pull request Pull request is in unstable status (enablePullRequestAutoMerge)';
const CLEAN = 'GraphQL: Pull request Pull request is in clean status (enablePullRequestAutoMerge)';
const DISABLED = 'GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)';

function arm(jobId, { failTimes = 0, failMsg = '', view = '{"state":"OPEN","autoMergeRequest":{"enabledAt":"x"}}' } = {}) {
  const step = stepLines(jobId, 'arm');
  assert.ok(step, `${jobId} has no "Enable auto-merge" step with id: arm`);
  const dir = mkdtempSync(join(tmpdir(), 'arm-retry-'));
  writeFileSync(join(dir, 'gh'), FAKE_GH);
  chmodSync(join(dir, 'gh'), 0o755);
  const res = spawnSync('bash', ['-c', runScript(step)], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      PR_URL: 'https://github.com/o/r/pull/1',
      PR_TITLE: 'feat: x',
      PR_NUMBER: '1',
      PR_BODY: 'Closes #2',
      FAIL_TIMES: String(failTimes),
      FAIL_MSG: failMsg,
      VIEW_JSON: view,
      AUTO_MERGE_RETRY_DELAY: '0',
    },
    encoding: 'utf8',
  });
  let calls = 0;
  try { calls = Number(readFileSync(join(dir, 'count'), 'utf8').trim()); } catch { /* none */ }
  return { status: res.status, out: res.stdout + res.stderr, calls };
}

for (const job of JOBS) {
  test(`${job}: arms on the first try with one gh call`, () => {
    const r = arm(job);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.calls, 1);
    assert.match(r.out, /Auto-merge armed/);
  });

  test(`${job}: retries after "unstable status" and succeeds`, () => {
    const r = arm(job, { failTimes: 2, failMsg: UNSTABLE });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.calls, 3);
    assert.match(r.out, /::notice::.*unstable status/);
  });

  test(`${job}: retries after "clean status" too, and accepts an immediate merge`, () => {
    const r = arm(job, { failTimes: 1, failMsg: CLEAN, view: '{"state":"MERGED","autoMergeRequest":null}' });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.calls, 2);
    assert.match(r.out, /already MERGED/);
  });

  test(`${job}: gives up after the last attempt and names the state race, not the setting`, () => {
    const r = arm(job, { failTimes: 99, failMsg: UNSTABLE });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.calls, 4);
    assert.match(r.out, /::error::.*unstable status/);
    assert.doesNotMatch(r.out, /::error::.*allow_auto_merge/);
  });

  test(`${job}: any other error fails at once with the setting hint`, () => {
    const r = arm(job, { failTimes: 99, failMsg: DISABLED });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.calls, 1);
    assert.match(r.out, /::error::.*allow_auto_merge=true/);
  });

  test(`${job}: a success that armed nothing still fails (#23)`, () => {
    const r = arm(job, { view: '{"state":"OPEN","autoMergeRequest":null}' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /autoMergeRequest is still unset/);
  });
}

test('claude-branches and release-please keep --subject and --body (ADR-020)', () => {
  for (const job of ['claude-branches', 'release-please-branches']) {
    const s = runScript(stepLines(job, 'arm'));
    assert.match(s, /--subject "\$\{PR_TITLE\} \(#\$\{PR_NUMBER\}\)"/);
    assert.match(s, /--body "\$\{PR_BODY\}"/);
  }
});
