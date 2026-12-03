import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stale, write } from './catalog.mjs';
import { mergeCatalogs } from './merge-driver.mjs';
import { tmp, tree } from './test-fixtures.mjs';

const DRIVER = fileURLToPath(new URL('./merge-driver.mjs', import.meta.url));

const folder = (name, version = '1.0.0') => ({ name, source: `./plugins/${name}`, description: `${name} plugin.`, version });
const github = (name) => ({ name, source: { source: 'github', repo: `demo/${name}`, ref: 'stable' } });
const cat = (plugins, extra = {}) => ({ name: 'demo-catalog', owner: { name: 'Demo' }, ...extra, plugins });

test('Given two branches that add entries sorting next to each other, the merge keeps both, sorted', () => {
  const base = cat([folder('alpha'), folder('zeta')]);
  const ours = cat([folder('alpha'), folder('beta'), folder('zeta')]);
  const theirs = cat([folder('alpha'), folder('gamma'), folder('zeta')]);
  const { manifest, conflicts } = mergeCatalogs(base, ours, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(manifest.plugins.map((p) => p.name), ['alpha', 'beta', 'gamma', 'zeta']);
});

test('a version bump on one side and a new entry on the other both survive', () => {
  const base = cat([folder('alpha'), folder('zeta')]);
  const ours = cat([folder('alpha', '1.1.0'), folder('zeta')]);
  const theirs = cat([folder('alpha'), folder('beta'), folder('zeta')]);
  const { manifest, conflicts } = mergeCatalogs(base, ours, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(manifest.plugins, [folder('alpha', '1.1.0'), folder('beta'), folder('zeta')]);
});

test('an entry removed on one side and untouched on the other is removed', () => {
  const base = cat([folder('alpha'), folder('beta')]);
  const ours = cat([folder('alpha')]);
  const theirs = cat([folder('alpha'), folder('beta'), folder('gamma')]);
  const { manifest, conflicts } = mergeCatalogs(base, ours, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(manifest.plugins.map((p) => p.name), ['alpha', 'gamma']);
});

test('the same entry added identically on both sides appears once', () => {
  const base = cat([]);
  const both = cat([folder('beta')]);
  const { manifest, conflicts } = mergeCatalogs(base, both, both);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(manifest.plugins, [folder('beta')]);
});

test('the same entry changed differently on both sides is a conflict', () => {
  const base = cat([folder('alpha')]);
  const ours = cat([folder('alpha', '1.1.0')]);
  const theirs = cat([folder('alpha', '1.2.0')]);
  const { conflicts } = mergeCatalogs(base, ours, theirs);
  assert.deepEqual(conflicts, ['plugins: alpha']);
});

test('entries with other sources keep their order, before the folder entries', () => {
  const base = cat([github('other'), folder('alpha')]);
  const ours = cat([github('other'), github('third'), folder('alpha')]);
  const theirs = cat([github('other'), folder('alpha'), folder('beta')]);
  const { manifest, conflicts } = mergeCatalogs(base, ours, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(manifest.plugins.map((p) => p.name), ['other', 'third', 'alpha', 'beta']);
});

test('a top-level key changed on one side is taken; changed differently on both is a conflict', () => {
  const base = cat([], { description: 'a' });
  assert.equal(mergeCatalogs(base, cat([], { description: 'b' }), base).manifest.description, 'b');
  const { conflicts } = mergeCatalogs(base, cat([], { description: 'b' }), cat([], { description: 'c' }));
  assert.deepEqual(conflicts, ['description']);
});

test('the CLI writes the merged file to the ours path and exits 0', () => {
  const dir = tmp('merge-driver-');
  const [o, a, b] = ['base', 'ours', 'theirs'].map((n) => join(dir, n));
  writeFileSync(o, JSON.stringify(cat([folder('alpha')])));
  writeFileSync(a, JSON.stringify(cat([folder('alpha'), folder('beta')])));
  writeFileSync(b, JSON.stringify(cat([folder('alpha'), folder('gamma')])));
  const r = spawnSync(process.execPath, [DRIVER, o, a, b, '.claude-plugin/marketplace.json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const merged = readFileSync(a, 'utf8');
  assert.ok(merged.endsWith('}\n'));
  assert.deepEqual(JSON.parse(merged).plugins.map((p) => p.name), ['alpha', 'beta', 'gamma']);
});

test('the CLI exits 1 and leaves ours untouched on a conflict or unreadable JSON', () => {
  const dir = tmp('merge-driver-');
  const [o, a, b] = ['base', 'ours', 'theirs'].map((n) => join(dir, n));
  writeFileSync(o, JSON.stringify(cat([folder('alpha')])));
  writeFileSync(a, '{not json');
  writeFileSync(b, JSON.stringify(cat([folder('alpha')])));
  const r = spawnSync(process.execPath, [DRIVER, o, a, b, 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(readFileSync(a, 'utf8'), '{not json');
});

// End to end with real git: the acceptance case from issue #84 (part of #82).
test('Given two publish branches adding adjacent plugins, When both merge with the driver configured, Then no manual edit is needed', () => {
  const manifest = (name) => JSON.stringify({ name, version: '1.0.0', description: `${name} plugin.` });
  const dir = tree({
    '.claude-plugin/marketplace.json': JSON.stringify(cat([])),
    'plugins/alpha/.claude-plugin/plugin.json': manifest('alpha'),
    'plugins/zeta/.claude-plugin/plugin.json': manifest('zeta'),
    '.gitattributes': '.claude-plugin/marketplace.json merge=catalog\n',
  });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'merge.catalog.name', 'Catalog marketplace.json merge driver');
  git('config', 'merge.catalog.driver', `"${process.execPath}" "${DRIVER}" %O %A %B %P`);
  write(dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  for (const name of ['beta', 'gamma']) {
    git('checkout', '-q', '-b', `publish/${name}`, 'main');
    mkdirSync(join(dir, 'plugins', name, '.claude-plugin'), { recursive: true });
    writeFileSync(join(dir, 'plugins', name, '.claude-plugin', 'plugin.json'), manifest(name));
    write(dir);
    git('add', '-A');
    git('commit', '-q', '-m', `publish ${name}`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge beta', 'publish/beta');
  // publish/gamma was cut from the old main: its marketplace.json hunk sits next to beta's.
  git('merge', '-q', '--no-ff', '-m', 'merge gamma', 'publish/gamma');
  assert.equal(stale(dir), false, 'marketplace.json matches plugins/ after both merges');
  const names = JSON.parse(readFileSync(join(dir, '.claude-plugin/marketplace.json'), 'utf8')).plugins.map((p) => p.name);
  assert.deepEqual(names, ['alpha', 'beta', 'gamma', 'zeta']);
});

test('Without the driver, the same two merges conflict (guards the test above)', () => {
  const manifest = (name) => JSON.stringify({ name, version: '1.0.0', description: `${name} plugin.` });
  const dir = tree({
    '.claude-plugin/marketplace.json': JSON.stringify(cat([])),
    'plugins/alpha/.claude-plugin/plugin.json': manifest('alpha'),
    'plugins/zeta/.claude-plugin/plugin.json': manifest('zeta'),
  });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  write(dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  for (const name of ['beta', 'gamma']) {
    git('checkout', '-q', '-b', `publish/${name}`, 'main');
    mkdirSync(join(dir, 'plugins', name, '.claude-plugin'), { recursive: true });
    writeFileSync(join(dir, 'plugins', name, '.claude-plugin', 'plugin.json'), manifest(name));
    write(dir);
    git('add', '-A');
    git('commit', '-q', '-m', `publish ${name}`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge beta', 'publish/beta');
  assert.throws(() => git('merge', '-q', '--no-ff', '-m', 'merge gamma', 'publish/gamma'));
});
