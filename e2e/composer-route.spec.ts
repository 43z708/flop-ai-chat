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

// A fake that deposits and answers: the steps of the open and of the answer come a moment apart, like the engine's
const DEPOSIT_ENGINE = `
const caps = { turnPlanck: 1n, openPlanck: 69000000000000000n, maxChannelPlanck: 69000000000000000n, topUpPlanck: 1n, budgetPlanck: 276000000000000000n };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export class MinersBusyError extends Error { constructor(w) { super('busy'); this.code = 'MINERS_BUSY'; this.which = w; } }
export class CapsChangedError extends Error { constructor() { super('caps'); this.code = 'CAPS_CHANGED'; } }
export class FundsShortError extends Error { constructor() { super('balance too low'); this.code = 'FUNDS_SHORT'; } }
export const TURNS_PER_CHANNEL = 10;
export class DirectPool {
  active = false;
  settling = false;
  static async connect(o) { const p = new DirectPool(); p.o = o; setTimeout(() => o.onChange(), 10); return p; }
  async caps() { return caps; }
  async loads() { return new Map([['omakase-miner-0002', { seatsFree: 15, seatsTotal: 16 }]]); }
  async models() { return new Map(); }
  status() {
    return {
      ...(this.active ? { activeMinerId: 'omakase-miner-0002' } : {}),
      openPlanck: this.active ? caps.maxChannelPlanck : 0n,
      settling: this.settling ? 1 : 0,
      settlingPlanck: this.settling ? caps.maxChannelPlanck : 0n,
      models: { 'omakase-miner-0002': 'qwen/qwen3-14b' },
    };
  }
  spent() { return 0n; }
  isEnded() { return false; }
  closeActive() {
    if (!this.active) return;
    this.active = false;
    this.settling = true;
    this.o.onChange();
    setTimeout(() => { this.settling = false; this.o.onChange(); }, 400);
  }
  dispose() {}
  async turn(messages, t) {
    if (!this.active) {
      for (const s of ['verify', 'deposit', 'ack', 'connect']) { t.onStep?.(s); await wait(250); }
      this.active = true;
      this.o.onChange();
    }
    for (const s of ['answer', 'check', 'record']) { t.onStep?.(s); await wait(150); }
    window.__turns = [...(window.__turns ?? []), messages.map((m) => m.content).join(' | ')];
    return { text: 'OK', miner: { id: 'omakase-miner-0002', address: '5GNJqTPyNqANBkUVMN1LPPrxXnFouWXoe2wNSmmEoLctxiZY' }, model: 'qwen/qwen3-14b', channelId: '0x01' };
  }
}`;

async function readyDirect(page: Page, engine = FAKE_ENGINE, keepDialog = false) {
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
  await page.route(/\/_astro\/pool\.[^/]+\.js$/, (r) => r.fulfill({ contentType: 'text/javascript', body: engine }));
  await page.goto('/ja/');
  await loginWithKey(page, '0c'.repeat(32), JA_LABELS);
  // The faucet step (the mock funds the account after it)
  await page.locator('[data-step="funds"]').getByRole('button').first().click();
  await expect(page.locator('.chat__input')).toBeVisible({ timeout: 30_000 });
  // Once ready, the miner dialog asks where to start; these tests choose later unless they test the dialog
  const dialog = page.locator('[data-el="miner-dialog"]');
  await expect(dialog).toBeVisible();
  if (!keepDialog) {
    await dialog.getByRole('button', { name: 'あとで選ぶ' }).click();
    await expect(dialog).toHaveCount(0);
  }
}

test('paying directly starts from the miner dialog: choosing deposits, the steps show with a test message that stays out of the chat, then the deposit panel is open with Settle and can be closed', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await readyDirect(page, DEPOSIT_ENGINE, true);
  const dialog = page.locator('[data-el="miner-dialog"]');
  await expect(dialog.getByRole('heading')).toHaveText('どのマイナーで始めますか');
  await expect(dialog).toContainText('0.069 $FLOP を預け、動作確認のメッセージを 1 回送ります');
  await dialog.locator('[data-miner="auto"]').click();
  await expect(dialog).toHaveCount(0);

  // The steps of the deposit, then the test message, each with a turning ring while it runs
  const overlay = page.locator('[data-el="deposit-overlay"]');
  await expect(overlay).toContainText('0.069 $FLOP を預けています');
  await expect(overlay.locator('li[data-state="now"]')).toHaveCount(1);
  await expect(overlay.locator('li[data-state="now"]')).toContainText('動作確認のメッセージを送る', {
    timeout: 10_000,
  });
  await expect(overlay).toHaveCount(0, { timeout: 10_000 });

  // The test message went to the miner but is not in the chat
  expect(await page.evaluate(() => (window as unknown as { __turns: string[] }).__turns)).toEqual([
    'Reply with the single word OK.',
  ]);
  await expect(page.locator('.msg')).toHaveCount(0);

  // The panel is open from the start; × closes it and the labelled button opens it again
  const panel = page.locator('[data-el="deposit-panel"]');
  const fab = page.locator('[data-el="deposit-fab"]');
  await expect(panel).toContainText('Omakase のマイナーと接続中');
  await expect(panel).toContainText('0.069 $FLOP を預けています');
  await expect(fab).toContainText('マイナーと接続中');
  await page.locator('[data-el="deposit-close"]').click();
  await expect(panel).toHaveCount(0);
  await fab.click();
  await expect(panel).toBeVisible();

  // Settle: the button says so while it runs, then goes away
  await panel.getByRole('button', { name: '精算する' }).click();
  await expect(fab).toContainText('精算中');
  await expect(fab).toHaveCount(0, { timeout: 10_000 });
});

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
