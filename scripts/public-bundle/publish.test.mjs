import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { apply, digest, foldersFromSource, RECEIPT, remove } from './publish.mjs';
import { plugin, tree, SKILL } from './test-fixtures.mjs';

const META = {
  sourceRepo: 'Integral-Productivity/demo-claude-plugin',
  tag: 'v1.0.0',
  commit: 'a'.repeat(40),
  tagTime: '2026-10-22T10:00:00Z',
  checkVersion: 'b'.repeat(40),
};

const catalog = (plugins = [], files = {}) =>
  tree({
    '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'demo-catalog', owner: { name: 'Demo' }, plugins }, null, 2)}\n`,
    'README.md': '# catalog\n',
    ...files,
  });

const read = (dir, p) => readFileSync(join(dir, p), 'utf8');
const git = (dir, ...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

test('digest changes when any file changes, and ignores the receipt', () => {
  const copy = plugin();
  const before = digest(copy);
  writeFileSync(join(copy, RECEIPT), '{"anything":true}');
  assert.equal(digest(copy), before);
  writeFileSync(join(copy, 'skills/demo/SKILL.md'), SKILL('Changed body.'));
  assert.notEqual(digest(copy), before);
  assert.match(before, /^sha256:[0-9a-f]{64}$/);
});

test('digest depends on paths, not only bytes', () => {
  const a = tree({ 'x/a.md': 'same' });
  const b = tree({ 'x/b.md': 'same' });
  assert.notEqual(digest(a), digest(b));
});

test('first publish copies the folder, writes the receipt and the entry', () => {
  const cat = catalog();
  const copy = plugin();
  const r = apply(cat, copy, META);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.name, 'demo');
  assert.equal(r.version, '1.0.0');
  assert.equal(r.firstPublish, true);
  assert.equal(read(cat, 'plugins/demo/skills/demo/SKILL.md'), read(copy, 'skills/demo/SKILL.md'));
  const receipt = JSON.parse(read(cat, `plugins/demo/${RECEIPT}`));
  assert.deepEqual(receipt, {
    sourceRepo: META.sourceRepo,
    version: '1.0.0',
    commit: META.commit,
    tagTime: META.tagTime,
    checkVersion: META.checkVersion,
    checkResult: 'pass',
    digest: digest(join(cat, 'plugins/demo')),
  });
  const entries = JSON.parse(read(cat, '.claude-plugin/marketplace.json')).plugins;
  assert.deepEqual(entries, [{ name: 'demo', source: './plugins/demo', description: 'Demo plugin.', version: '1.0.0' }]);
});

test('the receipt holds no finding text and no file contents', () => {
  const cat = catalog();
  apply(cat, plugin(), META);
  const text = read(cat, `plugins/demo/${RECEIPT}`);
  assert.doesNotMatch(text, /Demo skill|findings|detail/);
});

test('a later version replaces the folder, so a file removed upstream is gone', () => {
  const cat = catalog();
  apply(cat, plugin({ 'skills/old/SKILL.md': SKILL() }), META);
  const r = apply(cat, plugin({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'demo', description: 'Demo plugin.', version: '1.1.0' }) }), { ...META, tag: 'v1.1.0' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.firstPublish, false);
  assert.equal(existsSync(join(cat, 'plugins/demo/skills/old')), false);
  assert.equal(JSON.parse(read(cat, '.claude-plugin/marketplace.json')).plugins[0].version, '1.1.0');
});

test('a tag that does not match the copy version fails, and nothing changes', () => {
  const cat = catalog();
  const r = apply(cat, plugin(), { ...META, tag: 'v2.0.0' });
  assert.deepEqual(r, { ok: false, reason: 'version-mismatch', detail: 'tag v2.0.0, plugin.json 1.0.0' });
  assert.equal(existsSync(join(cat, 'plugins')), false);
});

test('a plugin name that is not a safe folder name fails', () => {
  const cat = catalog();
  const copy = plugin({ '.claude-plugin/plugin.json': JSON.stringify({ name: '../escape', version: '1.0.0' }) });
  assert.equal(apply(cat, copy, META).reason, 'name-invalid');
  assert.equal(existsSync(join(cat, 'plugins')), false);
});

