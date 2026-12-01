import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll } from './mocks';

// The direct engine chunk is replaced by a fake that is connected at once, so the ready input shows without a chain.
// Only the screen is checked here (the engine is covered by the unit tests)
const FAKE_ENGINE = `
const caps = { turnPlanck: 1n, openPlanck: 1153000000000000000n, maxChannelPlanck: 1153000000000000000n, topUpPlanck: 1n, budgetPlanck: 4612000000000000000n };
export class MinersBusyError extends Error { constructor(w) { super('busy'); this.code = 'MINERS_BUSY'; this.which = w; } }
export class CapsChangedError extends Error { constructor() { super('caps'); this.code = 'CAPS_CHANGED'; } }
export class FundsShortError extends Error { constructor() { super('balance too low'); this.code = 'FUNDS_SHORT'; } }
export const TURNS_PER_CHANNEL = 10;
export class DirectPool {
  static async connect(o) { const p = new DirectPool(); setTimeout(() => o.onChange(), 10); return p; }
  async caps() { return caps; }
  async loads() { return new Map([['omakase-miner-0002', { seatsFree: 15, seatsTotal: 16 }]]); }
  async models() { return new Map(); }
  status() { return { openPlanck: 0n, settling: 0, settlingPlanck: 0n, models: { 'omakase-miner-0002': 'qwen/qwen3-14b' } }; }
  spent() { return 0n; }
  isEnded() { return false; }
  closeActive() {}
  dispose() {}
  async turn() { throw new Error('no turns here'); }
}`;

async function readyDirect(page: Page) {
  // A visual viewport the test can shrink, as the keyboard does (e2e/keyboard.spec.ts)
  await page.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), {
      height: window.innerHeight,
      width: window.innerWidth,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
    });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    (window as unknown as { __vv: typeof vv }).__vv = vv;
  });
  await mockAll(page, { payment: 'unset', fundedAfterFaucet: true });
  await page.route(/\/_astro\/pool\.[^/]+\.js$/, (r) =>
    r.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }),
  );
  await page.goto('/ja/');
  await loginWithKey(page, '0c'.repeat(32), JA_LABELS);
  // The faucet step (the mock funds the account after it)
  await page.locator('[data-step="funds"]').getByRole('button').first().click();
  await expect(page.locator('.chat__input')).toBeVisible({ timeout: 30_000 });
}

test('paying directly on a phone: the destination is a small button in the bar, and the caps and the author disclosure stay under the input, also with the keyboard up', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 375, height: 760 });
  await readyDirect(page);

  const note = page.locator('[data-el="route-note"]');
  await expect(note.locator('[data-el="route-caps"]')).toContainText('1 回の預け入れ 1.2 $FLOP');
  await expect(note.locator('[data-el="author-involved"]')).toBeVisible();
  const btn = page.locator('.route-pick__btn');
  await expect(btn).toHaveText(/自動選択/);
  await expect(btn).toHaveAttribute('aria-expanded', 'false');

  // Opens a panel with the choices; focus goes into it, Escape closes it and gives focus back to the button
  await btn.click();
  const panel = page.locator('.route-pick__panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('radio')).toHaveCount(2);
  await expect(panel.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(btn).toBeFocused();

  // Picking a miner closes the panel and names it in the button
  await btn.click();
  await panel.getByRole('radio', { name: /Omakase/ }).click();
  await expect(panel).toBeHidden();
  await expect(btn).toHaveText(/Omakase/);

  // A short screen with the keyboard up (only the visible area shrinks, as on iOS; e2e/keyboard.spec.ts path B): only
  // the privacy part goes, the caps and the disclosure stay
  await page.setViewportSize({ width: 375, height: 500 });
  await page.evaluate(() => {
    const vv = (window as unknown as { __vv: EventTarget & { height: number } }).__vv;
    vv.height = 300;
    vv.dispatchEvent(new Event('resize'));
  });
  await expect(page.locator('html')).toHaveAttribute('data-kb', '');
  // The toasts would cover the input
  for (const b of await page.locator('.toast__x').all()) await b.click({ timeout: 2_000 }).catch(() => undefined);
  await expect(note.locator('[data-el="route-caps"]')).toBeVisible();
  await expect(note.locator('[data-el="author-involved"]')).toBeVisible();
  await expect(note.locator('.route-note__privacy')).toBeHidden();
  const input = await page.locator('.chat__input').boundingBox();
  expect(input?.width ?? 0).toBeGreaterThan(100);
});
