// Fixture tests that the safety-promise and layer checks in eslint.config.mjs reject code that must not pass.
// ESLint runs with the real configuration (eslint.config.mjs), so anyone who edits a rule and opens a hole will fail here.
// Run: node --test scripts/*.test.mjs
// What cannot be closed (obfuscation, indirect references) is not covered here. See docs/conventions.md, "What lint cannot do".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import localPlugin from './eslint-local-plugin.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root });
const at = (p) => `${root}${p}`;

/** Use paths of real files for the type-aware rules, and swap in only the code. */
const F = {
  libFlop: 'src/lib/flop/identity.ts',
  lib: 'src/lib/format.ts',
  chat: 'src/chat/payment.ts',
  tsx: 'src/chat/components/Messages.tsx',
  scripts: 'src/scripts/viewport.ts',
  i18n: 'src/i18n/ui.ts',
  db: 'src/lib/flop/db.ts',
  chain: 'src/lib/flop/chain.ts',
  astro: 'src/components/Account.astro',
  strayJs: 'src/lib/stray.js',
  strayJsx: 'src/lib/stray.jsx',
  strayMjs: 'src/lib/stray.mjs',
  publicJs: 'public/other.js',
  theme: 'public/theme.js',
  lang: 'public/lang.js',
  test: 'tests/helpers.ts',
};

async function rulesOf(file, code) {
  const [res] = await eslint.lintText(code, { filePath: at(file) });
  return new Set(res.messages.map((m) => m.ruleId));
}

