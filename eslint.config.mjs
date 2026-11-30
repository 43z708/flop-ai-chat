// ESLint flat config. The rules and the reasons behind them are in docs/conventions.md.
// Two kinds of rules live here:
//   1. General quality: the recommended sets of ESLint, typescript-eslint (strict, type-aware), React hooks, JSX a11y, Astro.
//   2. This project's safety promises (AGENTS.md, "Critical rules"), written as no-restricted-* rules.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import jsxA11y from 'eslint-plugin-jsx-a11y-x';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import localPlugin from './scripts/eslint-local-plugin.mjs';

// ---- Safety promises -------------------------------------------------------------------------------------------
// These are a net for carelessness, not a wall: a determined author can get around any syntax rule (aliases,
// computed names built at run time, indirect calls). The boundary that holds is the CSP in public/_headers
// (`connect-src`, `script-src 'self'`) and human review. See docs/conventions.md, "What lint cannot do".

const WINDOW_LIKE = ['window', 'globalThis', 'self', 'top', 'parent', 'frames'];

/** Names that reach outside the page or into storage. Each may be allowed in specific modules (see `allowedModules`). */
const RESTRICTED_NAMES = {
  eval: 'Do not use eval. The CSP forbids it.',
  localStorage: 'Browser storage goes through src/lib/flop/db.ts (docs/conventions.md).',
  sessionStorage: 'Browser storage goes through src/lib/flop/db.ts (docs/conventions.md).',
  indexedDB: 'IndexedDB is opened only in src/lib/flop/db.ts.',
  XMLHttpRequest: 'Use an injected fetch (see src/lib/flop/chain.ts).',
  WebSocket: 'No new network destinations or transports without agreement (CONTRIBUTING.md).',
  EventSource: 'No new network destinations or transports without agreement (CONTRIBUTING.md).',
  fetch: 'Take a `fetchImpl: typeof fetch` parameter and let the network modules bind the default.',
};
/** Only restricted as a property of window/globalThis/self (a bare `console` is covered by no-console). */
const RESTRICTED_PROPERTY_ONLY = {
  console: 'No console output in src/ (it can leak a key). Remove it or surface an error to the user.',
  open: 'Do not open windows. Navigation and links are written in markup.',
};

/** esquery for "member `p` has this name", with a plain name or a string-literal computed name. */
const named = (path, re) =>
  `:matches([${path}.computed=false][${path}.property.name=/${re}/], [${path}.computed=true][${path}.property.value=/${re}/])`;
const memberNamed = (re) =>
  `:matches([computed=false][property.name=/${re}/], [computed=true][property.value=/${re}/])`;
const keyed = (re) => `:matches([computed=false][key.name=/${re}/], [key.value=/${re}/])`;

