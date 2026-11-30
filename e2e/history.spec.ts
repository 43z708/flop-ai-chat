import { expect, test } from '@playwright/test';
import { loginWithKey, mockAll } from './mocks';

test('a chat opened from the history can be continued, and when the payment method still needs a step a short bar takes the place of the input', async ({
  page,
}) => {
  // The chain connection for direct payment is tried 3 times, 10 s each
  test.setTimeout(90_000);
  await mockAll(page);
  // The chain connection for direct payment is refused (its setup stays on the steps)
  await page.routeWebSocket(/^wss:\/\//, (ws) => void ws.close());
  await page.goto('/');
  await loginWithKey(page, '0c'.repeat(32));
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  const input = page.getByRole('textbox', { name: 'Ask anything' });
  const ask = page.getByRole('button', { name: 'Ask' });
  // Tools off: one request per message, so two messages stay within the limit of 2 per minute (no wait)
  const chip = page.locator('[data-el="tools-chip"]');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await input.fill('first');
  await ask.click();
  await expect(page.locator('.msg--assistant')).toHaveCount(1);
  await expect(ask).toBeVisible({ timeout: 30_000 });

  // New chat, then back to the first one from the history: it continues
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('.msg')).toHaveCount(0);
  await page.locator('.chat__thread').first().click();
  await expect(page.locator('.msg--user')).toHaveCount(1);
  await input.fill('second');
  await ask.click();
  await expect(page.locator('.msg--user')).toHaveCount(2);
  await expect(page.locator('.msg--assistant')).toHaveCount(2);
  await expect(ask).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.chat__thread')).toHaveCount(1);

  // Switch to direct payment (not set up yet) and open the chat: the conversation stays, and in place of the input the
  // usual "Send to" line, what is left and one button (never the whole setup again)
  const bar = page.locator('.chat__status');
  await bar.getByRole('button', { name: 'Change' }).click();
  await bar.getByRole('radio', { name: /^Pay a miner directly/ }).click();
  await page.locator('.chat__thread').first().click();
  await expect(page.locator('.msg--user')).toHaveCount(2);
  const resume = page.locator('[data-el="resume"]');
  // While it connects by itself the input stays (locked) and a toast says so: no button to press
  await expect(page.locator('[data-el="toasts"]')).toContainText('Connecting to a miner');
  // The chain is unreachable here: the bar says so and offers to try again
  await expect(resume.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 60_000 });
  await expect(resume.locator('[data-el="route"]')).toContainText('Send to');
  await expect(resume.locator('[data-el="author-involved"]')).toBeVisible();
  await expect(page.locator('[data-step="key"]')).toHaveCount(0);
  await expect(page.locator('.pay-method')).toHaveCount(0);
  await expect(input).toBeHidden();
  // Back on credits (ready) from the bar at the top, the input comes back for the same chat
  await bar.getByRole('button', { name: 'Change' }).click();
  await bar.getByRole('radio', { name: /^Free credits/ }).click();
  await expect(resume).toBeHidden();
  await expect(input).toBeVisible();
  await expect(page.locator('.msg--user')).toHaveCount(2);
});