test('a copy whose name is listed from another repo fails name-taken and leaves the catalog as it was', () => {
  const kept = [{ name: 'demo', source: { source: 'github', repo: 'demo/demo', ref: 'stable' } }];
  const cat = catalog(kept);
  const before = read(cat, '.claude-plugin/marketplace.json');
  const r = apply(cat, plugin(), META);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'name-taken');
  assert.equal(read(cat, '.claude-plugin/marketplace.json'), before);
  assert.equal(existsSync(join(cat, 'plugins/demo')), false);
});

test('missing receipt metadata fails before anything is written', () => {
  const cat = catalog();
  const r = apply(cat, plugin(), { ...META, commit: '' });
  assert.deepEqual(r, { ok: false, reason: 'metadata-missing', detail: 'commit' });
  assert.equal(existsSync(join(cat, 'plugins')), false);
});

test('only plugins/<name>/ and marketplace.json change in a git checkout', () => {
  const cat = catalog([{ name: 'other', source: { source: 'github', repo: 'demo/other', ref: 'stable' } }]);
  git(cat, 'init', '-q');
  git(cat, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'init', '--allow-empty');
  git(cat, 'add', '-A');
  git(cat, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  assert.equal(apply(cat, plugin(), META).ok, true);
  git(cat, 'add', '-A');
  const changed = git(cat, 'diff', '--cached', '--name-only').stdout.trim().split('\n');
  assert.ok(changed.every((p) => p === '.claude-plugin/marketplace.json' || p.startsWith('plugins/demo/')), changed.join(','));
  assert.ok(changed.includes('.claude-plugin/marketplace.json'));
});

test('removal deletes the folder and the entry, and keeps other entries', () => {
  const kept = { name: 'other', source: { source: 'github', repo: 'demo/other', ref: 'stable' } };
  const cat = catalog([kept]);
  apply(cat, plugin(), META);
  const r = remove(cat, 'demo');
  assert.deepEqual(r, { ok: true, name: 'demo', removed: true });
  assert.equal(existsSync(join(cat, 'plugins/demo')), false);
  assert.deepEqual(JSON.parse(read(cat, '.claude-plugin/marketplace.json')).plugins, [kept]);
});

test('removal of an absent folder changes nothing', () => {
  const cat = catalog();
  const before = read(cat, '.claude-plugin/marketplace.json');
  assert.deepEqual(remove(cat, 'demo'), { ok: true, name: 'demo', removed: false });
  assert.equal(read(cat, '.claude-plugin/marketplace.json'), before);
});

test('foldersFromSource finds folders by the source repo in their receipt', () => {
  const cat = catalog();
  apply(cat, plugin(), META);
  const otherCopy = plugin({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'demo-two', description: 'x', version: '1.0.0' }) });
  apply(cat, otherCopy, { ...META, sourceRepo: 'Integral-Productivity/other-claude-plugin' });
  assert.deepEqual(foldersFromSource(cat, 'Integral-Productivity/demo-claude-plugin'), ['demo']);
  assert.deepEqual(foldersFromSource(cat, 'integral-productivity/OTHER-claude-plugin'), ['demo-two']);
  assert.deepEqual(foldersFromSource(catalog(), 'Integral-Productivity/demo-claude-plugin'), []);
});

// RWF-007, decision 5: a first copy replaces the cross-repo entry of its own repo.
test('a cross-repo entry for the same source repo is replaced by the folder entry', () => {
  const other = { name: 'other', source: { source: 'github', repo: 'Integral-Productivity/other-claude-plugin', ref: 'stable' } };
  const cat = catalog([
    { name: 'demo', source: { source: 'github', repo: 'integral-productivity/demo-claude-plugin', ref: 'stable' } },
    other,
  ]);
  const r = apply(cat, plugin(), META);
  assert.equal(r.ok, true);
  assert.equal(r.replaced, true);
  const plugins = JSON.parse(read(cat, '.claude-plugin/marketplace.json')).plugins;
  assert.deepEqual(plugins.map((p) => [p.name, typeof p.source === 'string' ? p.source : p.source.source]), [
    ['other', 'github'],
    ['demo', './plugins/demo'],
  ]);
});

