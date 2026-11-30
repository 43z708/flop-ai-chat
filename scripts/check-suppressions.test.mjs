// Unit tests for check-suppressions.mjs. Check that loopholes in suppression comments are closed from outside ESLint.
// Run: node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource, checkTree } from './check-suppressions.mjs';

const problems = (text, file = 'src/x.ts', allowed = []) => checkSource(file, text, allowed);

test('ordinary comments and a disable with a reason pass', () => {
  assert.deepEqual(problems('// the global state\n// eslint is a linter\nconst a = 1;'), []);
  assert.deepEqual(
    problems('// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture\nconst a = 1;'),
    [],
  );
  assert.deepEqual(
    problems('/* eslint-disable react-hooks/set-state-in-effect -- why */\nx;\n/* eslint-enable */'),
    [],
  );
  assert.deepEqual(problems('{/* eslint-disable @typescript-eslint/no-deprecated -- renamed */}'), []);
  assert.deepEqual(problems('const url = "https://example.com/a//b";'), []);
});

test('configuration comments are banned outright (including a blanket off at the top of a file)', () => {
  assert.equal(
    problems('/* eslint no-console: "off", local/disable-needs-reason: "off" */\nconsole.log(1);').length,
    1,
  );
  assert.equal(problems('/*eslint no-console: 0*/').length, 1);
  assert.equal(problems('/* eslint-env node */').length, 1);
  assert.equal(problems('/* global foo */').length, 1);
  assert.equal(problems('/* globals foo, bar */').length, 1);
  assert.equal(problems('/* exported foo */').length, 1);
  assert.equal(problems('<div></div>\n<!-- eslint-env node -->').length, 1);
});

test('a disable without a rule name or a reason fails (including forms ESLint itself would suppress)', () => {
  assert.equal(problems('/* eslint-disable */\nconsole.log(1);').length, 1);
  assert.equal(problems('/* eslint-disable -- because */').length, 1);
  assert.equal(problems('const a = 1; // eslint-disable-line -- reason').length, 1);
  assert.equal(problems('// eslint-disable-next-line -- reason\nx;').length, 1);
  assert.equal(problems('// eslint-disable-next-line\nx;').length, 1);
  assert.equal(problems('// eslint-disable-next-line no-console\nx;').length, 2);
  assert.equal(problems('<!-- eslint-disable -->').length, 1);
});

test('a directive hidden after a /* inside a string is not missed', () => {
  assert.equal(problems("const a = '/*'; /* eslint-disable */ console.log(1); const b = '*/';").length, 1);
  assert.equal(problems("const a = '/*';\n/* eslint no-console: off */\nconst b = '*/';").length, 1);
});

test('a disable of a safety-promise rule fails unless allow-listed', () => {
  for (const rule of [
    'no-console',
    'no-eval',
    'no-implied-eval',
    'no-new-func',
    'no-script-url',
    'no-restricted-globals',
    'no-restricted-syntax',
    'no-restricted-properties',
    'no-restricted-imports',
    '@typescript-eslint/no-restricted-imports',
    '@typescript-eslint/no-implied-eval',
    'local/layers',
    'local/disable-needs-reason',
    'astro/no-set-html-directive',
  ]) {
    assert.equal(problems(`// eslint-disable-next-line ${rule} -- reason\nx;`).length, 1, rule);
  }
  // Fails if even one of several rules is a safety rule
  assert.equal(problems('// eslint-disable-next-line no-undef, no-console -- reason\nx;').length, 1);
  assert.equal(problems('/* eslint-disable no-console -- reason */').length, 1);
});

test('an entry in the allow list (file and rule pair, with a reason) passes', () => {
  const allowed = [{ file: 'src/a.ts', rule: 'no-console', reason: 'fixture' }];
  assert.deepEqual(problems('// eslint-disable-next-line no-console -- r\nx;', 'src/a.ts', allowed), []);
  assert.equal(problems('// eslint-disable-next-line no-console -- r\nx;', 'src/b.ts', allowed).length, 1);
  assert.equal(problems('// eslint-disable-next-line no-eval -- r\nx;', 'src/a.ts', allowed).length, 1);
  // An allow entry without a reason does not count
  assert.equal(
    problems('// eslint-disable-next-line no-console -- r\nx;', 'src/a.ts', [
      { file: 'src/a.ts', rule: 'no-console', reason: '' },
    ]).length,
    1,
  );
});

test('scans the src, public, e2e and tests trees; this checkout passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supp-'));
  try {
    for (const d of ['src/lib', 'public', 'e2e', 'tests']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'src/lib/ok.ts'), '// eslint-disable-next-line no-undef -- ok\nx;\n');
    assert.deepEqual(checkTree(dir), []);
    writeFileSync(join(dir, 'src/lib/bad.js'), '/* eslint-disable */\n');
    writeFileSync(join(dir, 'public/bad.js'), '/* eslint-env node */\n');
    writeFileSync(join(dir, 'e2e/bad.ts'), '// eslint-disable-next-line no-console -- r\n');
    writeFileSync(join(dir, 'tests/bad.ts'), '/* global x */\n');
    assert.equal(checkTree(dir).length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(checkTree(new URL('..', import.meta.url).pathname), []);
});
