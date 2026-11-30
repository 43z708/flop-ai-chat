// Screens when FLOP-side state (offer, faucet limit, model list) changes. All external traffic is mocked (e2e/mocks.ts)
import { expect, test } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll } from './mocks';

const KEY = '09'.repeat(32);
const UNAVAILABLE = {
  status: 503,
  body: { error: 'wallet_enrollment_unavailable', message: 'Wallet enrollment is temporarily unavailable.' },
};

test('before login: if FLOP clearly refuses search, say so before the key is created; do not block key creation; the check can be repeated', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.offer = UNAVAILABLE;
  await page.clock.install();
  await page.goto('/ja/');
  const line = page.locator('[data-el="upstream"]');
  await expect(line).toHaveAttribute('data-kind', 'refused');
  await expect(line).toContainText('ツールを使えるモデルのクレジットは、今は FLOP 側で受け取れません');
  await expect(line).toContainText('faucet に無料の $FLOP を申し込むこともできます');
  await expect(page.getByRole('button', { name: '秘密鍵を作ってはじめる' })).toBeEnabled();

  // Right after a check the button is disabled (the rate limit is shared, so do not read again in a row). After 30 seconds it can be pressed to check again
  const recheck = line.getByRole('button', { name: 'もう一度確認する' });
  await expect(recheck).toBeDisabled();
  await expect(line.locator('[data-el="recheck-in"]')).toContainText('秒で確認し直せます');
  state.offer = undefined;
  await page.clock.fastForward(31_000);
  await expect(recheck).toBeEnabled();
  await recheck.click();
  await expect(line).toHaveAttribute('data-kind', 'available');
  await expect(line).toContainText('確実に受け取れるとは限りません');
  // The rate limit is shared, so read only on open and on button press
  expect(state.offerReads).toBe(2);
  expect(state.unexpected).toEqual([]);
});

test('before login: when the check fails (timeout), say "unknown" and do not say it is halted', async ({ page }) => {
  const state = await mockAll(page);
  state.offer = { status: 0 };
  await page.goto('/');
  const line = page.locator('[data-el="upstream"]');
  await expect(line).toHaveAttribute('data-kind', 'unknown');
  await expect(line).toContainText('Couldn’t check whether credits for a model with tools are available');
  await expect(line).not.toContainText('not giving');
  expect(state.unexpected).toEqual([]);
});

test('before receiving: if FLOP refuses tools credits, say so with the time and get credits without tools (no purpose); if unknown, still ask for tools', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.offer = UNAVAILABLE;
  await page.clock.install();
  await page.goto('/');
  await loginWithKey(page, KEY);
  const claim = page.locator('[data-step="claim"]');
  const funds = page.locator('[data-step="funds"]');
  // What will be received is shown once step 2 is done, so finish it first
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  // Refused: the credits will be for a model without tools, with the reason and the time of the check. No choice to make
  const gets = claim.locator('[data-el="claim-gets"]');
  await expect(gets).toHaveAttribute('data-mode', 'simple');
  await expect(gets).toContainText('FLOP isn’t assigning a model with tools right now');
  await expect(claim.locator('[data-el="tools-state"]')).toContainText('Not available right now');
  await expect(claim.getByRole('radio')).toHaveCount(0);
  await expect(claim.getByRole('button', { name: 'Get credits' })).toBeEnabled();
  // The irreversible conditions are said before pressing
  await expect(claim).toContainText('you may not be able to start over with a new key right away');

  // If the state changes to cannot-check, tools are asked for again (unknown is not treated as halted)
  state.offer = { status: 0 };
  await page.clock.fastForward(31_000);
  await claim.getByRole('button', { name: 'Check again' }).click();
  await expect(gets).toHaveAttribute('data-mode', 'tools');
  await expect(claim.locator('[data-el="tools-state"]')).toContainText('Couldn’t check');
  expect(state.enrolls).toHaveLength(0);
  expect(state.unexpected).toEqual([]);
});

