#!/usr/bin/env node
// Places a checked public copy into a catalog checkout, or takes one out
// (marketplace ADR 0002, plan KTD5, KTD6, KTD7 and KTD12). It only changes
// files; the workflow commits, pushes and opens the pull request.
//
// apply   replaces plugins/<name>/ with the copy, writes the receipt, and
//         regenerates marketplace.json with catalog.mjs. The copy must already
//         have passed build.mjs and check.mjs: this script does not re-check it.
//         With --catalog-file skip (a catalog that runs the post-merge sync,
//         RWF-008), it leaves marketplace.json alone and only proves that
//         catalog.mjs accepts the folder; the result says catalogFile: skipped.
// remove  deletes plugins/<name>/ and regenerates marketplace.json.
// find    lists the folders whose receipt names a source repo, so a plugin
//         that is no longer public can be found in any catalog.
//
// The receipt, plugins/<name>/.publish-receipt.json, holds the source repo,
// version, source commit, tag time, check version, check result and a SHA-256
// digest of the folder without the receipt. It holds no finding and no file
// content. Merge time is not in it: the lag report reads that from the merge
// commit that last changed the folder.
//
// Fails, changing nothing, on:
//   metadata-missing  a receipt field was not given
//   manifest-missing / manifest-unreadable  the copy has no readable plugin.json
//   name-invalid      plugin.json's name is not a safe folder name
//   version-mismatch  the tag is not v<plugin.json version>
//   name-taken        the catalog lists this name with a source from another repo
//   catalog-invalid   catalog.mjs cannot regenerate the catalog with this folder
//   expected-invalid  deployment/expected.json exists but is not valid JSON
//
// When the catalog has deployment/expected.json (the deployment register that
// marketplace-internal's catalog-check reads), apply points the plugin's row for
// this catalog at the copy: { repo: <catalog repo>, path: "plugins/<name>",
// ref: "main" }, so the copy PR passes catalog-check with no hand edit (issue
// #77). The register keys rows by (name, catalog). When the plugin has a row
// only under another catalog (a labs plugin copied here and still listed in
// labs), that row is kept and a row for this catalog is added after it, with
// `sourcePublic` set from --catalog-public when given. The result's `expected`
// says what happened: updated, added, unchanged, no-file, no-row or
// no-catalog-repo (no --catalog-repo given).
//
// An entry of the same name whose source is the same repo (a `github`,
// `git-subdir` or `url` source) is replaced by the folder entry, so a private
// plugin that moves from a cross-repo entry to a copy keeps its name and id and
// is never listed twice (RWF-007). The result says `replaced: true`.
//
// Usage:
//   node publish.mjs apply --catalog <dir> --copy <dir> --source-repo <owner/name>
//        --tag <vX.Y.Z> --commit <sha> --tag-time <iso> --check-version <sha>
//        [--catalog-repo <owner/name>] [--catalog-public true|false]
//        [--catalog-file skip]
//   node publish.mjs remove --catalog <dir> --name <plugin>
//   node publish.mjs find --catalog <dir> --source-repo <owner/name>
// Prints the result as JSON. Exit 0 = done, 1 = failed, 2 = usage.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_PATH, FOLDER_ROOT, generate, isFolderEntry, NAME, RECEIPT, render, sourceRepoOf, write as writeCatalog } from './catalog.mjs';

export { RECEIPT, sourceRepoOf };
export const EXPECTED_PATH = 'deployment/expected.json';
const FIELDS = ['sourceRepo', 'tag', 'commit', 'tagTime', 'checkVersion'];

const fail = (reason, detail) => ({ ok: false, reason, ...(detail ? { detail } : {}) });

function listFiles(root) {
  const files = [];
  const visit = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (lstatSync(full).isDirectory()) visit(full);
      else files.push(relative(root, full).split(sep).join('/'));
    }
  };
  visit(root);
  return files.sort();
}

