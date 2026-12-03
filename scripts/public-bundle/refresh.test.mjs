import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_PATH, render, stale } from './catalog.mjs';
import { refresh } from './refresh.mjs';

const CLI = fileURLToPath(new URL('./refresh.mjs', import.meta.url));

// A bare "origin" repo plus a working clone, so the script sees origin/main and
// origin/<branch> the way the workflow's checkout does.
function setup(plugins = [], files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'refresh-'));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const run = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  run(root, 'init', '-q', '--bare', '-b', 'main', origin);
  run(root, 'clone', '-q', origin, work);
  const git = (...args) => run(work, ...args);
  git('config', 'user.email', 'demo@example.invalid');
  git('config', 'user.name', 'demo');
  git('checkout', '-q', '-b', 'main');
  writeCatalog(work, plugins);
  for (const [path, content] of Object.entries(files)) put(work, path, content);
  git('add', '-A');
  git('commit', '-q', '-m', 'catalog');
  git('push', '-q', 'origin', 'main');
  return { work, git };
}

function put(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function writeCatalog(dir, plugins) {
  put(dir, CATALOG_PATH, render({ name: 'demo-catalog', owner: { name: 'Demo' }, plugins }));
}

const folder = (name) => ({ name, source: `./plugins/${name}`, description: `${name} plugin.`, version: '1.0.0' });
const crossRepo = (name) => ({ name, source: { source: 'github', repo: `Demo-Org/${name}-plugin` }, description: `${name} cross-repo.` });

// What publish.mjs apply does on a branch: add the folder, drop a same-name
// cross-repo entry, regenerate the catalog.
function publishBranch(ctx, branch, name, extra = {}) {
  const { work, git } = ctx;
  git('checkout', '-q', '-b', branch, 'origin/main');
  put(work, `plugins/${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, description: `${name} plugin.`, version: '1.0.0' }));
  put(work, `plugins/${name}/README.md`, `# ${name}\n`);
  const current = JSON.parse(readFileSync(join(work, CATALOG_PATH), 'utf8'));
  const plugins = current.plugins.filter((e) => e.name !== name);
  const folders = [...plugins.filter((e) => typeof e.source === 'string'), folder(name)].sort((a, b) => a.name.localeCompare(b.name));
  writeCatalog(work, [...plugins.filter((e) => typeof e.source !== 'string'), ...folders]);
  for (const [path, content] of Object.entries(extra)) put(work, path, content);
  git('add', '-A');
  git('commit', '-q', '-m', `publish ${name}`);
  git('push', '-q', 'origin', branch);
  git('checkout', '-q', 'main');
}

// Merge a branch into main on the origin, as merging its pull request would.
function mergeToMain(ctx, branch) {
  const { git } = ctx;
  git('checkout', '-q', 'main');
  git('fetch', '-q', 'origin');
  git('reset', '-q', '--hard', 'origin/main');
  git('merge', '-q', '--no-ff', '--no-edit', `origin/${branch}`);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
}

const head = (ctx, ref) => ctx.git('rev-parse', ref);
const clean = (ctx) => ctx.git('status', '--porcelain') === '';

test('adjacent first publishes: the second is rebuilt and lists both', () => {
  const ctx = setup([folder('zeta')], { 'plugins/zeta/.claude-plugin/plugin.json': JSON.stringify({ name: 'zeta', description: 'zeta plugin.', version: '1.0.0' }) });
  publishBranch(ctx, 'publish/alpha-two-v1.0.0', 'alpha-two');
  publishBranch(ctx, 'publish/alpha-three-v1.0.0', 'alpha-three');
  mergeToMain(ctx, 'publish/alpha-two-v1.0.0');
  const before = head(ctx, 'origin/publish/alpha-three-v1.0.0');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-three-v1.0.0', base: 'main' });

  assert.equal(r.result, 'rebuilt');
  assert.ok(clean(ctx));
  assert.equal(stale(ctx.work), false);
  const names = JSON.parse(readFileSync(join(ctx.work, CATALOG_PATH), 'utf8')).plugins.map((e) => e.name);
  assert.deepEqual(names, ['alpha-three', 'alpha-two', 'zeta']);
  ctx.git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');
  ctx.git('merge-base', '--is-ancestor', before, 'HEAD');
  // The reviewed plugin files are byte-identical to the branch before the merge.
  assert.equal(ctx.git('diff', before, 'HEAD', '--', 'plugins/alpha-three'), '');
});

test('both branches replace their own cross-repo entry: rebuilt without the replaced entries', () => {
  const ctx = setup([crossRepo('alpha-three'), crossRepo('alpha-two')]);
  publishBranch(ctx, 'publish/alpha-two-v1.0.0', 'alpha-two');
  publishBranch(ctx, 'publish/alpha-three-v1.0.0', 'alpha-three');
  mergeToMain(ctx, 'publish/alpha-two-v1.0.0');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-three-v1.0.0', base: 'main' });

  assert.equal(r.result, 'rebuilt');
  assert.equal(stale(ctx.work), false);
  const plugins = JSON.parse(readFileSync(join(ctx.work, CATALOG_PATH), 'utf8')).plugins;
  assert.deepEqual(plugins, [folder('alpha-three'), folder('alpha-two')]);
});

test('no overlap with main: merged', () => {
  const ctx = setup([], { 'docs/notes.md': 'one\n' });
  publishBranch(ctx, 'publish/alpha-v1.0.0', 'alpha');
  ctx.git('checkout', '-q', 'main');
  put(ctx.work, 'docs/notes.md', 'two\n');
  ctx.git('commit', '-q', '-am', 'notes');
  ctx.git('push', '-q', 'origin', 'main');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-v1.0.0', base: 'main' });

  assert.equal(r.result, 'merged');
  assert.ok(clean(ctx));
  ctx.git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');
});

test('branch already contains main: up-to-date, no commit', () => {
  const ctx = setup([]);
  publishBranch(ctx, 'publish/alpha-v1.0.0', 'alpha');
  const before = head(ctx, 'origin/publish/alpha-v1.0.0');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-v1.0.0', base: 'main' });

  assert.equal(r.result, 'up-to-date');
  assert.equal(head(ctx, 'HEAD'), before);
});

test('expected.json also conflicts: conflict lists both paths, branch untouched', () => {
  const ctx = setup([], { 'deployment/expected.json': '{"rows":[]}\n' });
  publishBranch(ctx, 'publish/alpha-two-v1.0.0', 'alpha-two', { 'deployment/expected.json': '{"rows":["alpha-two"]}\n' });
  publishBranch(ctx, 'publish/alpha-three-v1.0.0', 'alpha-three', { 'deployment/expected.json': '{"rows":["alpha-three"]}\n' });
  mergeToMain(ctx, 'publish/alpha-two-v1.0.0');
  const before = head(ctx, 'origin/publish/alpha-three-v1.0.0');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-three-v1.0.0', base: 'main' });

  assert.equal(r.result, 'conflict');
  assert.deepEqual(r.paths, ['.claude-plugin/marketplace.json', 'deployment/expected.json']);
  assert.equal(head(ctx, 'HEAD'), before);
  assert.ok(clean(ctx));
});

test('conflict in a plugin file only: conflict, branch untouched', () => {
  const ctx = setup([folder('alpha')], {
    'plugins/alpha/.claude-plugin/plugin.json': JSON.stringify({ name: 'alpha', description: 'alpha plugin.', version: '1.0.0' }),
    'plugins/alpha/README.md': '# alpha\n',
  });
  ctx.git('checkout', '-q', '-b', 'publish/alpha-v1.0.0', 'origin/main');
  put(ctx.work, 'plugins/alpha/README.md', '# alpha, branch\n');
  ctx.git('commit', '-q', '-am', 'branch readme');
  ctx.git('push', '-q', 'origin', 'publish/alpha-v1.0.0');
  ctx.git('checkout', '-q', 'main');
  put(ctx.work, 'plugins/alpha/README.md', '# alpha, main\n');
  ctx.git('commit', '-q', '-am', 'main readme');
  ctx.git('push', '-q', 'origin', 'main');
  const before = head(ctx, 'origin/publish/alpha-v1.0.0');

  const r = refresh({ dir: ctx.work, branch: 'publish/alpha-v1.0.0', base: 'main' });

  assert.equal(r.result, 'conflict');
  assert.deepEqual(r.paths, ['plugins/alpha/README.md']);
  assert.equal(head(ctx, 'HEAD'), before);
  assert.ok(clean(ctx));
});

test('CLI prints one JSON object and exits 0 on a refresh', () => {
  const ctx = setup([]);
  publishBranch(ctx, 'publish/alpha-v1.0.0', 'alpha');
  const r = spawnSync(process.execPath, [CLI, '--dir', ctx.work, '--branch', 'publish/alpha-v1.0.0', '--base', 'main'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).result, 'up-to-date');
});

test('CLI without arguments exits 2 with usage', () => {
  const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