test('refused tools offer: the credits are received without a purpose (v1), and the tools switch says these credits cannot use tools', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.offer = UNAVAILABLE;
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(claim.locator('[data-el="claim-gets"]')).toHaveAttribute('data-mode', 'simple');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  expect(state.challengePurposes).toEqual([null]);
  await expect(page.locator('[data-el="ready-model"]')).toHaveText('Model: qwen/qwen2.5-0.5b-instruct');
  // The switch is dimmed and off; pressing it names the credits as the reason
  const chip = page.locator('[data-el="tools-chip"]');
  await expect(chip).toHaveAttribute('aria-disabled', 'true');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  // aria-disabled keeps it pressable for a person (only dimmed); Playwright counts it as disabled, so force the click
  await chip.click({ force: true });
  await expect(page.locator('[data-el="toasts"]')).toContainText(
    'These credits were received for a model without tools, so tools can’t be used.',
  );
  // A message goes without tools
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('hello');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: hello');
  expect(state.chats).toHaveLength(1);
  expect(state.chats[0]!.body).not.toHaveProperty('tools');
  expect(state.unexpected).toEqual([]);
});

test('faucet: when refused at its limit, show the estimated wait, the possibility of the same network and other ways to receive; the amount comes from /limits', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.limits = { network: 'devnet', stale: false, faucet: { status: 'open', anonymous: { grantFlop: 3 } } };
  state.faucetRefusal = {
    status: 429,
    body: {
      error: 'This network already received a grant today.',
      reason: 'ip_daily_limit',
      action: 'retry_later',
      retryAfterSeconds: 7500,
    },
  };
  await page.goto('/ja/');
  await loginWithKey(page, KEY, JA_LABELS);
  const funds = page.locator('[data-step="funds"]');
  // Do not hardcode the amount; take it from the faucet's current settings
  await expect(funds).toContainText('今の faucet は 1 回に 3 $FLOP を配ります');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(funds).toHaveAttribute('data-status', 'error');
  await expect(funds).toContainText('faucet の上限に達しているため、今は受け取れません');
  await expect(funds.locator('[data-el="detail-faucet.waitFor"]')).toContainText('2 時間 5 分');
  await expect(funds.locator('[data-el="detail-faucet.sharedNetwork"]')).toBeVisible();
  // Do not show the faucet text for retry_later (waiting is enough)
  await expect(funds.locator('[data-el="detail-faucet.said"]')).toHaveCount(0);
  await expect(funds.locator('[data-el="funds-alt"]')).toContainText('ほかのウォレットから');
  await expect(funds.getByRole('link', { name: 'faucet のページを開く' })).toHaveAttribute(
    'href',
    'https://faucet.devnet.flop.network/',
  );
  // Do not block pressing again
  await expect(funds.getByRole('button', { name: 'faucet から無料で受け取る' })).toBeEnabled();
  expect(state.unexpected).toEqual([]);
});

test('faucet: while /limits says it is closed, the button cannot be pressed and the step says why; when it opens, the button comes back. A FLOP-side problem adds the faucet text', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.limits = { network: 'devnet', faucet: { status: 'paused' } };
  state.faucetRefusal = {
    status: 503,
    body: { error: 'Faucet signer is out of funds.', reason: 'signer_low', action: 'report_to_operator' },
  };
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  const button = funds.getByRole('button', { name: 'Get free $FLOP' });
  await expect(funds).toContainText('The faucet isn’t giving out $FLOP right now');
  await expect(button).toBeDisabled();
  await expect(funds.locator('[data-el="funds-alt"]')).toBeVisible();
  expect(state.faucetCalls).toEqual([]);
  // /limits is read again when the tab comes back (and every minute): open now
  state.limits = undefined;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(button).toBeEnabled();
  await button.click();
  await expect(funds).toContainText('The faucet reported a problem on FLOP’s end');
  await expect(funds.locator('[data-el="detail-faucet.said"]')).toContainText('Faucet signer is out of funds.');
  expect(state.unexpected).toEqual([]);
});

test('after receiving: if the model is not in the current list, say so (it is not a revocation of approval)', async ({
  page,
}) => {
  const state = await mockAll(page);
  // The credits are for the tools model (qwen/qwen3-8b in the mock)
  state.unlisted = ['qwen/qwen3-8b'];
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="model-unlisted"]')).toContainText(
    'it’s unclear whether it can answer',
  );
  expect(state.unexpected).toEqual([]);
});
