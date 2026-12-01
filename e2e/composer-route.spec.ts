import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll } from './mocks';

// The direct engine chunk is replaced by a fake that connects at once, deposits and answers, so the screen shows
// without a chain. Only the screen is checked here (the engine is covered by the unit tests).
// The steps of the open and of the answer come a moment apart, like the engine's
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
      // Work that holds the page before the first step (the engine decodes and signs on the main thread), then the
      // network reads that come before it
      window.__blockAt = performance.now();
      const until = Date.now() + 800;
      while (Date.now() < until) {}
      await wait(700);
      for (const s of ['verify', 'deposit', 'ack', 'connect']) { t.onStep?.(s); await wait(250); }
      this.active = true;
      this.o.onChange();
    }
    for (const s of ['answer', 'check', 'record']) { t.onStep?.(s); await wait(150); }
    window.__turns = [...(window.__turns ?? []), messages.map((m) => m.content).join(' | ')];
    return { text: 'OK', miner: { id: 'omakase-miner-0002', address: '5GNJqTPyNqANBkUVMN1LPPrxXnFouWXoe2wNSmmEoLctxiZY' }, model: 'qwen/qwen3-14b', channelId: '0x01' };
  }
}`;

async function readyDirect(page: Page, keepDialog = false) {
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
    r.fulfill({ contentType: 'text/javascript', body: DEPOSIT_ENGINE }),
  );
  await page.goto('/ja/');
  await loginWithKey(page, '0c'.repeat(32), JA_LABELS);
  // The faucet step (the mock funds the account after it)
  await page.locator('[data-step="funds"]').getByRole('button').first().click();
  await expect(page.locator('.chat__input')).toBeVisible({ timeout: 30_000 });
  // Once ready, the miner dialog asks where to start, and nothing can be sent before a deposit
  const dialog = page.locator('[data-el="miner-dialog"]');
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.chat__input')).toBeDisabled();
  if (!keepDialog) {
    await dialog.locator('[data-miner="auto"]').click();
    await expect(page.locator('[data-el="deposit-overlay"]')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.chat__input')).toBeEnabled();
  }
}

test('paying directly starts from the miner dialog: choosing deposits, the steps show with a test message that stays out of the chat, then the deposit panel is open with Settle and can be closed', async ({
  page,
}) => {
  test.setTimeout(90_000);
  // When the steps were first drawn (a frame after they are in the page)
  await page.addInitScript(() => {
    new MutationObserver((_, o) => {
      if (!document.querySelector('[data-el="deposit-overlay"]')) return;
      o.disconnect();
      requestAnimationFrame(() => ((window as unknown as { __drawnAt: number }).__drawnAt = performance.now()));
    }).observe(document, { childList: true, subtree: true });
  });
  await readyDirect(page, true);
  const dialog = page.locator('[data-el="miner-dialog"]');
  await expect(dialog.getByRole('heading')).toHaveText('どのマイナーで始めますか');
  await expect(dialog).toContainText('0.069 $FLOP を預け、動作確認のメッセージを 1 回送ります');
  // Every miner with who runs it, and the author's involvement, before anything is signed; the setup step lists none
  await expect(dialog.locator('[data-miner="omakase-miner-0002"]')).toContainText('Omakase のマイナー');
  await expect(dialog.locator('[data-el="author-involved"]').first()).toBeVisible();
  await expect(page.locator('[data-step="direct"] [data-miner]')).toHaveCount(0);
  // No way around it: no "later", and Escape keeps it
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-miner="auto"]').click();
  await expect(dialog).toHaveCount(0);
  // The steps show at once, before the engine reports its first one
  const overlay = page.locator('[data-el="deposit-overlay"]');
  await expect(overlay).toBeVisible({ timeout: 500 });
  await expect(overlay.locator('li[data-state="now"]')).toContainText('マイナーの身元を確かめる');
  // Drawn before the engine's work started, so the click is answered at once
  const at = await page.evaluate(() => {
    const w = window as unknown as { __drawnAt: number; __blockAt: number };
    return { __drawnAt: w.__drawnAt, __blockAt: w.__blockAt };
  });
  expect(at.__drawnAt).toBeLessThan(at.__blockAt);

  // The steps of the deposit, then the test message, each with a turning ring while it runs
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
  await expect(page.locator('.chat__input')).toBeEnabled();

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
  // Nothing deposited again: the dialog comes back and sending waits for it
  await expect(dialog).toBeVisible();
  await expect(page.locator('.chat__input')).toBeDisabled();
});

test('paying directly on a phone: the caps and the author disclosure stay under the input, also with the keyboard up', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 375, height: 760 });
  await readyDirect(page);

  const note = page.locator('[data-el="route-note"]');
  await expect(note.locator('[data-el="route-caps"]')).toContainText('1 回の預け入れ 0.069 $FLOP');
  await expect(note.locator('[data-el="author-involved"]')).toBeVisible();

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
