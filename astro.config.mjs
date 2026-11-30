// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

// The production domain is flop.kiyo-tech.com. Override it with SITE_URL for previews and the like (used for canonical / hreflang).
// The commit identifier shown in the footer is embedded at build time from environment variables (Cloudflare Workers Builds: WORKERS_CI_COMMIT_SHA, GitHub Actions: GITHUB_SHA).
// Nothing is read at runtime. Falls back to 'dev'.
// On Workers Builds (WORKERS_CI=1) the build fails instead: a build started by hand without a commit (from the dashboard or the API)
// gets an empty WORKERS_CI_COMMIT_SHA, and a production footer that says 'dev' cannot be matched to CI's manifest (docs/deploy.md).
if (process.env.WORKERS_CI && !process.env.WORKERS_CI_COMMIT_SHA) {
  throw new Error(
    'WORKERS_CI_COMMIT_SHA is empty: start the build from a push, or give the commit when starting it by hand',
  );
}
const commitSha = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA || 'dev';
// The E2E copy on devnet (verify.sh): the chat flows need a miner and credits, which testnet does not have yet. It goes
// to its own folder (dist-e2e-devnet/), and the deployed build (Workers Builds) refuses it (src/lib/flop/network.ts).
const e2eNetwork = process.env.FLOP_E2E_NETWORK || undefined;
if (e2eNetwork !== undefined && e2eNetwork !== 'devnet') throw new Error('FLOP_E2E_NETWORK can only be devnet');
if (e2eNetwork && process.env.WORKERS_CI)
  throw new Error('FLOP_E2E_NETWORK is for the E2E copy only, never for a deployed build');
// The @flop-labs/sdk browser bundle (direct sessions, src/lib/flop/direct/) imports node:* and perf_hooks at the top
// level for its Node-only paths (file journals, child processes). In the client build, replace them with modules whose
// functions throw, so a Node-only path that ever runs in the browser fails loudly instead of silently doing nothing.
// Only imports made by the SDK are replaced, and never in the server build. The names are what the bundle imports
// (docs/flop/direct-session.md, "The SDK in a browser"); a missing name fails the build, so an SDK update shows it.
const NODE_STUB_NAMES = [
  'createHash',
  'randomBytes',
  'spawnSync',
  'mkdirSync',
  'writeFileSync',
  'renameSync',
  'existsSync',
  'readFileSync',
  'rmSync',
  'unlinkSync',
  'statSync',
  'openSync',
  'writeSync',
  'fsyncSync',
  'closeSync',
  'createReadStream',
  'createWriteStream',
  'join',
  'resolve',
  'dirname',
  'relative',
  'isAbsolute',
  'hostname',
  'homedir',
  'tmpdir',
  'lstat',
  'readdir',
  'mkdir',
  'open',
  'readFile',
  'rm',
  'rename',
  'mkdtemp',
  'Transform',
  'Readable',
  'pipeline',
];
function nodeStubs() {
  const PREFIX = '\0sdk-node-stub:';
  return {
    name: 'sdk-node-stubs',
    enforce: /** @type {const} */ ('pre'),
    /** @param {string} id @param {string | undefined} importer @param {{ ssr?: boolean } | undefined} options */
    resolveId(id, importer, options) {
      if (options?.ssr || !importer?.includes('@flop-labs/sdk')) return null;
      if (id.startsWith('node:') || id === 'perf_hooks') return PREFIX + id;
      return null;
    },
    /** @param {string} id */
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const mod = id.slice(PREFIX.length);
      const fns = NODE_STUB_NAMES.map(
        (n) => `export function ${n}() { throw new Error('${mod}.${n} is not available in the browser'); }`,
      ).join('\n');
      return `${fns}\nexport const sep = '/';\nexport const performance = globalThis.performance;\nexport default {};`;
    },
  };
}
export default defineConfig({
  site: process.env.SITE_URL ?? 'https://flop.kiyo-tech.com',
  output: 'static',
  outDir: e2eNetwork ? './dist-e2e-devnet' : './dist',
  // For the JSX in the chat (src/chat/). Do not use islands (client:*): the CSP does not allow inline scripts.
  integrations: [react()],
  trailingSlash: 'ignore',
  vite: {
    define: { __COMMIT_SHA__: JSON.stringify(commitSha), __FLOP_E2E_NETWORK__: JSON.stringify(e2eNetwork ?? null) },
    plugins: [nodeStubs()],
  },
  i18n: {
    locales: ['en', 'ja'],
    defaultLocale: 'en',
    routing: { prefixDefaultLocale: false },
  },
});
