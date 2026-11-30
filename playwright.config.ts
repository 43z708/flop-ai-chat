import { defineConfig, devices } from '@playwright/test';

// E2E runs against the production build served by preview.
// All external requests are mocked inside e2e/; nothing is written to the real network.
export default defineConfig({
  testDir: 'e2e',
  // Use the bundled browser if `npm exec --no -- playwright install chromium` has been run; otherwise use the system Chrome via PW_CHANNEL=chrome
  // Two copies: the production build (testnet, port 4329) and the E2E copy on devnet (port 4330), where the chat flows
  // that need a miner and credits run (astro.config.mjs, FLOP_E2E_NETWORK). e2e/testnet.spec.ts covers the production build.
  use: { baseURL: 'http://localhost:4330', locale: 'en-US' },
  projects: [
    {
      name: 'chromium',
      use: { channel: process.env.PW_CHANNEL },
      testIgnore: /(testnet|ui-operate)\.spec\.ts/,
    },
    {
      name: 'testnet',
      use: { channel: process.env.PW_CHANNEL, baseURL: 'http://localhost:4329' },
      testMatch: /(testnet|ui-operate)\.spec\.ts/,
    },
    // Only with PW_WEBKIT=1, run the mobile specs on WebKit (iPhone settings). Off by default so the default verify.sh does not fail where the browser is missing.
    // Install: ./node_modules/.bin/playwright install webkit (missing OS dependencies need sudo playwright install-deps; docs/verification.md)
    ...(process.env.PW_WEBKIT
      ? [{ name: 'webkit-iphone', use: { ...devices['iPhone 13'] }, testMatch: /(mobile|keyboard)\.spec\.ts/ }]
      : []),
  ],
  // Astro 7 keeps preview running in the background when it detects an agent run (CLAUDECODE / AI_AGENT), so run it in the
  // foreground. --ignore-lock: two previews run at once (its lock file allows one)
  webServer: [
    {
      command:
        'env -u CLAUDECODE -u AI_AGENT -u FLOP_E2E_NETWORK ./node_modules/.bin/astro preview --ignore-lock --port 4329',
      url: 'http://localhost:4329',
      reuseExistingServer: false,
    },
    {
      command:
        'env -u CLAUDECODE -u AI_AGENT FLOP_E2E_NETWORK=devnet ./node_modules/.bin/astro preview --ignore-lock --port 4330',
      url: 'http://localhost:4330',
      reuseExistingServer: false,
    },
  ],
});
