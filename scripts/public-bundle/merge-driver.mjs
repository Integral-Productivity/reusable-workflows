#!/usr/bin/env node
// Git merge driver for a catalog's `.claude-plugin/marketplace.json`
// (reusable-workflows #84, the "suspenders" layer of #82).
//
// catalog.mjs sorts folder entries by name, so two publish branches that add
// plugins next to each other in sort order change the same lines, and git's
// text merge reports a conflict. This driver merges the file as data instead:
// a three-way merge of the `plugins` entries keyed by name, and of every other
// top-level key. Per key: both sides equal -> that value; one side unchanged
// from the base -> the other side's value (which may be a removal); both
// changed differently -> a conflict. Folder entries (`./plugins/<name>`) are
// then sorted by name after the other entries, exactly as catalog.mjs writes
// them; other entries keep ours' order, with theirs' additions after them.
//
// The driver reads only the three file versions, never the working tree: git
// runs it while the rest of the merge is still in memory, so plugins/ on disk
// is not yet the merged tree. Run `catalog.mjs --check` (the catalog
// integrity gate does) after the merge to prove the file matches plugins/.
//
// Configure once per clone (see README.md, "Merging catalog branches"):
//   git config merge.catalog.name "Catalog marketplace.json merge driver"
//   git config merge.catalog.driver "node <path>/merge-driver.mjs %O %A %B %P"
// and in the catalog's .gitattributes:
//   .claude-plugin/marketplace.json merge=catalog
//
// Usage (git calls it): node merge-driver.mjs <base> <ours> <theirs> [<path>]
//   Writes the merged file to <ours> and exits 0. On a conflict, or a version
//   that is not valid JSON, leaves <ours> as it was and exits 1, so git
//   reports the file as conflicted.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isFolderEntry, render } from './catalog.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Three-way pick for one key. `undefined` stands for "absent".
function pick(base, ours, theirs) {
  if (same(ours, theirs)) return { value: ours };
  if (same(ours, base)) return { value: theirs };
  if (same(theirs, base)) return { value: ours };
  return { conflict: true };
}

const byName = (list) => new Map((Array.isArray(list) ? list : []).map((e) => [e?.name, e]));

export function mergeCatalogs(base, ours, theirs) {
  const conflicts = [];
  const manifest = {};

  const keys = [...new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)])].filter((k) => k !== 'plugins');
  for (const key of keys) {
    const r = pick(base[key], ours[key], theirs[key]);
    if (r.conflict) conflicts.push(key);
    else if (r.value !== undefined) manifest[key] = r.value;
  }

  const [b, o, t] = [base, ours, theirs].map((m) => byName(m.plugins));
  const order = [...new Set([...o.keys(), ...t.keys(), ...b.keys()])];
  const merged = [];
  for (const name of order) {
    const r = pick(b.get(name), o.get(name), t.get(name));
    if (r.conflict) conflicts.push(`plugins: ${name}`);
    else if (r.value !== undefined) merged.push(r.value);
  }
  const kept = merged.filter((e) => !isFolderEntry(e));
  const folders = merged.filter(isFolderEntry).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  manifest.plugins = [...kept, ...folders];

  return { manifest, conflicts };
}

function main(argv) {
  const [basePath, oursPath, theirsPath, path = 'marketplace.json'] = argv;
  if (!basePath || !oursPath || !theirsPath) {
    process.stderr.write('usage: merge-driver.mjs <base> <ours> <theirs> [<path>]\n');
    return 2;
  }
  let versions;
  try {
    versions = [basePath, oursPath, theirsPath].map((p) => JSON.parse(readFileSync(p, 'utf8') || '{}'));
  } catch {
    process.stdout.write(`merge-driver: ${path}: a version is not valid JSON; resolve by hand, then run catalog.mjs\n`);
    return 1;
  }
  const { manifest, conflicts } = mergeCatalogs(...versions);
  if (conflicts.length) {
    process.stdout.write(`merge-driver: ${path}: both sides changed ${conflicts.join(', ')}; resolve by hand, then run catalog.mjs\n`);
    return 1;
  }
  writeFileSync(oursPath, render(manifest));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
