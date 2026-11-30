// Wallet accounts with a browser-extension wallet. The wallet is a stand-in injected before the page loads
// (`window.injectedWeb3`), signing with a test sr25519 key in Node; nothing reaches a real wallet or FLOP.
import { expect, test, type Page } from '@playwright/test';
import * as sr25519 from '@scure/sr25519';
import { accountAddress, dumpBrowserStorage, mockAll, showAccount } from './mocks';

const SECRET = sr25519.secretFromSeed(new Uint8Array(32).fill(9));
const SECRET_2 = sr25519.secretFromSeed(new Uint8Array(32).fill(10));
const hex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

interface FakeWallet {
  id: string;
  accounts: Array<
    { name: string; type: string; secret: 'a' | 'b' } | { name: string; type: 'ethereum'; address: string }
  >;
}

/** Injects the stand-in wallets and records what the page asked of them in `window.__asked` */
async function installWallets(page: Page, wallets: FakeWallet[]): Promise<void> {
  const keys = { a: SECRET, b: SECRET_2 };
  const ss58 = await import('../src/lib/flop/identity');
  const accounts = Object.fromEntries(
    wallets.map((w) => [
      w.id,
      w.accounts.map((a) =>
        'secret' in a
          ? { name: a.name, type: a.type, address: ss58.ss58Encode(sr25519.getPublicKey(keys[a.secret]), 0) }
          : a,
      ),
    ]),
  );
  await page.exposeFunction('__walletSign', (address: string, data: string) => {
    for (const k of Object.values(keys)) {
      const pub = sr25519.getPublicKey(k);
      if (ss58.ss58Encode(pub, 0) !== address && ss58.ss58Encode(pub) !== address) continue;
      const raw = Uint8Array.from(data.slice(2).match(/../g) ?? [], (h) => parseInt(h, 16));
      const enc = new TextEncoder();
      return hex(sr25519.sign(k, new Uint8Array([...enc.encode('<Bytes>'), ...raw, ...enc.encode('</Bytes>')])));
    }
    throw new Error('unknown account');
  });
  await page.addInitScript((all) => {
    const w = window as unknown as {
      injectedWeb3: Record<string, unknown>;
      __asked: string[];
      __walletSign(a: string, d: string): Promise<string>;
    };
    w.__asked = [];
    w.injectedWeb3 = {};
    for (const [id, accts] of Object.entries(all)) {
      w.injectedWeb3[id] = {
        version: '1.0.0',
        enable: (app: string) => {
          w.__asked.push(`enable:${id}:${app}`);
          return Promise.resolve({
            accounts: { get: () => Promise.resolve(accts), subscribe: () => () => undefined },
            signer: {
              signRaw: async (raw: { address: string; data: string }) => {
                w.__asked.push(`signRaw:${id}`);
                return { id: 1, signature: await w.__walletSign(raw.address, raw.data) };
              },
              signPayload: () => Promise.reject(new Error('Cancelled')),
            },
            metadata: { get: () => Promise.resolve([]), provide: () => Promise.resolve(true) },
          });
        },
      };
    }
  }, accounts);
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

test('one wallet with one account: pressing the wallet logs in at once, signs for credits in the wallet, and keeps no secret', async ({
  page,
}) => {
  const state = await mockAll(page);
  await installWallets(page, [{ id: 'talisman', accounts: [{ name: 'Test', type: 'sr25519', secret: 'a' }] }]);
  await page.goto('/');
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  const dialog = page.locator('dialog.login');
  // First view: two ways in, a new key or one the user has (the new key is not offered again under the second)
  await expect(dialog.getByRole('button', { name: /Create a new key/ })).toBeVisible();
  await dialog.getByRole('button', { name: /Use a wallet or key you have/ }).click();
  const existing = dialog.locator('[data-step="existing"]');
  // Under it: the wallet found and the secret key; no other wallet is asked
  const row = existing.getByRole('button', { name: /Use Talisman/ });
  await expect(row).toBeVisible();
  await expect(existing.getByRole('button', { name: /Enter your secret key/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Create a new key/ })).toBeHidden();
  await expect(dialog.locator('[data-el="want-wallet"]')).toBeHidden();
  expect(await asked(page)).toEqual([]);
  await row.click();
  // One usable account: no picker, the dialog closes
  await expect(dialog).toBeHidden();
  expect(await asked(page)).toEqual(['enable:talisman:FLOP AI Chat (unofficial)']);
  const address = await accountAddress(page);
  expect(address).toBe((await import('../src/lib/flop/identity')).ss58Encode(sr25519.getPublicKey(SECRET)));
  await expect(page.locator('[data-el="acct-wallet"]')).toContainText('Talisman (Test)');

  // The history note does not speak of a secret key
  await expect(page.locator('.chat__side-note').first()).toContainText('a key this browser keeps for this account');
  // Step 1 names the wallet, not a secret key
  await expect(page.locator('[data-step="key"]')).toContainText('Wallet');
  await expect(page.locator('[data-step="key"]')).toContainText('the key stays in the wallet');

  // Credits: the enrollment text is signed in the wallet (sr25519 over <Bytes>…</Bytes>), which the gateway accepts
  const funds = page.locator('[data-step="funds"]');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  // Setup is over: the steps give way to the input
  await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeVisible({ timeout: 15_000 });
  expect(state.enrolls).toHaveLength(1);
  expect(state.enrolls[0]!.valid).toBe(true);
  expect(await asked(page)).toContain('signRaw:talisman');

  // Only public facts and non-extractable keys are stored
  const dump = await dumpBrowserStorage(page);
  expect(dump.keys.every((k) => !k.extractable)).toBe(true);
  expect(dump.text).not.toContain(hex(SECRET).slice(2));

  // A reload restores the login from this browser without asking the wallet again
  await page.reload();
  await showAccount(page);
  await expect(page.locator('[data-el="acct-wallet"]')).toContainText('Talisman (Test)');
  expect(await asked(page)).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('two accounts: the picker lists the usable ones and says why an Ethereum account is missing', async ({ page }) => {
  await mockAll(page);
  await installWallets(page, [
    {
      id: 'subwallet-js',
      accounts: [
        { name: 'First', type: 'sr25519', secret: 'a' },
        { name: 'Second', type: 'ed25519', secret: 'b' },
        { name: 'Eth', type: 'ethereum', address: '0x1234567890123456789012345678901234567890' },
      ],
    },
  ]);
  await page.goto('/');
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('button', { name: /Use a wallet or key you have/ }).click();
  await dialog.getByRole('button', { name: /Use SubWallet/ }).click();
  const accounts = dialog.locator('[data-step="accounts"]');
  await expect(accounts).toBeVisible();
  await expect(dialog.locator('[data-el="login-title"]')).toHaveText('Choose an account');
  await expect(accounts.getByRole('button')).toHaveCount(2);
  await expect(accounts.locator('[data-el="unusable-note"]')).toBeVisible();
  await accounts.getByRole('button', { name: /Second/ }).click();
  await expect(dialog).toBeHidden();
  await showAccount(page);
  await expect(page.locator('[data-el="acct-wallet"]')).toContainText('SubWallet (Second)');
});

test('no wallet: "Use a wallet extension" lists where to get one, inside the same dialog', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('button', { name: /Use a wallet or key you have/ }).click();
  await expect(dialog.getByRole('button', { name: /Use Talisman/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: /Use a wallet extension/ }).click();
  await expect(dialog.locator('[data-step="wallets"]')).toBeVisible();
  const links = dialog.locator('[data-el="install-rows"] a');
  await expect(links).toHaveCount(3);
  await expect(links.first()).toHaveAttribute('href', 'https://talisman.xyz/download');
  await expect(links.first()).toHaveAttribute('rel', /noopener/);
  // Back returns to the view it came from, in the same dialog (not a second dialog), then to the first view
  await dialog.locator('[data-el="login-back"]').click();
  await expect(dialog.locator('[data-step="existing"]')).toBeVisible();
  await dialog.locator('[data-el="login-back"]').click();
  await expect(dialog.locator('[data-step="choose"]')).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
});

test('the account menu deletes this account’s history and disconnects; reconnecting offers the same wallet first', async ({
  page,
}) => {
  await mockAll(page);
  await installWallets(page, [{ id: 'talisman', accounts: [{ name: 'Test', type: 'sr25519', secret: 'a' }] }]);
  await page.goto('/');
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  await page
    .locator('dialog.login')
    .getByRole('button', { name: /Use a wallet or key you have/ })
    .click();
  await page
    .locator('dialog.login')
    .getByRole('button', { name: /Use Talisman/ })
    .click();
  await expect(page.locator('dialog.login')).toBeHidden();
  await showAccount(page);
  await page.locator('.account__chip').click();
  page.once('dialog', (d) => void d.accept());
  await page.locator('[data-el="acct-clear-history"]').click();
  await expect(page.locator('[data-el="acct-clear-status"]')).toHaveText('History deleted.');
  await page.locator('[data-el="acct-logout"]').click();
  await expect(page.locator('[data-el="acct-login"]')).toHaveText('Log in');
  await page.locator('[data-el="acct-login"]').click();
  // The wallet used last is offered on the first view, without going through "a wallet or key you have"
  await expect(
    page.locator('dialog.login [data-step="choose"]').getByRole('button', { name: /Continue with Talisman/ }),
  ).toBeVisible();
  // A wallet picked on the first view goes back there (the wallet is made to wait, as when its window is unanswered)
  await page.evaluate(() => {
    const w = window as unknown as { injectedWeb3: Record<string, { enable: () => Promise<never> }> };
    w.injectedWeb3.talisman!.enable = () => new Promise<never>(() => undefined);
  });
  await page
    .locator('dialog.login [data-step="choose"]')
    .getByRole('button', { name: /Continue with Talisman/ })
    .click();
  await page.locator('dialog.login [data-el="login-back"]').click();
  await expect(page.locator('dialog.login [data-step="choose"]')).toBeVisible();
});

test('the start screen offers two ways in; "a wallet or key you have" opens straight to the wallet and the key', async ({
  page,
}) => {
  await mockAll(page);
  await installWallets(page, [{ id: 'talisman', accounts: [{ name: 'Test', type: 'sr25519', secret: 'a' }] }]);
  await page.goto('/');
  const gate = page.locator('.chat-gate__cta');
  await expect(gate.getByRole('button')).toHaveCount(2);
  await gate.getByRole('button', { name: 'Use a wallet or key you have' }).click();
  const dialog = page.locator('dialog.login');
  await expect(dialog.locator('[data-step="existing"]')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Use Talisman/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Enter your secret key/ })).toBeVisible();
  // Focus lands on the highlighted row (the wallet found), not on a hidden one
  await expect(dialog.getByRole('button', { name: /Use Talisman/ })).toBeFocused();
  await expect(dialog.getByRole('button', { name: /Create a new key/ })).toBeHidden();
  // The key view goes back to the same list
  await dialog.getByRole('button', { name: /Enter your secret key/ }).click();
  await expect(dialog.locator('[data-step="paste"]')).toBeVisible();
  await dialog.locator('[data-el="login-back"]').click();
  await expect(dialog.locator('[data-step="existing"]')).toBeVisible();
});

test('phone: the dialog is a bottom sheet and the wallet rows fit the width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await mockAll(page);
  await installWallets(page, [{ id: 'talisman', accounts: [{ name: 'Test', type: 'sr25519', secret: 'a' }] }]);
  await page.goto('/');
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('button', { name: /Use a wallet or key you have/ }).click();
  await expect(dialog.getByRole('button', { name: /Use Talisman/ })).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(Math.round(box.x + box.width)).toBeLessThanOrEqual(375);
  expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(739);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
