// Unit tests for check-lockfile.mjs. Run: node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkLockfile, isExactSpec } from './check-lockfile.mjs';

const script = fileURLToPath(new URL('./check-lockfile.mjs', import.meta.url));
const INTEG = 'sha512-' + 'A'.repeat(86) + '==';
const ok = (extra = {}) => ({
  resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz',
  integrity: INTEG,
  ...extra,
});
const lock = (pkgs, root = { dependencies: { x: '1.0.0' } }) => ({
  lockfileVersion: 3,
  packages: { '': root, ...pkgs },
});

test('a valid lockfile passes', () => {
  assert.deepEqual(checkLockfile(lock({ 'node_modules/x': ok() })), []);
});

test('a git+ source fails', () => {
  const p = checkLockfile(lock({ 'node_modules/x': ok({ resolved: 'git+ssh://git@github.com/a/b.git#abc' }) }));
  assert.equal(p.length, 1);
  assert.match(p[0], /resolved/);
});

for (const bad of [
  'file:../x',
  'http://registry.npmjs.org/x/-/x-1.tgz',
  'https://evil.example/x.tgz',
  'https://registry.npmjs.org.evil.example/x.tgz',
]) {
  test(`source ${bad} fails`, () => {
    assert.equal(checkLockfile(lock({ 'node_modules/x': ok({ resolved: bad }) })).length, 1);
  });
}

test('a missing integrity or a sha1 fails', () => {
  assert.equal(checkLockfile(lock({ 'node_modules/x': ok({ integrity: undefined }) })).length, 1);
  assert.equal(
    checkLockfile(lock({ 'node_modules/x': ok({ integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=' }) })).length,
    1,
  );
});

test('a package without resolved, or a link, fails', () => {
  assert.ok(checkLockfile(lock({ 'node_modules/x': { integrity: INTEG } })).length >= 1);
  assert.ok(checkLockfile(lock({ 'node_modules/x': { link: true, resolved: '../x' } })).length >= 1);
});

test('a root dependency pointing at git, a URL or a file fails', () => {
  for (const spec of [
    'github:a/b',
    'a/b',
    'git+https://github.com/a/b.git',
    'https://example.com/x.tgz',
    'file:../x',
  ]) {
    assert.equal(checkLockfile(lock({ 'node_modules/x': ok() }, { dependencies: { x: spec } })).length, 1, spec);
  }
  assert.deepEqual(
    checkLockfile(
      lock({ 'node_modules/x': ok() }, { dependencies: { x: '^1.2.3' }, devDependencies: { y: 'npm:z@1.0.0' } }),
    ),
    [],
  );
});

test('an npm: alias pointing at git, a URL or a file fails (a valid alias range passes)', () => {
  for (const spec of [
    'npm:z@github:a/b',
    'npm:z@git+https://github.com/a/b.git',
    'npm:@s/z@https://example.com/x.tgz',
    'npm:z@file:../z',
    'npm:npm:z@a/b',
  ]) {
    assert.equal(checkLockfile(lock({ 'node_modules/x': ok() }, { dependencies: { x: spec } })).length, 1, spec);
  }
  for (const spec of ['npm:z@1.0.0', 'npm:@s/z@^2.0.0', 'npm:z']) {
    assert.deepEqual(checkLockfile(lock({ 'node_modules/x': ok() }, { dependencies: { x: spec } })), [], spec);
  }
});

test('package.json overrides pointing at git, a URL, a file or an alias target fail (nested ones too)', () => {
  const l = lock({ 'node_modules/x': ok() });
  assert.deepEqual(
    checkLockfile(l, { overrides: { y: '1.2.3', z: { '.': '^2.0.0', w: '$x' }, a: 'npm:b@1.0.0' } }),
    [],
  );
  assert.equal(checkLockfile(l, { overrides: { y: 'github:a/b' } }).length, 1);
  assert.equal(checkLockfile(l, { overrides: { y: { '.': '1.0.0', z: 'https://example.com/z.tgz' } } }).length, 1);
  assert.equal(checkLockfile(l, { overrides: { y: 'npm:b@file:../b' } }).length, 1);
  assert.deepEqual(checkLockfile(l, {}), []);
});

test('a lockfile without packages fails', () => {
  assert.equal(checkLockfile({ lockfileVersion: 1 }).length, 1);
});

test('CLI: exits 1 on a failing lockfile and 0 on a valid one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lockcheck-'));
  try {
    const good = join(dir, 'good.json');
    const bad = join(dir, 'bad.json');
    writeFileSync(good, JSON.stringify(lock({ 'node_modules/x': ok() })));
    writeFileSync(
      bad,
      JSON.stringify(lock({ 'node_modules/x': ok({ resolved: 'git+ssh://git@github.com/a/b.git' }) })),
    );
    assert.equal(spawnSync('node', [script, good]).status, 0);
    const r = spawnSync('node', [script, bad]);
    assert.equal(r.status, 1);
    assert.match(r.stderr.toString(), /NG/);
    assert.equal(spawnSync('node', [script, join(dir, 'none.json')]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('package.json dependencies fail unless they pin an exact version', () => {
  const good = lock({ 'node_modules/x': ok() });
  assert.deepEqual(checkLockfile(good, { dependencies: { x: '1.2.3' }, devDependencies: { y: '4.5.6-beta.1' } }), []);
  for (const spec of [
    '^1.2.3',
    '~1.2.3',
    '>=1.2.3',
    '1.x',
    '1',
    '*',
    'latest',
    '1.2.3 - 2.0.0',
    '1.2.3 || 2.0.0',
    'npm:x@^1.2.3',
  ]) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      assert.equal(checkLockfile(good, { [field]: { x: spec } }).length, 1, `${field} ${spec}`);
    }
  }
  assert.deepEqual(checkLockfile(good, { dependencies: { x: 'npm:y@1.2.3' } }), []);
  // peerDependencies are exempt: the consumer decides the range
  assert.deepEqual(checkLockfile(good, { peerDependencies: { react: '^19.0.0' } }), []);
});

test('isExactSpec', () => {
  assert.equal(isExactSpec('10.14.0'), true);
  assert.equal(isExactSpec('1.0.0-rc.1'), true);
  assert.equal(isExactSpec('npm:y@1.2.3'), true);
  assert.equal(isExactSpec('^1.0.0'), false);
  assert.equal(isExactSpec('npm:y'), false);
});

test("every dependency in this checkout's package.json is pinned", () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lockJson = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkLockfile(lockJson, pkg), []);
});