// Code that must not pass. [description, file, code, rule that must fire]
const MUST_FAIL = [
  // --- Alternative spellings (whatever the object name) ---
  ['window.localStorage', F.lib, `export const a = window.localStorage.getItem('k');`, 'no-restricted-properties'],
  ['globalThis.fetch', F.lib, `export const a = () => globalThis.fetch('/x');`, 'no-restricted-properties'],
  ['self.fetch', F.lib, `export const a = () => self.fetch('/x');`, 'no-restricted-properties'],
  ['window["fetch"]', F.lib, `export const a = () => window['fetch']('/x');`, 'no-restricted-properties'],
  ['new window.WebSocket', F.lib, `export const a = new window.WebSocket('wss://x');`, 'no-restricted-properties'],
  [
    'destructuring { localStorage } = window',
    F.lib,
    `const { localStorage } = window;\nexport const a = localStorage;`,
    'no-restricted-syntax',
  ],
  [
    'destructuring { fetch } = globalThis',
    F.lib,
    `const { fetch } = globalThis;\nexport const a = fetch;`,
    'no-restricted-syntax',
  ],
  ['window.document.cookie', F.lib, `export const a = (window.document.cookie = 'a=b');`, 'no-restricted-syntax'],
  ['document["cookie"]', F.lib, `export const a = document['cookie'];`, 'no-restricted-syntax'],
  ['window.console.log', F.lib, `window.console.log('x');`, 'no-restricted-properties'],
  ['console.log', F.lib, `console.log('x');`, 'no-console'],
  ['navigator.sendBeacon', F.lib, `navigator.sendBeacon('/x', 'y');`, 'no-restricted-syntax'],
  ['new Image().src', F.lib, `export const a = new Image();`, 'no-restricted-syntax'],
  ['new window.Image()', F.lib, `export const a = new window.Image();`, 'no-restricted-syntax'],
  ['location.href =', F.lib, `location.href = 'https://x';`, 'no-restricted-syntax'],
  ['window.location =', F.lib, `window.location = 'https://x' as unknown as Location;`, 'no-restricted-syntax'],
  ['window.location.assign', F.lib, `window.location.assign('https://x');`, 'no-restricted-syntax'],
  ['location.replace', F.lib, `location.replace('https://x');`, 'no-restricted-syntax'],
  ['window.open', F.lib, `window.open('https://x');`, 'no-restricted-properties'],
  ['localStorage (bare identifier)', F.lib, `export const a = localStorage;`, 'no-restricted-globals'],
  ['sessionStorage', F.lib, `export const a = sessionStorage;`, 'no-restricted-globals'],
  ['indexedDB (outside db.ts)', F.lib, `export const a = indexedDB;`, 'no-restricted-globals'],
  ['XMLHttpRequest', F.lib, `export const a = new XMLHttpRequest();`, 'no-restricted-globals'],
  ['EventSource', F.lib, `export const a = new EventSource('/x');`, 'no-restricted-globals'],
  ['fetch (outside the network layer)', F.lib, `export const a = () => fetch('/x');`, 'no-restricted-globals'],
  // --- HTML injection and evaluation ---
  ['el.innerHTML =', F.lib, `export const a = (el: HTMLElement) => { el.innerHTML = 'x'; };`, 'no-restricted-syntax'],
  ['el.outerHTML =', F.lib, `export const a = (el: HTMLElement) => { el.outerHTML = 'x'; };`, 'no-restricted-syntax'],
  [
    "el['innerHTML'] =",
    F.lib,
    `export const a = (el: HTMLElement) => { el['innerHTML'] = 'x'; };`,
    'no-restricted-syntax',
  ],
  [
    'Object.assign(el, { innerHTML })',
    F.lib,
    `export const a = (el: HTMLElement) => Object.assign(el, { innerHTML: 'x' });`,
    'no-restricted-syntax',
  ],
  [
    "Object.assign(el, { 'innerHTML' })",
    F.lib,
    `export const a = (el: HTMLElement) => Object.assign(el, { 'innerHTML': 'x' });`,
    'no-restricted-syntax',
  ],
  ['{ srcdoc } property', F.lib, `export const a = { srcdoc: 'x' };`, 'no-restricted-syntax'],
  [
    "setAttribute('srcdoc')",
    F.lib,
    `export const a = (el: HTMLElement) => { el.setAttribute('srcdoc', 'x'); };`,
    'no-restricted-syntax',
  ],
  [
    "setAttribute('onclick')",
    F.lib,
    `export const a = (el: HTMLElement) => { el.setAttribute('onclick', 'x'); };`,
    'no-restricted-syntax',
  ],
  [
    'insertAdjacentHTML',
    F.lib,
    `export const a = (el: HTMLElement) => { el.insertAdjacentHTML('beforeend', 'x'); };`,
    'no-restricted-syntax',
  ],
  [
    'createContextualFragment',
    F.lib,
    `export const a = (r: Range) => r.createContextualFragment('x');`,
    'no-restricted-syntax',
  ],
  ['document.write', F.lib, `document.write('x');`, 'no-restricted-syntax'],
  ['window.document.write', F.lib, `window.document.write('x');`, 'no-restricted-syntax'],
  ["createElement('script')", F.lib, `export const a = document.createElement('script');`, 'no-restricted-syntax'],
  ["createElement('iframe')", F.lib, `export const a = document.createElement('iframe');`, 'no-restricted-syntax'],
  [
    'dangerouslySetInnerHTML（JSX）',
    F.tsx,
    `export const A = () => <div dangerouslySetInnerHTML={{ __html: 'x' }} />;`,
    'no-restricted-syntax',
  ],
  ['eval', F.lib, `eval('1');`, 'no-eval'],
  ['window.eval', F.lib, `window.eval('1');`, 'no-restricted-properties'],
  ['new Function', F.lib, `export const a = new Function('return 1');`, 'no-restricted-syntax'],
  ['Function()', F.lib, `export const a = Function('return 1');`, 'no-restricted-syntax'],
  ['setTimeout(string)', F.lib, `setTimeout('x()', 1);`, 'no-restricted-syntax'],
  ['window.setTimeout(string)', F.lib, `window.setTimeout('x()', 1);`, 'no-restricted-syntax'],
  ['setInterval(template)', F.lib, 'setInterval(`x()`, 1);', 'no-restricted-syntax'],
  ['javascript: URL', F.lib, `export const a = 'javascript:alert(1)';`, 'no-script-url'],
  // --- Holes in the target files ---
  ['src/*.js', F.strayJs, `localStorage.setItem('a', 'b');`, 'no-restricted-globals'],
  ['src/*.mjs', F.strayMjs, `console.log(1);`, 'no-console'],
  [
    'src/*.jsx',
    F.strayJsx,
    `export const A = () => <div dangerouslySetInnerHTML={{ __html: 'x' }} />;`,
    'no-restricted-syntax',
  ],
  ['public/*.js (other than theme and lang)', F.publicJs, `fetch('/x');`, 'no-restricted-globals'],
  ['fetch in public/theme.js', F.theme, `fetch('/x');`, 'no-restricted-globals'],
  ['localStorage in public/lang.js', F.lang, `localStorage.getItem('x');`, 'no-restricted-globals'],
  [
    'localStorage inside <script> in .astro',
    F.astro,
    `<div></div>\n<script>\n  localStorage.setItem('a', 'b');\n</script>\n`,
    'no-restricted-globals',
  ],
  [
    'innerHTML inside <script> in .astro',
    F.astro,
    `<div id="a"></div>\n<script>\n  document.getElementById('a')!.innerHTML = 'x';\n</script>\n`,
    'no-restricted-syntax',
  ],
  ['set:html in .astro', F.astro, `<div set:html={'<b>x</b>'}></div>\n`, 'astro/no-set-html-directive'],
  [
    'client:* in .astro',
    F.astro,
    `---\nimport C from '../chat/ChatApp';\n---\n<C client:load />\n`,
    'no-restricted-syntax',
  ],
  // --- Layer direction ---
  ['lib/flop imports i18n', F.libFlop, `import { t } from '../../i18n/ui';\nexport const a = t;`, 'local/layers'],
  [
    'lib/flop imports an i18n type',
    F.libFlop,
    `import type { UiKey } from '../../i18n/ui';\nexport type A = UiKey;`,
    'local/layers',
  ],
  [
    'lib/flop imports react',
    F.libFlop,
    `import { useState } from 'react';\nexport const a = useState;`,
    'local/layers',
  ],
  [
    'lib/flop imports chat',
    F.libFlop,
    `import { abortableSleep } from '../../chat/abort';\nexport const a = abortableSleep;`,
    'local/layers',
  ],
  [
    'lib/flop dynamically imports chat',
    F.libFlop,
    `export const a = () => import('../../chat/abort');`,
    'local/layers',
  ],
  ['lib/flop re-exports chat', F.libFlop, `export * from '../../chat/abort';`, 'local/layers'],
  ['lib/flop re-exports chat (named)', F.libFlop, `export { abortableSleep } from '../../chat/abort';`, 'local/layers'],
  ['lib imports an i18n value', F.lib, `import { t } from '../i18n/ui';\nexport const a = t;`, 'local/layers'],
  ['lib dynamically imports i18n', F.lib, `export const a = () => import('../i18n/ui');`, 'local/layers'],
  [
    'a deep lib directory imports scripts',
    'src/lib/flop/session.ts',
    `import { listen } from '../../scripts/account';\nexport const a = listen;`,
    'local/layers',
  ],
  ['chat imports scripts', F.chat, `import '../scripts/viewport';`, 'local/layers'],
  ['chat dynamically imports scripts', F.chat, `export const a = () => import('../scripts/viewport');`, 'local/layers'],
  ['chat imports .astro', F.chat, `import C from '../components/Account.astro';\nexport const a = C;`, 'local/layers'],
  ['chat imports an i18n value', F.chat, `import { t } from '../i18n/ui';\nexport const a = t;`, 'local/layers'],
  [
    'scripts imports chat',
    F.scripts,
    `import { abortableSleep } from '../chat/abort';\nexport const a = abortableSleep;`,
    'local/layers',
  ],
  ['scripts imports react', F.scripts, `import { useState } from 'react';\nexport const a = useState;`, 'local/layers'],
  [
    'i18n imports lib',
    F.i18n,
    `import { shortAddress } from '../lib/format';\nexport const a = shortAddress;`,
    'local/layers',
  ],
  [
    'a tool imports zod directly',
    'src/chat/tools/search.ts',
    `import { z } from 'zod';\nexport const a = z;`,
    'no-restricted-imports',
  ],
  // --- Suppression comments ---
  [
    'disable-next-line without a reason',
    F.lib,
    `// eslint-disable-next-line no-console\nconsole.log(1);`,
    'local/disable-needs-reason',
  ],
  [
    'disable-next-line without a rule name (reason only)',
    F.lib,
    `// eslint-disable-next-line -- reason\nexport const a = 1;`,
    'local/disable-needs-reason',
  ],
  [
    'configuration comment /* eslint rule: off */',
    F.lib,
    `/* eslint no-console: "off" */\nexport const a = 1;`,
    'local/disable-needs-reason',
  ],
  ['/* eslint-env */', F.lib, `/* eslint-env node */\nexport const a = 1;`, 'local/disable-needs-reason'],
  ['/* global */', F.lib, `/* global foo */\nexport const a = 1;`, 'local/disable-needs-reason'],
  ['/* exported */', F.lib, `/* exported foo */\nexport const a = 1;`, 'local/disable-needs-reason'],
];