test('a git-subdir or url entry for the same source repo is also replaced', () => {
  for (const source of [
    { source: 'git-subdir', url: 'https://github.com/Integral-Productivity/demo-claude-plugin.git', path: 'plugins/demo', ref: 'stable' },
    { source: 'url', url: 'https://github.com/Integral-Productivity/demo-claude-plugin' },
  ]) {
    const cat = catalog([{ name: 'demo', source }]);
    const r = apply(cat, plugin(), META);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.replaced, true);
  }
});

test('a later publish over an existing folder reports replaced false', () => {
  const cat = catalog();
  apply(cat, plugin(), META);
  const r = apply(cat, plugin(), META);
  assert.equal(r.ok, true);
  assert.equal(r.replaced, false);
});

// Issue #77: the copy PR also points the catalog's deployment/expected.json row at the copy.
const EXPECTED = 'deployment/expected.json';
const expectedFile = (plugins) =>
  `${JSON.stringify({ catalogs: { internal: { repo: 'Integral-Productivity/marketplace-internal' } }, plugins }, null, 2)}\n`;
const CATALOG_META = { ...META, catalogRepo: 'Integral-Productivity/marketplace-internal' };

test('a publish updates the plugin row in deployment/expected.json to the copy', () => {
  const other = { name: 'other', catalog: 'internal', source: { repo: 'Integral-Productivity/other-claude-plugin', ref: 'stable' } };
  const row = { name: 'demo', pluginName: 'demo', catalog: 'internal', source: { repo: 'Integral-Productivity/demo-claude-plugin', sha: 'c'.repeat(40) }, sourcePublic: false };
  const cat = catalog([], { [EXPECTED]: expectedFile([other, row]) });
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.expected, 'updated');
  const plugins = JSON.parse(read(cat, EXPECTED)).plugins;
  assert.deepEqual(plugins[0], other);
  assert.deepEqual(plugins[1], {
    ...row,
    source: { repo: 'Integral-Productivity/marketplace-internal', path: 'plugins/demo', ref: 'main' },
  });
  assert.equal(read(cat, EXPECTED), expectedFile(plugins));
});

test('a row that already points at the copy is left unchanged', () => {
  const row = { name: 'demo', source: { repo: 'Integral-Productivity/marketplace-internal', path: 'plugins/demo', ref: 'main' } };
  const cat = catalog([], { [EXPECTED]: expectedFile([row]) });
  const before = read(cat, EXPECTED);
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.expected, 'unchanged');
  assert.equal(read(cat, EXPECTED), before);
});

test('a catalog without deployment/expected.json publishes unchanged and says so', () => {
  const cat = catalog();
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.ok, true);
  assert.equal(r.expected, 'no-file');
  assert.equal(existsSync(join(cat, EXPECTED)), false);
});

test('an expected.json without a row for the plugin is left as it was', () => {
  const cat = catalog([], { [EXPECTED]: expectedFile([{ name: 'other', source: { repo: 'x/y', ref: 'stable' } }]) });
  const before = read(cat, EXPECTED);
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.ok, true);
  assert.equal(r.expected, 'no-row');
  assert.equal(read(cat, EXPECTED), before);
});

test('without a catalog repo the expected.json row is not touched', () => {
  const row = { name: 'demo', source: { repo: 'Integral-Productivity/demo-claude-plugin', ref: 'stable' } };
  const cat = catalog([], { [EXPECTED]: expectedFile([row]) });
  const before = read(cat, EXPECTED);
  const r = apply(cat, plugin(), META);
  assert.equal(r.ok, true);
  assert.equal(r.expected, 'no-catalog-repo');
  assert.equal(read(cat, EXPECTED), before);
});

test('an unreadable expected.json fails the publish, and nothing changes', () => {
  const cat = catalog([], { [EXPECTED]: '{ not json' });
  const before = read(cat, '.claude-plugin/marketplace.json');
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'expected-invalid');
  assert.equal(read(cat, '.claude-plugin/marketplace.json'), before);
  assert.equal(existsSync(join(cat, 'plugins/demo')), false);
});

