#!/usr/bin/env node
// Brings one open first-publish branch up to date with a catalog's default
// branch (reusable-workflows #83).
//
// Every publish pull request rewrites `.claude-plugin/marketplace.json`, which
// catalog.mjs derives from the `plugins/` folders sorted by name. Two publish
// branches that add plugins next to each other in that order conflict as soon
// as one merges. The file's correct content after a merge is always the
// catalog rebuilt from the merged tree, so this script resolves that one
// conflict and nothing else.
//
// It merges `origin/<base>` into a local copy of `origin/<branch>`:
//   up-to-date  the branch already contains base; nothing changes.
//   merged      the merge had no conflicts; HEAD is the merge commit.
//   rebuilt     only marketplace.json conflicted; it was rebuilt from the
//               merged tree and HEAD is the merge commit.
//   conflict    any other path conflicted (listed in `paths`); the merge was
//               aborted and HEAD is the branch as it was.
// Pushing is the caller's job, so this script never holds a credential. It
// reads JSON from the catalog and runs no code from it.
//
// Usage: node refresh.mjs --dir <catalog-checkout> --branch <branch> --base <base>
//   Prints one JSON object. Exit 0 for any of the four results, 1 on error,
//   2 on bad arguments.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_PATH, FOLDER_ROOT, isFolderEntry, render, write } from './catalog.mjs';

const MESSAGE = (base) => `chore(catalog): merge ${base} and rebuild marketplace.json`;

function git(dir, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return { ok: r.status === 0, out: r.stdout.trim() };
}

// Main's side of the catalog, less any non-folder entry that now has a
// plugins/<name> folder. publish.mjs drops that entry when it adds the folder
// (RWF-007), and catalog.mjs refuses a name listed under two sources.
function takeBaseCatalog(dir) {
  git(dir, ['checkout', '--theirs', '--', CATALOG_PATH]);
  const current = JSON.parse(readFileSync(join(dir, CATALOG_PATH), 'utf8'));
  const entries = Array.isArray(current.plugins) ? current.plugins : [];
  const plugins = entries.filter((e) => isFolderEntry(e) || !existsSync(join(dir, FOLDER_ROOT, String(e?.name), '.claude-plugin')));
  writeFileSync(join(dir, CATALOG_PATH), render({ ...current, plugins }));
}

export function refresh({ dir, branch, base }) {
  git(dir, ['checkout', '--quiet', '-B', branch, `origin/${branch}`]);
  if (git(dir, ['merge-base', '--is-ancestor', `origin/${base}`, 'HEAD'], { allowFail: true }).ok) {
    return { result: 'up-to-date', branch };
  }
  if (git(dir, ['merge', '--no-ff', '--no-edit', '-m', MESSAGE(base), `origin/${base}`], { allowFail: true }).ok) {
    return { result: 'merged', branch };
  }
  const paths = git(dir, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean).sort();
  const abort = () => {
    git(dir, ['merge', '--abort']);
    return { result: 'conflict', branch, paths };
  };
  if (paths.length !== 1 || paths[0] !== CATALOG_PATH) return abort();
  try {
    takeBaseCatalog(dir);
    write(dir);
  } catch (e) {
    const r = abort();
    return { ...r, detail: `catalog: ${e.message}` };
  }
  git(dir, ['add', '--', CATALOG_PATH]);
  git(dir, ['commit', '--quiet', '--no-edit']);
  return { result: 'rebuilt', branch };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!['dir', 'branch', 'base'].includes(key) || argv[i + 1] === undefined) return null;
    out[key] = argv[i + 1];
  }
  return out.dir && out.branch && out.base ? out : null;
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write('usage: refresh.mjs --dir <catalog-checkout> --branch <branch> --base <base>\n');
    return 2;
  }
  try {
    process.stdout.write(`${JSON.stringify(refresh(args))}\n`);
    return 0;
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ result: 'error', branch: args.branch, detail: e.message })}\n`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
