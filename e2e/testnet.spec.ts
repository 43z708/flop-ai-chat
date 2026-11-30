// The production build, on testnet (switched 2026-11-26; five listed miners, Omakase's). The other specs run on the E2E copy
// built for devnet (playwright.config.ts). Every request outside localhost is mocked here; nothing reaches FLOP.
import { expect, test } from '@playwright/test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { accountAddress, JA_LABELS, loginWithKey, showAccount } from './mocks';
import { GENESIS, KEY, mockTestnet } from './mocks-testnet';

test('before login: the start screen names testnet and says nothing about the gateway credits (not open on testnet)', async ({
  page,
}) => {
  const state = await mockTestnet(page);
  await page.goto('/');
  await expect(page.locator('[data-el="no-miner"]')).toHaveCount(0);
  await expect(page.locator('[data-el="upstream"]')).toHaveCount(0);
  await expect(page.locator('[data-el="unofficial"]')).toContainText('testnet');
  // Nothing is asked of the miner before login
  expect(state.minerCalls).toBe(0);
  expect(state.unexpected).toEqual([]);
});

test('logged in: the faucet claim is signed by the account and sent to the testnet route; the miner step lists Omakase’s testnet miner', async ({
  page,
}) => {
  const state = await mockTestnet(page);
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  // The amount and the spend rule come from /limits (the agent lane)
  await expect(funds).toContainText('The faucet currently gives 10 $FLOP per request.');
  await expect(funds).toContainText('From the second request on, use some of the last amount first.');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(funds).toContainText('Your account has 10 $FLOP.');
  // The balance came over the WebSocket (no HTTP JSON-RPC is routed here, so an HTTP read would show in unexpected)
  expect(state.wsMethods).toContain('state_getStorage');

  // One claim: the address, a canonical nonce, and an Ed25519 signature of the claim text by this account's key
  expect(state.claims).toHaveLength(1);
  const claim = state.claims[0]!;
  expect(claim.address).toBe(await accountAddress(page));
  expect(claim.nonce).toMatch(/^[1-9][0-9]{0,18}$/);
  const text = `flop-faucet-agent/v1|${GENESIS}|${claim.address}|${claim.nonce}`;
  const publicKey = ed25519.getPublicKey(Buffer.from(KEY, 'hex'));
  expect(ed25519.verify(Buffer.from(claim.signature.slice(2), 'hex'), new TextEncoder().encode(text), publicKey)).toBe(
    true,
  );

  // Step 3 lists the testnet miners, with who runs it
  const direct = page.locator('[data-step="direct"]');
  await expect(direct.getByRole('radio', { name: /Omakase’s miner/ })).toHaveCount(5, { timeout: 15_000 });
  await expect(direct.locator('[data-miner="omakase-tn-0001"]')).toBeVisible();
  await expect(direct.locator('[data-miner="omakase-tn-0003"]')).toBeVisible();
  // The disclosure sits with the miner: the author is involved in running it
  await expect(direct).toContainText('involved in running');
  await expect(page.locator('[data-el="no-miner"]')).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test('while /limits says the faucet is closed, its buttons cannot be pressed (setup step and account menu) and say why', async ({
  page,
}) => {
  const state = await mockTestnet(page);
  state.faucetStatus = 'daily_cap_reached';
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  await expect(funds).toContainText('The faucet has given out all it can for today.');
  await expect(funds.getByRole('button', { name: 'Get free $FLOP' })).toBeDisabled();

  await showAccount(page);
  await page.locator('.account__chip').click();
  await expect(page.locator('[data-el="acct-faucet"]')).toBeDisabled();
  await expect(page.locator('[data-el="acct-faucet-status"]')).toContainText('The faucet has given out all it can');
  expect(state.claims).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('when the chain cannot be read, the funds step says so with "Check balance again" instead of waiting forever', async ({
  page,
}) => {
  const state = await mockTestnet(page);
  state.chainDown = true;
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  await expect(funds).toContainText('Couldn’t get your balance from FLOP’s testnet. Try again in a moment.', {
    timeout: 20_000,
  });
  state.chainDown = false;
  await funds.getByRole('button', { name: 'Check balance again' }).click();
  await expect(funds).toContainText('Your account has 0 $FLOP.');
  await expect(funds).not.toContainText('Couldn’t get your balance');
  await expect(funds.getByRole('button', { name: 'Get free $FLOP' })).toBeEnabled();
  expect(state.unexpected).toEqual([]);
});

for (const width of [360, 1024, 1280]) {
  test(`with the payment cards open in the bar, the balance stays inside the screen (${String(width)} px, ja)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockTestnet(page);
    await page.goto('/ja/');
    await loginWithKey(page, KEY, JA_LABELS);
    const bar = page.locator('.chat__status');
    const change = bar.locator('.budget__pay-switch');
    // On phones the bar is hidden while preparing
    await expect(page.locator('[data-step="funds"]')).toBeVisible();
    if (width === 360) {
      await expect(change).toBeHidden();
      return;
    }
    await change.click();
    await expect(bar.locator('.budget__pay-panel')).toBeVisible();
    const box = (await bar.locator('.budget__value').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  });
}

for (const width of [360, 390]) {
  test(`phone ${width} (ja): the start screen and the setup with the miner list fit the width`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await mockTestnet(page);
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.goto('/ja/');
    await expect(page.locator('[data-el="unofficial"]')).toContainText('testnet');
    await fits();
    await loginWithKey(page, KEY, JA_LABELS);
    await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
    await expect(page.locator('[data-step="direct"]').locator('[data-el="author-involved"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await page.locator('[data-step="direct"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/testnet-phone-${width}-ja.png` });
    await fits();
    expect(state.unexpected).toEqual([]);
  });
}