/** `allow` lists what a module may use: any key of RESTRICTED_NAMES, or 'navigation'. */
function safetyRules(allow = []) {
  const names = Object.keys(RESTRICTED_NAMES).filter((n) => !allow.includes(n));
  const namesRe = names.join('|');
  const syntax = [
    {
      selector: `AssignmentExpression${named('left', '^(innerHTML|outerHTML)$')}`,
      message:
        'Do not assign innerHTML/outerHTML. Render outside text with textContent or React (docs/conventions.md).',
    },
    {
      selector: `ObjectExpression > Property${keyed('^(innerHTML|outerHTML|srcdoc|dangerouslySetInnerHTML)$')}`,
      message:
        'Do not set innerHTML/outerHTML/srcdoc/dangerouslySetInnerHTML (also through Object.assign or props). Use textContent or react-markdown.',
    },
    {
      selector: `CallExpression${named('callee', '^(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe)$')}`,
      message: 'Do not parse HTML strings. Build nodes with createElement and textContent.',
    },
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message: 'Do not use dangerouslySetInnerHTML. Markdown goes through react-markdown (no raw HTML).',
    },
    {
      selector: `CallExpression${named('callee', '^(setAttribute|setAttributeNS)$')}:matches([arguments.0.value=/^(srcdoc|on[a-z]+)$/i], [arguments.1.value=/^(srcdoc|on[a-z]+)$/i])`,
      message: 'Do not set srcdoc or on* attributes. Attach listeners with addEventListener.',
    },
    {
      selector: `CallExpression${named('callee', '^createElement$')}[arguments.0.value=/^(script|iframe|object|embed)$/i]`,
      message: 'Do not create script, iframe, object or embed elements (CSP script-src self).',
    },
    {
      selector: `CallExpression${named('callee', '^(write|writeln)$')}:matches([callee.object.name='document'], [callee.object.property.name='document'])`,
      message: 'Do not use document.write.',
    },
    {
      selector:
        ":matches(NewExpression, CallExpression):matches([callee.name='Function'], [callee.property.name='Function'])",
      message: 'Do not use the Function constructor. The CSP (script-src self) forbids it, and it evaluates strings.',
    },
    {
      selector:
        ":matches(CallExpression)[callee.type=/Identifier|MemberExpression/]:matches([callee.name=/^(setTimeout|setInterval)$/], [callee.property.name=/^(setTimeout|setInterval)$/]):matches([arguments.0.type='Literal'], [arguments.0.type='TemplateLiteral'])",
      message: 'Do not pass a string to setTimeout/setInterval. Pass a function.',
    },
    {
      selector: `MemberExpression${memberNamed('^cookie$')}`,
      message: 'Do not use cookies. The site stores nothing in cookies (docs/security-model.md).',
    },
    {
      selector: "JSXAttribute[name.type='JSXNamespacedName'][name.namespace.name='client']",
      message:
        'Do not use Astro islands (client:*). They emit inline scripts that the CSP (script-src self) blocks. Mount React from a module script (docs/conventions.md).',
    },
    {
      selector: `MemberExpression${memberNamed('^sendBeacon$')}`,
      message: 'Do not send data with sendBeacon. Network destinations are listed in public/_headers (connect-src).',
    },
    {
      selector:
        ":matches(NewExpression)[callee.type=/Identifier|MemberExpression/]:matches([callee.name='Image'], [callee.property.name='Image'])",
      message: 'Do not use new Image(): loading an image is a request to a third party (CSP img-src).',
    },
    {
      selector: `VariableDeclarator:matches([init.name=/^(${WINDOW_LIKE.join('|')})$/]) > ObjectPattern > Property[key.name=/^(${namesRe}|console|open)$/]`,
      message:
        'Do not take restricted APIs out of window/globalThis by destructuring. See the matching no-restricted-globals rule.',
    },
  ];
  if (!allow.includes('navigation')) {
    syntax.push(
      {
        selector:
          ":matches(AssignmentExpression)[left.type=/Identifier|MemberExpression/]:matches([left.name='location'], [left.object.name='location'], [left.property.name='location'], [left.object.property.name='location'])",
        message: 'Do not navigate from code (location assignment). Use a link.',
      },
      {
        selector: `CallExpression${named('callee', '^(assign|replace)$')}:matches([callee.object.name='location'], [callee.object.property.name='location'])`,
        message: 'Do not navigate from code (location.assign/replace). Use a link.',
      },
    );
  }
  return {
    'no-restricted-syntax': ['error', ...syntax],
    'no-restricted-globals': ['error', ...names.map((name) => ({ name, message: RESTRICTED_NAMES[name] }))],
    'no-restricted-properties': [
      'error',
      ...WINDOW_LIKE.flatMap((object) => [
        ...names.map((property) => ({ object, property, message: RESTRICTED_NAMES[property] })),
        ...Object.entries(RESTRICTED_PROPERTY_ONLY).map(([property, message]) => ({ object, property, message })),
      ]),
    ],
    'no-console': 'error',
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
    'no-script-url': 'error',
  };
}

