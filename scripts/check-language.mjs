// Fails when Japanese text appears where English is required.
// Rule (docs/conventions.md, "Language"): comments, test titles, developer messages and internal docs are English.
// Japanese is allowed only in the places listed here.
// Unit tests: scripts/check-language.test.mjs (node --test scripts/*.test.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const JA = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

// Whole files that are Japanese on purpose (user-facing Japanese or generated/third-party text).
export const WHOLE_FILES = new Set([
  'src/i18n/ja.ts',
  'README.ja.md',
  'LICENSE',
  'THIRD_PARTY_LICENSES',
  'package-lock.json',
]);

// Markdown files that end with a Japanese summary. Only these files may have one. The summary runs from its heading to the
// next heading of the same or a higher level (or the end of the file), so a section added after it is checked again.
const SUMMARY_HEADING = /^(#{1,6})\s.*(日本語|要約)/u;
export const SUMMARY_FILES = new Set(['CONTRIBUTING.md', 'docs/conventions.md']);

// Test code may contain Japanese as screen text and test data (expected UI text, IME input, token estimates, mock
// replies). Comments and test titles must still be English.
const TEST_DIRS = [/^tests\//, /^e2e\//, /^scripts\/.*\.test\.mjs$/];
// A title that starts on the same line as the call, and a call whose title is on the next line.
// A string body: any escaped character (so \' does not end it), or anything that is not the closing quote.
const TITLE_ON_LINE =
  /^\s*(describe|it|test)(\.\w+)*\(\s*(['"`])(?:\\.|(?!\3)[^\\])*[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
// The title of a table-driven test comes in a second call: it.each([...])('title'), describe.each`...`('title')
const EACH_TITLE = /[)`]\(\s*(['"`])(?:\\.|(?!\1)[^\\])*[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const CALL_ONLY = /(?:^\s*(?:describe|it|test)(?:\.\w+)*|[)\]`])\(\s*$/u;
const TITLE_START = /^\s*(['"`])(?:\\.|(?!\1)[^\\])*[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

// Single lines elsewhere that must stay Japanese. Keep this list short and give a reason for each entry.
export const LINE_ALLOW = [
  { file: 'README.md', line: /\[日本語の要約\]\(README\.ja\.md\)/u, reason: 'link to the Japanese summary' },
  { file: 'src/i18n/en.ts', line: /'nav\.lang': '日本語'/u, reason: 'the name of the language, shown in the switcher' },
  { file: 'src/chat/tools/search.ts', line: /\/\[.*\]\//u, reason: 'regex that detects Japanese text' },
  { file: 'scripts/live-check.sh', line: /^Q_JA=/u, reason: 'Japanese chat questions typed into the real UI' },
  { file: 'scripts/ui-check-prompt.md', line: /です・ます|半角/u, reason: 'rules about Japanese text itself' },
  { file: 'docs/flop/endpoints.md', line: /東京/u, reason: 'Japanese place name used as a geocoding test input' },
  {
    file: 'scripts/check-language.mjs',
    line: /^\s*(\{ file: |const SUMMARY_HEADING|line: \/|.*reason: )|'nav\.lang'/u,
    reason: 'this script names the Japanese text it must allow (regexes and table entries); its comments stay English',
  },
  {
    file: '.claude/skills/i18n-sync/SKILL.md',
    line: /^description:|です・ます/u,
    reason: 'trigger phrases in the front matter, and the rule about the Japanese polite style',
  },
  {
    file: '.claude/skills/flop-upstream-check/SKILL.md',
    line: /^description:/u,
    reason: 'trigger phrases users say in Japanese (front matter)',
  },
];

/** Whether a `/` at `i` starts a regex literal (not a division): the previous token cannot end an expression. */
function regexMayStart(line, i) {
  const before = line.slice(0, i).trimEnd();
  return (
    before === '' ||
    /[(,=:[!&|?{};+\-*%<>~^]$/.test(before) ||
    /(?:^|[^\w$.])(?:return|typeof|case|in|of)$/.test(before)
  );
}

/**
 * The comment text on one line of code. `state` carries "inside a block comment" and "inside a template literal" from line
 * to line. Quotes are tracked so a `//` inside a string is not a comment, and a quote inside a comment does not hide it.
 */
export function commentText(line, state) {
  let out = '';
  let quote = state.quote ?? null;
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (state.inBlock) {
      const end = line.indexOf('*/', i);
      if (end < 0) {
        out += line.slice(i) + ' ';
        return out;
      }
      out += line.slice(i, end) + ' ';
      state.inBlock = false;
      i = end + 2;
    } else if (quote) {
      if (c === '\\') i += 2;
      else {
        if (c === quote) quote = null;
        i++;
      }
    } else if (c === '/' && line[i + 1] !== '/' && line[i + 1] !== '*' && regexMayStart(line, i)) {
      // A regex literal: skip to its closing slash, so quotes inside it (or a // after it) are read correctly
      let inClass = false;
      i++;
      while (i < line.length && (inClass || line[i] !== '/')) {
        if (line[i] === '\\') i++;
        else if (line[i] === '[') inClass = true;
        else if (line[i] === ']') inClass = false;
        i++;
      }
      i++;
    } else if (c === '/' && line[i + 1] === '/') {
      return out + line.slice(i + 2);
    } else if (c === '/' && line[i + 1] === '*') {
      state.inBlock = true;
      i += 2;
    } else {
      if (c === '"' || c === "'" || c === '`') quote = c;
      i++;
    }
  }
  // A quote left open at the end of a line only carries over for a template literal; '...' and "..." end with the line
  state.quote = quote === '`' ? quote : null;
  return out;
}

/** Problems in one file: an array of "file:line: text". `text` is the file's content. */
export function checkText(
  file,
  text,
  { lineAllow = LINE_ALLOW, wholeFiles = WHOLE_FILES, summaryFiles = SUMMARY_FILES } = {},
) {
  if (wholeFiles.has(file)) return [];
  if (text.includes('\0')) return []; // binary
  const isTest = TEST_DIRS.some((re) => re.test(file));
  const isMarkdown = file.endsWith('.md');
  const allowsSummary = isMarkdown && summaryFiles.has(file);
  const problems = [];
  let summaryLevel = 0; // 0: not in a summary; n: inside one whose heading has n '#'
  let fence = ''; // the opening ``` or ~~~ of a code block we are in (a '# ...' line inside one is a comment, not a heading)
  let pendingTitle = false; // the previous line was `it(` with the title on the next line
  const state = { inBlock: false, quote: null };
  text.split('\n').forEach((line, i) => {
    if (isMarkdown) {
      const fenceMark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fenceMark)
        fence =
          fence === '' ? fenceMark : fenceMark.startsWith(fence[0]) && fenceMark.length >= fence.length ? '' : fence;
    }
    if (isMarkdown && fence === '' && !/^\s*(`{3,}|~{3,})/.test(line)) {
      const heading = /^(#{1,6})\s/.exec(line);
      if (heading && summaryLevel > 0 && heading[1].length <= summaryLevel) summaryLevel = 0;
      const start = allowsSummary ? SUMMARY_HEADING.exec(line) : null;
      if (start && summaryLevel === 0) summaryLevel = start[1].length;
    }
    const report = () => problems.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
    if (isTest) {
      // Test files: only titles and comments must be English; Japanese in string data is fine.
      const comment = commentText(line, state);
      const bad =
        JA.test(comment) ||
        TITLE_ON_LINE.test(line) ||
        EACH_TITLE.test(line) ||
        (pendingTitle && TITLE_START.test(line));
      if (line.trim() !== '') pendingTitle = CALL_ONLY.test(line);
      if (bad && !lineAllow.some((a) => a.file === file && a.line.test(line))) report();
      return;
    }
    if (!JA.test(line) || summaryLevel > 0) return;
    if (lineAllow.some((a) => a.file === file && a.line.test(line))) return;
    report();
  });
  return problems;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'test-results', 'playwright-report', '.astro', 'state']);

function walk(root, dir = '') {
  const out = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...walk(root, rel));
    } else if (e.isFile()) out.push(rel);
  }
  return out;
}

/**
 * The files to check: the files git tracks (`--cached`, so untracked scratch files and ignored output are not read).
 * Without git (a source archive), every file under `root` except build output and dependencies.
 */
export function listFiles(root = '.', exec = execFileSync) {
  try {
    return exec('git', ['ls-files', '-z', '--cached'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    console.error(
      'language check: git is not available here, so every file is checked except build output and dependencies',
    );
    return walk(root);
  }
}

export function checkTree(root = '.', opts = {}) {
  const problems = [];
  for (const file of listFiles(root, opts.exec)) {
    const path = join(root, file);
    if (!existsSync(path)) continue; // deleted in the working tree
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    problems.push(...checkText(file, text, opts));
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = checkTree('.');
  if (problems.length > 0) {
    console.error('Japanese text outside the allowed places (docs/conventions.md, "Language"):');
    for (const p of problems) console.error(`  ${p}`);
    console.error(
      'Write comments, test titles and internal docs in English, or add a reasoned entry in scripts/check-language.mjs.',
    );
    process.exit(1);
  }
  console.log('language check: OK');
}
