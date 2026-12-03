#!/usr/bin/env node
// pr-plan.mjs: decides how the publish job opens a catalog pull request.
//
// Issue #79. In internal mode the privacy check reports L2 to L5 findings as
// warnings, so they do not hold the copy. A first publish always waits for the
// owner's review on a `publish/` branch, which Auto-Merge does not merge. A
// later version auto-merges on a `claude/publish-` branch only when the check
// printed no warnings; a later version with warnings also waits on `publish/`,
// and the pull request body lists each warning by file, line, layer and fixed
// detail (never the matched text, which check.mjs does not print).
//
// Usage: pr-plan.mjs --name <n> --version <v> --first true|false
//          --internal true|false --check-file <check.mjs output>
// Prints the plan as JSON. Exits 2 on bad arguments or an unreadable check
// file: a check result that cannot be read never counts as clean.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WARN = /^WARN (.+):(\d+) (L\d) (.+)$/;

export function parseWarnings(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = WARN.exec(line.trim());
    if (m) out.push({ file: m[1], line: Number(m[2]), layer: m[3], detail: m[4] });
  }
  return out;
}

export function planPullRequest({ name, version, first, internal, warnings }) {
  const mode = internal ? 'internal' : 'public';
  const count = warnings.length;
  const waitsForReview = first || count > 0;
  const branch = waitsForReview ? `publish/${name}-v${version}` : `claude/publish-${name}-v${version}`;
  const privacy = count
    ? `passed with ${count} warning${count === 1 ? '' : 's'}, ${mode} mode; review before merge`
    : `passed, ${mode} mode`;
  const history = internal
    ? "once merged, org members can read it in this repo's history"
    : "once merged, the content stays in this public repo's history";
  let note;
  if (first) note = `**First publish of this plugin.** This branch does not auto-merge. Review every file before you merge: ${history}.`;
  else if (count) note = `**Privacy warnings.** The check found ${count} possible privacy issue${count === 1 ? '' : 's'}, listed below. This branch does not auto-merge. Fix the source and release again, or review each one before you merge: ${history}.`;
  else note = 'Opened by the publish workflow. Auto-Merge merges it when the required checks pass.';
  const warningLines = warnings.map((w) => `\`${w.file}:${w.line}\` ${w.layer} ${w.detail}`);
  return { branch, waitsForReview, privacy, note, warningLines };
}

function main(argv) {
  const arg = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  const name = arg('--name');
  const version = arg('--version');
  const first = arg('--first');
  const internal = arg('--internal');
  const checkFile = arg('--check-file');
  const bool = (v) => v === 'true' || v === 'false';
  if (!name || !version || !bool(first) || !bool(internal) || !checkFile) {
    process.stderr.write('usage: pr-plan.mjs --name <n> --version <v> --first true|false --internal true|false --check-file <path>\n');
    return 2;
  }
  let text;
  try {
    text = readFileSync(checkFile, 'utf8');
  } catch (e) {
    process.stderr.write(`pr-plan.mjs: cannot read ${checkFile}: ${e.code ?? e.message}\n`);
    return 2;
  }
  const plan = planPullRequest({ name, version, first: first === 'true', internal: internal === 'true', warnings: parseWarnings(text) });
  process.stdout.write(`${JSON.stringify(plan)}\n`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
