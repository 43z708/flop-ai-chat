// Unit tests for check-language.mjs: the loopholes that let Japanese into comments, titles and summaries stay closed.
// Run: node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkText, checkTree, commentText, listFiles } from './check-language.mjs';

const bad = (file, text) => checkText(file, text);

test('English text passes, and Japanese in test data (not a title or comment) is allowed', () => {
  assert.deepEqual(bad('src/a.ts', '// plain comment\nconst x = 1;\n'), []);
  assert.deepEqual(bad('tests/a.test.ts', "it('works', () => {\n  expect(t).toBe('こんにちは');\n});\n"), []);
});

test('Japanese in a source comment or text is reported', () => {
  assert.equal(bad('src/a.ts', '// 日本語のコメント\n').length, 1);
  assert.equal(bad('docs/a.md', '日本語の文\n').length, 1);
});

test('a test title is checked on the same line and on the next line after a line break', () => {
  assert.equal(bad('tests/a.test.ts', "it('日本語のタイトル', () => {});\n").length, 1);
  assert.equal(bad('tests/a.test.ts', "it(\n  '日本語のタイトル',\n  () => {},\n);\n").length, 1);
  assert.equal(bad('tests/a.test.ts', 'describe(\n  `日本語`,\n  () => {},\n);\n').length, 1);
  // An English title with Japanese data on the next line is fine
  assert.deepEqual(
    bad('tests/a.test.ts', "it(\n  'english title',\n  () => {\n    expect(x).toBe('日本語');\n  },\n);\n"),
    [],
  );
});

test('a trailing comment is checked even when the line has quotes before or inside it', () => {
  assert.equal(bad('tests/a.test.ts', "expect(a).toBe('x'); // 日本語 'quoted'\n").length, 1);
  assert.equal(bad('tests/a.test.ts', 'foo("a"); // コメント "b"\n').length, 1);
  // `//` inside a string is not a comment
  assert.deepEqual(bad('tests/a.test.ts', "const u = 'https://例.jp/日本語';\n"), []);
});

test('block comment lines are checked even when they do not start with an asterisk', () => {
  assert.equal(bad('tests/a.test.ts', '/*\n  日本語の説明\n*/\nconst x = 1;\n').length, 1);
  assert.equal(bad('tests/a.test.ts', '/* start\n   日本語 */\n').length, 1);
  // After the comment ends, Japanese data is allowed again
  assert.deepEqual(bad('tests/a.test.ts', "/* english\n */\nconst s = 'こんにちは';\n"), []);
  const st = { inBlock: false, quote: null };
  assert.equal(commentText('/* open', st), ' open ');
  assert.equal(st.inBlock, true);
});

test('a Japanese summary is allowed only in the listed files, and only until the next heading of the same or a higher level', () => {
  const doc =
    '# Title\n\nEnglish.\n\n## 日本語の要約\n\n- 要約です\n\n### 小見出し\n\n- まだ要約\n\n## Next section\n\n日本語がここにある\n';
  const found = checkText('CONTRIBUTING.md', doc);
  assert.equal(found.length, 1);
  assert.match(found[0], /CONTRIBUTING\.md:15:/);
  // A file that is not listed gets no exemption at all
  assert.ok(checkText('docs/other.md', doc).length >= 3);
});

test('a summary at the end of the file runs to the end', () => {
  assert.deepEqual(checkText('docs/conventions.md', '# T\n\n## 要約（日本語）\n\n- 日本語\n- もう一つ\n'), []);
});

test('the skill files may keep Japanese only on the trigger-word lines', () => {
  const skill =
    '---\nname: i18n-sync\ndescription: Use for "文言を変えて"\n---\n\n日本語の本文\n- ja: polite です・ます style\n';
  const found = checkText('.claude/skills/i18n-sync/SKILL.md', skill);
  assert.equal(found.length, 1);
  assert.match(found[0], /:6:/);
  const other = '---\ndescription: 更新ある？\n---\nJapanese 説明 in the body\n';
  assert.equal(checkText('.claude/skills/flop-upstream-check/SKILL.md', other).length, 1);
});

