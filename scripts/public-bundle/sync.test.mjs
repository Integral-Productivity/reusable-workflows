import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stale } from './catalog.mjs';
import { sync } from './sync.mjs';
import { tmp, tree } from './test-fixtures.mjs';

// RWF-008: after a publish pull request merges with only plugins/<name>/, the
// sync job rebuilds marketplace.json on main and pushes one commit.
const manifest = (name) => JSON.stringify({ name, version: '1.0.0', description: `${name} plugin.` });
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const identity = (dir) => {
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'commit.gpgsign', 'false');
};

// A bare origin whose main lists alpha, plus a clone of it.
function setup() {
  const seed = tree({
    '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'demo-catalog', owner: { name: 'Demo' }, plugins: [{ name: 'alpha', source: './plugins/alpha', description: 'alpha plugin.', version: '1.0.0' }] }, null, 2)}\n`,
    'plugins/alpha/.claude-plugin/plugin.json': manifest('alpha'),
  });
  git(seed, 'init', '-q', '-b', 'main');
  identity(seed);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  const origin = join(tmp('sync-origin-'), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', seed, origin]);
  const clone = (label) => {
    const dir = join(tmp(`sync-${label}-`), 'c');
    execFileSync('git', ['clone', '-q', origin, dir]);
    identity(dir);
    return dir;
  };
  return { origin, clone };
}

// Merges a publish PR the RWF-008 way: the folder only, no marketplace.json.
function addFolder(dir, name) {
  mkdirSync(join(dir, 'plugins', name, '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, 'plugins', name, '.claude-plugin', 'plugin.json'), manifest(name));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `publish ${name}`);
  git(dir, 'push', '-q', 'origin', 'HEAD:main');
}

test('Given a merged publish PR without marketplace.json, When the sync runs, Then main gets one commit that lists the folder', () => {
  const { clone } = setup();
  addFolder(clone('pr'), 'beta');
  const ci = clone('ci');
  const r = sync(ci);
  assert.deepEqual({ ok: r.ok, changed: r.changed, attempts: r.attempts }, { ok: true, changed: true, attempts: 1 });
  const fresh = clone('check');
  assert.equal(stale(fresh), false);
  assert.match(git(fresh, 'log', '-1', '--format=%s'), /^chore\(catalog\): sync marketplace\.json/);
});

test('When marketplace.json already matches, the sync pushes nothing', () => {
  const { clone } = setup();
  const ci = clone('ci');
  const head = git(ci, 'rev-parse', 'HEAD');
  const r = sync(ci);
  assert.deepEqual({ ok: r.ok, changed: r.changed }, { ok: true, changed: false });
  assert.equal(git(ci, 'rev-parse', 'HEAD'), head);
});

test('When main moves during the sync, it rebuilds on the new main and retries', () => {
  const { clone } = setup();
  addFolder(clone('pr1'), 'beta');
  const ci = clone('ci');
  const racer = clone('pr2');
  let raced = false;
  const r = sync(ci, {
    beforePush: () => {
      if (raced) return;
      raced = true;
      addFolder(racer, 'gamma');
    },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.attempts, 2);
  const fresh = clone('check');
  assert.equal(stale(fresh), false);
  const names = JSON.parse(readFileSync(join(fresh, '.claude-plugin/marketplace.json'), 'utf8')).plugins.map((p) => p.name);
  assert.deepEqual(names, ['alpha', 'beta', 'gamma']);
});

test('When the generator rejects a folder, the sync fails and pushes nothing', () => {
  const { clone } = setup();
  const pr = clone('pr');
  mkdirSync(join(pr, 'plugins', 'broken'), { recursive: true });
  writeFileSync(join(pr, 'plugins', 'broken', 'README.md'), 'x\n');
  git(pr, 'add', '-A');
  git(pr, 'commit', '-q', '-m', 'broken');
  git(pr, 'push', '-q', 'origin', 'HEAD:main');
  const ci = clone('ci');
  const head = git(ci, 'rev-parse', 'HEAD');
  const r = sync(ci);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'catalog-invalid');
  assert.equal(git(ci, 'rev-parse', 'HEAD'), head);
});