// Each file contributes its path, its length and its bytes, so renaming a file
// or moving bytes between files changes the digest.
export function digest(dir) {
  const h = createHash('sha256');
  for (const rel of listFiles(dir)) {
    if (rel === RECEIPT) continue;
    const bytes = readFileSync(join(dir, rel));
    h.update(`${rel}\0${bytes.length}\0`);
    h.update(bytes);
  }
  return `sha256:${h.digest('hex')}`;
}

function readManifest(copy) {
  const path = join(copy, '.claude-plugin', 'plugin.json');
  if (!existsSync(path)) return fail('manifest-missing');
  try {
    return { ok: true, manifest: JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    return fail('manifest-unreadable');
  }
}

// Regenerates the catalog; on failure, puts back the files it was given.
// With write false (RWF-008), only proves the generator accepts the folder.
function regenerate(catalog, restore, write = true) {
  try {
    if (write) writeCatalog(catalog);
    else generate(catalog);
    return null;
  } catch (e) {
    restore();
    return fail('catalog-invalid', e.message);
  }
}

// Reads the deployment register, or returns null when the catalog has none.
function readExpected(catalog) {
  const path = join(catalog, EXPECTED_PATH);
  if (!existsSync(path)) return { ok: true, expected: null };
  try {
    return { ok: true, expected: JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    return fail('expected-invalid', `${EXPECTED_PATH} is not valid JSON`);
  }
}

// Points the plugin's register row for this catalog at the copy. Returns what it did.
// The register keys rows by (name, catalog). A row for this catalog is updated.
// A row only under another catalog (a labs plugin copied here, still listed in
// labs) is kept, and a row for this catalog is added after it.
function updateExpected(catalog, expected, name, catalogRepo, catalogPublic) {
  if (!expected) return 'no-file';
  if (!catalogRepo) return 'no-catalog-repo';
  const rows = Array.isArray(expected.plugins) ? expected.plugins : [];
  const key = Object.entries(expected.catalogs ?? {}).find(([, c]) => c?.repo?.toLowerCase() === catalogRepo.toLowerCase())?.[0];
  const named = rows.filter((p) => p?.name === name);
  if (named.length === 0) return 'no-row';
  const source = { repo: catalogRepo, path: `${FOLDER_ROOT}/${name}`, ref: 'main' };
  const own = named.find((p) => key === undefined || p.catalog === undefined || p.catalog === key);
  const save = () => writeFileSync(join(catalog, EXPECTED_PATH), `${JSON.stringify(expected, null, 2)}\n`);
  if (own) {
    if (JSON.stringify(own.source) === JSON.stringify(source)) return 'unchanged';
    own.source = source;
    save();
    return 'updated';
  }
  const from = named[0];
  const added = { ...from, catalog: key, source };
  if (typeof catalogPublic === 'boolean' && 'sourcePublic' in from) added.sourcePublic = catalogPublic;
  rows.splice(rows.indexOf(from) + 1, 0, added);
  save();
  return 'added';
}

export function apply(catalog, copy, meta) {
  const missing = FIELDS.find((f) => !meta[f]);
  if (missing) return fail('metadata-missing', missing);
  const m = readManifest(copy);
  if (!m.ok) return m;
  const { name, version } = m.manifest;
  if (typeof name !== 'string' || !NAME.test(name)) return fail('name-invalid');
  if (meta.tag !== `v${version}`) return fail('version-mismatch', `tag ${meta.tag}, plugin.json ${version}`);

  const folder = join(catalog, FOLDER_ROOT, name);
  const firstPublish = !existsSync(folder);
  const hadRoot = existsSync(join(catalog, FOLDER_ROOT));
  const catalogBefore = readFileSync(join(catalog, CATALOG_PATH), 'utf8');
  let current;
  try {
    current = JSON.parse(catalogBefore);
  } catch {
    return fail('catalog-invalid', `${CATALOG_PATH} is not valid JSON`);
  }
  const reg = readExpected(catalog);
  if (!reg.ok) return reg;
  const entries = Array.isArray(current.plugins) ? current.plugins : [];
  const same = entries.find((e) => e?.name === name && !isFolderEntry(e));
  if (same && sourceRepoOf(same.source) !== meta.sourceRepo.toLowerCase()) {
    return fail('name-taken', `"${name}" is listed with a source from another repo`);
  }
  const catalogFile = meta.catalogFile !== false;
  if (same && catalogFile) writeFileSync(join(catalog, CATALOG_PATH), render({ ...current, plugins: entries.filter((e) => e !== same) }));
  const backup = firstPublish ? null : join(mkdtempSync(join(tmpdir(), 'publish-backup-')), name);
  if (backup) renameSync(folder, backup);
  cpSync(copy, folder, { recursive: true });
  const receipt = {
    sourceRepo: meta.sourceRepo,
    version,
    commit: meta.commit,
    tagTime: meta.tagTime,
    checkVersion: meta.checkVersion,
    checkResult: 'pass',
    digest: digest(folder),
  };
  writeFileSync(join(folder, RECEIPT), `${JSON.stringify(receipt, null, 2)}\n`);
  const failed = regenerate(catalog, () => {
    rmSync(folder, { recursive: true, force: true });
    if (backup) renameSync(backup, folder);
    if (!hadRoot) rmSync(join(catalog, FOLDER_ROOT), { recursive: true, force: true });
    writeFileSync(join(catalog, CATALOG_PATH), catalogBefore);
  }, catalogFile);
  if (backup) rmSync(backup, { recursive: true, force: true });
  if (failed) return failed;
  const expected = updateExpected(catalog, reg.expected, name, meta.catalogRepo, meta.catalogPublic);
  return { ok: true, name, version, firstPublish, replaced: Boolean(same), expected, catalogFile: catalogFile ? 'written' : 'skipped' };
}

export function remove(catalog, name) {
  if (typeof name !== 'string' || !NAME.test(name)) return fail('name-invalid');
  const folder = join(catalog, FOLDER_ROOT, name);
  if (!existsSync(folder)) return { ok: true, name, removed: false };
  rmSync(folder, { recursive: true, force: true });
  try {
    writeCatalog(catalog);
  } catch (e) {
    return fail('catalog-invalid', e.message);
  }
  return { ok: true, name, removed: true };
}

export function foldersFromSource(catalog, sourceRepo) {
  const root = join(catalog, FOLDER_ROOT);
  if (!existsSync(root)) return [];
  const want = sourceRepo.toLowerCase();
  return readdirSync(root)
    .sort()
    .filter((name) => {
      try {
        return JSON.parse(readFileSync(join(root, name, RECEIPT), 'utf8')).sourceRepo?.toLowerCase() === want;
      } catch {
        return false;
      }
    });
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const a = {};
  for (let i = 0; i < rest.length; i += 2) a[rest[i]?.replace(/^--/, '')] = rest[i + 1];
  let r;
  if (cmd === 'apply' && a.catalog && a.copy) {
    r = apply(a.catalog, a.copy, {
      sourceRepo: a['source-repo'],
      tag: a.tag,
      commit: a.commit,
      tagTime: a['tag-time'],
      checkVersion: a['check-version'],
      catalogRepo: a['catalog-repo'],
      catalogPublic: a['catalog-public'] === undefined ? undefined : a['catalog-public'] === 'true',
      catalogFile: a['catalog-file'] !== 'skip',
    });
  } else if (cmd === 'remove' && a.catalog && a.name) {
    r = remove(a.catalog, a.name);
  } else if (cmd === 'find' && a.catalog && a['source-repo']) {
    r = { ok: true, folders: foldersFromSource(a.catalog, a['source-repo']) };
  } else {
    process.stderr.write('usage: publish.mjs apply|remove|find --catalog <dir> ... (see the header)\n');
    return 2;
  }
  process.stdout.write(`${JSON.stringify(r)}\n`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