for (const [name, file, code, rule] of MUST_FAIL) {
  test(`rejects: ${name}`, async () => {
    const rules = await rulesOf(file, code);
    assert.ok(rules.has(rule), `expected ${rule}. Actual: ${[...rules].join(', ') || '(none)'}`);
  });
}

// Allowed exceptions still pass.
const SAFETY = /^(no-restricted-|no-console$|no-eval$|local\/)/;
const MUST_PASS = [
  ['db.ts may use indexedDB', F.db, `export const a = () => indexedDB.open('x');`],
  ['db.ts may use window.indexedDB', F.db, `export const a = () => window.indexedDB.open('x');`],
  ['chain.ts may bind fetch', F.chain, `export const a = (f: typeof fetch = fetch) => f('/x');`],
  ['theme.js may use localStorage', F.theme, `localStorage.getItem('x');`],
  ['lang.js may use location.replace', F.lang, `location.replace('/ja/');`],
  ['lib may import an i18n type', F.lib, `import type { UiKey } from '../i18n/ui';\nexport type A = UiKey;`],
  ['lib may use an inline type-only import', F.lib, `import { type UiKey } from '../i18n/ui';\nexport type A = UiKey;`],
  ['chat may import lib', F.chat, `import { shortAddress } from '../lib/format';\nexport const a = shortAddress;`],
  ['a disable with a reason passes', F.lib, `// eslint-disable-next-line no-console -- fixture\nconsole.log(1);`],
  ['tests may use fetch and localStorage', F.test, `export const a = [fetch, localStorage];`],
];
for (const [name, file, code] of MUST_PASS) {
  test(`allows: ${name}`, async () => {
    const rules = await rulesOf(file, code);
    const bad = [...rules].filter((r) => r && SAFETY.test(r));
    assert.deepEqual(bad, []);
  });
}

