#!/usr/bin/env node
// Rebuilds a catalog's `.claude-plugin/marketplace.json` on its main branch
// after a merge, and pushes the result as one commit (RWF-008, issue #85).
//
// In a catalog that runs this sync, publish pull requests add only
// `plugins/<name>/` (and the deployment/expected.json row): publish.mjs runs
// with `--catalog-file skip`. Two publish pull requests then never touch the
// same lines, so they never conflict (#82). This script applies their catalog
// entries after they merge.
//
// Each attempt: fetch the branch, reset the checkout to it, run catalog.mjs,
// and if marketplace.json changed, commit it and push. A push that loses a race
// with another merge starts a new attempt from the new tip, so the pushed file
// always matches the folders on the commit it lands on.
//
// The checkout must be a clone whose `origin` the caller can push to, with a
// git identity set. In CI that is the ip-releaser App token, which needs to be
// on the bypass list of the branch's ruleset (RWF-008 consequences).
//
// Usage: node sync.mjs <catalog-dir> [--branch main] [--attempts 3]
// Prints the result as JSON: { ok, changed, attempts, commit? } or
// { ok: false, reason, detail }. Exit 0 = in sync (pushed or nothing to do),
// 1 = failed, 2 = usage.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CATALOG_PATH, write } from './catalog.mjs';

const run = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
};

const fail = (reason, detail, attempts) => ({ ok: false, reason, detail, attempts });

// opts.beforePush is a test seam: it runs after the commit and before the push.
export function sync(dir, { branch = 'main', attempts = 3, beforePush } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const fetched = run(dir, 'fetch', '--quiet', 'origin', branch);
    if (!fetched.ok) return fail('fetch-failed', fetched.err, attempt);
    const reset = run(dir, 'reset', '--quiet', '--hard', `origin/${branch}`);
    if (!reset.ok) return fail('reset-failed', reset.err, attempt);
    try {
      write(dir);
    } catch (e) {
      run(dir, 'checkout', '--quiet', '--', CATALOG_PATH);
      return fail('catalog-invalid', e.message, attempt);
    }
    if (run(dir, 'status', '--porcelain', '--', CATALOG_PATH).out === '') return { ok: true, changed: false, attempts: attempt };
    const committed = run(dir, 'commit', '--quiet', '-m', 'chore(catalog): sync marketplace.json with plugins/', '-m', 'Applied after merge by the catalog sync (RWF-008).', '--', CATALOG_PATH);
    if (!committed.ok) return fail('commit-failed', committed.err, attempt);
    beforePush?.();
    const pushed = run(dir, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`);
    if (pushed.ok) return { ok: true, changed: true, attempts: attempt, commit: run(dir, 'rev-parse', 'HEAD').out };
    if (attempt === attempts) return fail('push-failed', pushed.err, attempt);
  }
  return fail('push-failed', 'no attempts left', attempts);
}

function main(argv) {
  const dir = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (!dir) {
    process.stderr.write('usage: sync.mjs <catalog-dir> [--branch main] [--attempts 3]\n');
    return 2;
  }
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? undefined : argv[i + 1];
  };
  const r = sync(dir, { branch: opt('branch') ?? 'main', attempts: Number(opt('attempts') ?? 3) });
  process.stdout.write(`${JSON.stringify(r)}\n`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