/** Direction of dependencies. See the diagram in docs/conventions.md. Patterns are RegExp sources for the import specifier. */
const REACT = { pattern: '^(react|react-dom|@assistant-ui)(/|$)', message: 'React is for src/chat only.' };
const CHAT = { pattern: '(^|/)chat(/|$)', message: 'must not import src/chat.' };
const SCRIPTS = { pattern: '(^|/)scripts(/|$)', message: 'must not import src/scripts.' };
const UI = { pattern: '\\.astro$', message: 'must not import Astro components, layouts, or pages.' };
const I18N_VALUES = { pattern: '(^|/)i18n(/|$)', typeOnlyOk: true, message: 'may import only types from src/i18n.' };
const I18N_ALL = { pattern: '(^|/)i18n(/|$)', message: 'must not import src/i18n.' };
const LIB = { pattern: '(^|/)lib(/|$)', message: 'must not import src/lib.' };
const layer = (name, files, banned) => ({
  files,
  plugins: { local: localPlugin },
  rules: { 'local/layers': ['error', { name, banned }] },
});

// Local rules (scripts/eslint-local-plugin.mjs): suppressions need a reason, and the layer direction.
export default defineConfig([
  globalIgnores([
    'dist/',
    'dist-e2e-devnet/',
    '.astro/',
    'node_modules/',
    'test-results/',
    'playwright-report/',
    '.claude/state/',
    '.wrangler/',
  ]),

  // ---- JavaScript everywhere ----
  { ...js.configs.recommended, files: ['**/*.{js,mjs,cjs,jsx}'] },
  { files: ['**/*.jsx'], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } },

  // ---- TypeScript (type-aware) ----
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // `any`, `!`, and `as` are the project's weak spots. `as` is allowed only for narrowing from `unknown` JSON
      // after a check, and every use should be rare enough to justify itself (docs/conventions.md, "Policy on `any`, `!` and `as`").
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions', 'methods', 'asyncMethods'] }],
      '@typescript-eslint/no-misused-promises': 'error',
      // `type` and `interface` are both fine; do not churn the codebase over it.
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/array-type': ['error', { default: 'array-simple' }],
      // `() => setX(1)` is idiomatic in handlers; keep the rule for statements that return a void value.
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // Template literals with numbers are fine (`${n} items`); the strict default is too noisy for UI strings.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },

  // Tests and mocks: stubs are often empty or async without await, and test data is asserted rather than proven.
  {
    files: ['tests/**/*.ts', 'e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-extraneous-class': 'off',
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      '@typescript-eslint/no-unnecessary-type-conversion': 'off',
      '@typescript-eslint/no-base-to-string': 'off',
      '@typescript-eslint/no-misused-spread': 'off',
      '@typescript-eslint/no-meaningless-void-operator': 'off',
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'off',
      '@typescript-eslint/prefer-promise-reject-errors': 'off',
      '@typescript-eslint/dot-notation': 'off',
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'off',
      '@typescript-eslint/consistent-type-assertions': 'off',
    },
  },

  // ---- Astro ----
  ...astro.configs['flat/recommended'],
  {
    files: ['**/*.astro'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        // astro-eslint-parser does not support `projectService`; `project: true` finds the nearest tsconfig.json
        project: true,
        extraFileExtensions: ['.astro'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // The <script> blocks of .astro files are linted as virtual files (`Page.astro/1_1.ts`). They are not part of the
  // TypeScript project, so type information is off there; the safety rules below still apply to them.
  {
    files: ['**/*.astro/*.{js,ts}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { parserOptions: { projectService: false, project: null } },
  },

  // `set:html` injects raw HTML; outside text is never rendered that way here.
  { files: ['**/*.astro'], rules: { 'astro/no-set-html-directive': 'error' } },

  // ---- React (src/chat only) ----
  {
    files: ['src/chat/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
  },
  { files: ['src/chat/**/*.tsx'], extends: [jsxA11y.configs.recommended] },

  // ---- Environments ----
  {
    files: ['src/**/*.{js,mjs,cjs,jsx,ts,tsx,astro}', 'public/**/*.{js,mjs,cjs}', '**/*.astro/*.{js,ts}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.{mjs,cjs}', 'scripts/**/*.mjs', 'e2e/**/*.ts', 'tests/**/*.ts', '*.config.{ts,mjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
  // Config and script files are outside the TypeScript project; lint them without type information.
  { files: ['**/*.{js,mjs,cjs,jsx}'], extends: [tseslint.configs.disableTypeChecked] },

  // ---- Safety promises ----
  // Everything that ships: src/ (any extension, so a stray .js is covered too), public/, and the <script> blocks of
  // .astro files (eslint-plugin-astro hands them to ESLint as virtual files named `Page.astro/1_1.ts`).
  {
    files: ['src/**/*.{js,mjs,cjs,jsx,ts,tsx,astro}', 'public/**/*.{js,mjs,cjs}', '**/*.astro/*.{js,ts}'],
    rules: safetyRules(),
  },
  // Modules that may touch the restricted APIs. Everything else must go through them.
  { files: ['src/lib/flop/db.ts'], rules: safetyRules(['indexedDB']) },
  {
    // The network modules bind the default `fetch` once and take it as a parameter everywhere else.
    files: [
      'src/lib/flop/chain.ts',
      'src/lib/flop/broker.ts',
      'src/lib/flop/gateway/client.ts',
      'src/chat/agent.ts',
      'src/chat/tools/registry.ts',
    ],
    rules: safetyRules(['fetch']),
  },
  // The direct engine: fetch for the miner's info proof, and a WebSocket to the devnet RPC (already allowed in
  // connect-src) only to check that it opens before waiting longer for a slow connection.
  { files: ['src/lib/flop/direct/engine.ts'], rules: safetyRules(['fetch', 'WebSocket']) },
  // Chain reads over the active network's RPC socket (rpcWss, already in connect-src), where its HTTP JSON-RPC has no
  // CORS (testnet). Reads only: genesis, finalized head, an account's storage (chain.ts).
  { files: ['src/lib/flop/ws-rpc.ts'], rules: safetyRules(['WebSocket']) },
  // theme.js runs before first paint, outside the bundle, and stores only the display theme.
  { files: ['public/theme.js'], rules: safetyRules(['localStorage']) },
  // The tools switch under the input: "on" or "off" only (a display setting, AGENTS.md Critical rule 1).
  { files: ['src/chat/prefs.ts'], rules: safetyRules(['localStorage']) },
  // lang.js redirects an English page to /ja/ when the browser language is Japanese.
  { files: ['public/lang.js'], rules: safetyRules(['navigation']) },
  {
    // Tests may read what the app stored, and the mocks stand in for the network.
    files: ['tests/**/*.ts', 'e2e/**/*.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-properties': 'off',
      'no-restricted-syntax': 'off',
      'no-console': 'off',
    },
  },

  // ---- Layers (docs/conventions.md) ----
  layer('src/lib', ['src/lib/**/*.ts'], [REACT, CHAT, SCRIPTS, UI, I18N_VALUES]),
  layer('src/lib/flop', ['src/lib/flop/**/*.ts'], [REACT, CHAT, SCRIPTS, UI, I18N_ALL]),
  layer('src/chat', ['src/chat/**/*.{ts,tsx}'], [SCRIPTS, UI, I18N_VALUES]),
  layer('src/scripts', ['src/scripts/**/*.ts'], [REACT, CHAT, UI]),
  layer('src/i18n', ['src/i18n/**/*.ts'], [REACT, CHAT, SCRIPTS, UI, LIB]),

  // Tools get zod from ./schema, which sets `jitless` before any schema is built (it must not depend on import order).
  {
    files: ['src/chat/tools/**/*.ts'],
    ignores: ['src/chat/tools/schema.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'zod', message: "Import z from './schema' (it sets jitless first; docs/conventions.md)." }] },
      ],
    },
  },

  // ---- Suppressions need a reason ----
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx,astro}'],
    plugins: { local: localPlugin },
    rules: { 'local/disable-needs-reason': 'error' },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
]);