// --- Unit tests of the custom rule (ESLint's Linter, directly without a config file) ---
const linter = new Linter();
const run = (code) =>
  linter
    .verify(code, [{ plugins: { local: localPlugin }, rules: { 'local/disable-needs-reason': 'error' } }])
    .filter((m) => m.ruleId === 'local/disable-needs-reason')
    .map((m) => m.messageId);

test('disable-needs-reason: matches the longer form first (-next-line is not mistaken for a rule name)', () => {
  assert.deepEqual(run('// eslint-disable-next-line -- reason\nx();'), ['noRules']);
  assert.deepEqual(run('// eslint-disable-next-line\nx();'), ['noRules']);
  assert.deepEqual(run('// eslint-disable-next-line no-console\nx();'), ['noReason']);
  assert.deepEqual(run('// eslint-disable-next-line no-console --\nx();'), ['noReason']);
  assert.deepEqual(run('// eslint-disable-next-line no-console -- ok\nx();'), []);
  assert.deepEqual(run('/* eslint-disable no-console -- ok */\nx();'), []);
  assert.deepEqual(run('x(); // eslint-disable-line no-console, no-eval -- ok'), []);
});
test('disable-needs-reason: every configuration comment is an error, ordinary comments pass', () => {
  assert.deepEqual(run('/* eslint no-console: "off" */\nx();'), ['config']);
  assert.deepEqual(run('/* eslint-env node */\nx();'), ['config']);
  assert.deepEqual(run('/* global foo */\nx();'), ['config']);
  assert.deepEqual(run('/* globals foo */\nx();'), ['config']);
  assert.deepEqual(run('/* exported foo */\nx();'), ['config']);
  assert.deepEqual(run('// eslint is a linter\nx();'), []);
  assert.deepEqual(run('// the global state\nx();'), []);
  assert.deepEqual(run('/** eslint docs */\nx();'), []);
});