test('listFiles uses the tracked files, and walks the directory when git is not available', () => {
  const calls = [];
  const tracked = listFiles('.', (cmd, args) => {
    calls.push([cmd, ...args]);
    return 'a.ts\0b.ts\0';
  });
  assert.deepEqual(tracked, ['a.ts', 'b.ts']);
  assert.deepEqual(calls[0].slice(0, 3), ['git', 'ls-files', '-z']);
  assert.ok(calls[0].includes('--cached'));
  assert.ok(!calls[0].includes('--others'));

  const root = mkdtempSync(join(tmpdir(), 'lang-'));
  try {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'src', 'a.ts'), '// 日本語\n');
    writeFileSync(join(root, 'node_modules', 'x.js'), '// 日本語\n');
    const noGit = () => {
      throw new Error('git: not found');
    };
    const origError = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(listFiles(root, noGit), ['src/a.ts']);
      assert.equal(checkTree(root, { exec: noGit }).length, 1);
    } finally {
      console.error = origError;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a comment after a regex literal that contains a quote is still checked', () => {
  assert.equal(bad('tests/a.test.ts', 'const re = /[\'"]x/; // 日本語のコメント\n').length, 1);
  assert.equal(bad('src/a.ts', "if (/^'/.test(s)) x(); // コメント\n").length, 1);
  // a division is not a regex, and a quote inside a regex does not hide the data that follows
  assert.deepEqual(bad('tests/a.test.ts', "const r = a / b; const s = 'こんにちは';\n"), []);
  assert.deepEqual(bad('tests/a.test.ts', "const re = /'/; const s = 'こんにちは';\n"), []);
});

test('a test title with an escaped quote is checked to its end', () => {
  assert.equal(bad('tests/a.test.ts', "it('don\\'t 日本語', () => {});\n").length, 1);
  assert.equal(bad('tests/a.test.ts', 'it("say \\"hi\\" 日本語", () => {});\n').length, 1);
  assert.deepEqual(bad('tests/a.test.ts', "it('don\\'t', () => { expect(x).toBe('日本語'); });\n"), []);
});

test('table-driven titles (it.each, describe.each, test.each) are checked', () => {
  assert.equal(bad('tests/a.test.ts', "it.each([1, 2])('\u65e5\u672c\u8a9e %s', (n) => {});\n").length, 1);
  assert.equal(bad('tests/a.test.ts', "describe.each([[1]])(\n  '日本語',\n  () => {},\n);\n").length, 1);
  assert.equal(
    bad('tests/a.test.ts', "test.each([\n  [1],\n  [2],\n])('\u65e5\u672c\u8a9e %s', () => {});\n").length,
    1,
  );
  assert.equal(bad('tests/a.test.ts', "it.each`\n a\n ${1}\n`('\u65e5\u672c\u8a9e', () => {});\n").length, 1);
  assert.deepEqual(bad('tests/a.test.ts', "it.each([['日本語']])('english %s', () => {});\n"), []);
});

test('a heading inside a fenced code block does not start or end a summary', () => {
  // A summary-style comment inside a code block is not a summary heading, so the Japanese after the block is still checked
  const doc = '# T\n\n```sh\n# 日本語の要約\nls\n```\n\n日本語の本文\n';
  const found = checkText('CONTRIBUTING.md', doc);
  assert.equal(found.length, 2); // the line in the block, and the line after it
  // A '# Next' inside a block does not end a real summary either
  const doc2 = '# T\n\n## 要約\n\n```sh\n# Next\n```\n\n- まだ要約\n';
  assert.deepEqual(checkText('CONTRIBUTING.md', doc2), []);
});

test('the script and its test are not exempt as whole files: only its own table lines may hold Japanese', () => {
  assert.equal(checkText('scripts/check-language.mjs', '// 日本語のコメント\n').length, 1);
  assert.equal(checkText('scripts/check-language.mjs', 'const x = f(); // 日本語\n').length, 1);
  assert.deepEqual(
    checkText('scripts/check-language.mjs', "  { file: 'README.md', line: /日本語/u, reason: 'x' },\n"),
    [],
  );
  assert.equal(checkText('scripts/check-language.test.mjs', '// 日本語のコメント\n').length, 1);
  assert.equal(checkText('scripts/check-language.test.mjs', "test('日本語のタイトル', () => {});\n").length, 1);
  assert.deepEqual(checkText('scripts/check-language.test.mjs', "assert.equal(f('日本語'), 1);\n"), []);
});
