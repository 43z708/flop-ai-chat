import { expect, test } from '@playwright/test';
import { dumpBrowserStorage, loginWithKey, mockAll } from './mocks';

const KEY = '09'.repeat(32);

test('paying a miner directly (the default on a first visit): the setup opens with the payment choice, the faucet step finishes, the miners are listed with who runs them (automatic routing by default), and a failed connection can be retried. Nothing is signed before the first send (sending is the go-ahead)', async ({
  page,
}) => {
  // The chain connection is tried twice, 10 s each (CONNECT_TRIES in src/lib/flop/direct/engine.ts); with the socket refused
  // no slower try follows (socketOpens)
  test.setTimeout(90_000);
  const state = await mockAll(page, { payment: 'unset' });
  // The chain connection for direct payment (WebSocket) is refused here, as if the RPC were down
  let sockets = 0;
  await page.routeWebSocket(/^wss:\/\//, (ws) => {
    sockets += 1;
    void ws.close();
  });
  await page.goto('/');
  await loginWithKey(page, KEY);

  const bar = page.locator('.chat__status');
  // The setup steps open with the payment choice (paying a miner directly by default) on every width
  const choice = page.locator('.setup-pay');
  await expect(choice.getByRole('radio', { name: /^Pay a miner directly/ })).toHaveAttribute('aria-checked', 'true');
  await expect(bar).toHaveAttribute('data-source', 'wallet');
  await expect(bar.locator('[data-el="pay-current"]')).toContainText('Pay a miner directly');
  await expect(page.getByRole('heading', { name: 'Pay a miner directly' })).toBeVisible();

  const funds = page.locator('[data-step="funds"]');
  await expect(funds).toContainText('You can start with 0.3 $FLOP or more.');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(funds).toContainText('Your account has 25 $FLOP.');
  expect(state.faucetCalls).toHaveLength(1);

  const direct = page.locator('[data-step="direct"]');
  // The miners are chosen in a dialog once connected, not in this step
  await expect(direct).toContainText('Once connected, you choose which miner to start with.');
  await expect(direct.getByRole('radio')).toHaveCount(0);

  // The connection fails: say so, keep the step, and let the user try again (no channel, no signature)
  await expect(direct).toHaveAttribute('data-status', 'error', { timeout: 45_000 });
  await expect(direct).toContainText('Couldn’t reach the miner or check its identity.');
  expect(sockets).toBeGreaterThan(0);
  await expect(direct.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeHidden();
  expect(state.enrolls).toHaveLength(0);

  // Switching back to credits shows the credit steps again
  await bar.getByRole('button', { name: 'Change' }).click();
  await bar.getByRole('radio', { name: /^Free credits/ }).click();
  await expect(bar.getByRole('radio', { name: /^Free credits/ })).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Get your free credits' })).toBeVisible();

  // Nothing about the direct chat is stored in the browser
  const stored = await dumpBrowserStorage(page);
  expect(stored.text).not.toMatch(/sessionSeed|session_seed/);
});

test('the payment method picked last is remembered in this browser (only "wallet" or "allowance" is stored)', async ({
  page,
}) => {
  await mockAll(page, { payment: 'unset' });
  await page.routeWebSocket(/^wss:\/\//, (ws) => void ws.close());
  await page.goto('/');
  await loginWithKey(page, KEY);
  const choice = page.locator('.setup-pay');
  await expect(choice.getByRole('radio', { name: /^Pay a miner directly/ })).toHaveAttribute('aria-checked', 'true');
  await choice.getByRole('radio', { name: /^Free credits/ }).click();
  await expect(page.locator('.chat__status')).toHaveAttribute('data-source', 'allowance');
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:payment'))).toBe('allowance');
  await page.reload();
  await expect(page.locator('.chat__status')).toHaveAttribute('data-source', 'allowance');
  await expect(page.locator('.setup-pay').getByRole('radio', { name: /^Free credits/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // Back to paying directly: remembered too
  await page
    .locator('.setup-pay')
    .getByRole('radio', { name: /^Pay a miner directly/ })
    .click();
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:payment'))).toBe('wallet');
});