// The labs entry stays listed until it is removed by hand, so its row stays too;
// the copy gets its own row in this catalog (marketplace-internal #125-#128).
const twoCatalogs = (plugins) => `${JSON.stringify({
  catalogs: { internal: { repo: 'Integral-Productivity/marketplace-internal' }, labs: { repo: 'Integral-Productivity/marketplace-labs' } },
  plugins,
}, null, 2)}\n`;
const labsRow = {
  name: 'demo', pluginName: 'demo', catalog: 'labs',
  source: { repo: 'Integral-Productivity/demo-claude-plugin', ref: 'main' },
  sourcePublic: true, surfaces: ['cli'], cloudEnvironments: [],
};
const COPY_SOURCE = { repo: 'Integral-Productivity/marketplace-internal', path: 'plugins/demo', ref: 'main' };

test('a row only in another catalog is kept, and the copy gets its own row after it', () => {
  const other = { name: 'other', catalog: 'labs', source: { repo: 'x/y', ref: 'main' } };
  const cat = catalog([], { [EXPECTED]: twoCatalogs([labsRow, other]) });
  const r = apply(cat, plugin(), { ...CATALOG_META, catalogPublic: false });
  assert.equal(r.expected, 'added');
  assert.deepEqual(JSON.parse(read(cat, EXPECTED)).plugins, [
    labsRow,
    { ...labsRow, catalog: 'internal', source: COPY_SOURCE, sourcePublic: false },
    other,
  ]);
});

test('when the copy already has a row in this catalog, only that row changes', () => {
  const internalRow = { ...labsRow, catalog: 'internal', source: { repo: 'Integral-Productivity/demo-claude-plugin', ref: 'stable' }, sourcePublic: false };
  const cat = catalog([], { [EXPECTED]: twoCatalogs([labsRow, internalRow]) });
  const r = apply(cat, plugin(), CATALOG_META);
  assert.equal(r.expected, 'updated');
  assert.deepEqual(JSON.parse(read(cat, EXPECTED)).plugins, [labsRow, { ...internalRow, source: COPY_SOURCE }]);
});

test('a second publish after the row was added changes nothing', () => {
  const cat = catalog([], { [EXPECTED]: twoCatalogs([labsRow]) });
  apply(cat, plugin(), { ...CATALOG_META, catalogPublic: false });
  const before = read(cat, EXPECTED);
  assert.equal(apply(cat, plugin(), { ...CATALOG_META, catalogPublic: false }).expected, 'unchanged');
  assert.equal(read(cat, EXPECTED), before);
});

// RWF-008: with catalogFile false, a publish PR adds only plugins/<name>/ (and
// the expected.json row); the catalog sync rebuilds marketplace.json after merge.
test('with catalogFile false, apply writes the folder and receipt but leaves marketplace.json as it was', () => {
  const cat = catalog([{ name: 'demo', source: { source: 'github', repo: 'Integral-Productivity/demo-claude-plugin', ref: 'stable' } }]);
  const before = read(cat, '.claude-plugin/marketplace.json');
  const r = apply(cat, plugin(), { ...META, catalogFile: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.replaced, true);
  assert.equal(r.catalogFile, 'skipped');
  assert.equal(read(cat, '.claude-plugin/marketplace.json'), before);
  assert.ok(existsSync(join(cat, 'plugins/demo', RECEIPT)));
});

test('with catalogFile false, a folder the generator cannot list still fails catalog-invalid and is rolled back', () => {
  const cat = catalog([], { 'plugins/broken/README.md': 'no manifest\n' });
  const r = apply(cat, plugin(), { ...META, catalogFile: false });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'catalog-invalid');
  assert.equal(existsSync(join(cat, 'plugins/demo')), false);
});

test('the CLI flag --catalog-file skip maps to catalogFile false', () => {
  const cat = catalog();
  const before = read(cat, '.claude-plugin/marketplace.json');
  const copy = plugin();
  const r = spawnSync(process.execPath, [new URL('./publish.mjs', import.meta.url).pathname, 'apply', '--catalog', cat, '--copy', copy,
    '--source-repo', META.sourceRepo, '--tag', META.tag, '--commit', META.commit, '--tag-time', META.tagTime,
    '--check-version', META.checkVersion, '--catalog-file', 'skip'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).catalogFile, 'skipped');
  assert.equal(read(cat, '.claude-plugin/marketplace.json'), before);
});
