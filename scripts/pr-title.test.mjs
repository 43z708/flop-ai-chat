// Reads the regular expression in .github/workflows/pr-title.yml and applies it to example titles that should pass and fail.
// Also checks that Dependabot titles (commit-message in dependabot.yml: prefix build + include scope) pass.
// Run: node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const yml = readFileSync(new URL('../.github/workflows/pr-title.yml', import.meta.url), 'utf8');
const re = new RegExp(/re='(.+)'/.exec(yml)[1]);
const maxLen = Number(/-le (\d+)/.exec(yml)[1]);
const ok = (t) => t.length <= maxLen && re.test(t);

test('Conventional Commits titles pass', () => {
  for (const t of ['feat(chat): add x', 'fix: y', 'refactor(chat)!: z', 'docs: update conventions', 'ci: run lint']) {
    assert.ok(ok(t), t);
  }
});

test('Dependabot titles pass (build + scope deps / deps-dev)', () => {
  for (const t of [
    'build(deps): bump actions/checkout from 4.1.0 to 4.2.0',
    'build(deps-dev): bump typescript-eslint from 8.72.2 to 8.73.0',
    'build(deps-dev): bump @playwright/test from 1.65.0 to 1.66.0',
    'build(deps): bump @assistant-ui/react-markdown from 0.12.10 to 0.12.11 in /',
  ]) {
    assert.ok(ok(t), t);
  }
});

test('malformed titles fail', () => {
  for (const t of [
    'Update stuff',
    'feat(Chat): a',
    'feat: ',
    'feat:no space',
    'wip: x',
    'Bump foo from 1 to 2',
    `fix: ${'x'.repeat(100)}`,
  ]) {
    assert.ok(!ok(t), t);
  }
});

test('dependabot.yml has commit-message for both npm and github-actions', () => {
  const dep = readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.equal((dep.match(/commit-message:\n\s+prefix: build\n\s+include: scope/g) ?? []).length, 2);
});
