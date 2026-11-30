// Layout at phone width (docs/verification.md: check the UI on both desktop and phone). All external traffic is mocked.
import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll } from './mocks';

const KEY = '0b'.repeat(32);
const VIEW = { width: 390, height: 844 };
const UNAVAILABLE = { status: 503, body: { error: 'wallet_enrollment_unavailable' } };

test.use({ viewport: VIEW });

const L = {
  ja: {
    path: '/ja/',
    faucet: 'faucet から無料で受け取る',
    claim: 'クレジットを受け取る',
    more: '$FLOP 残高を見る',
    less: '詳細を閉じる',
    input: '何でも聞いてみてください',
    labels: JA_LABELS,
  },
  en: {
    path: '/',
    faucet: 'Get free $FLOP',
    claim: 'Get credits',
    more: 'Show $FLOP balance',
    less: 'Hide details',
    input: 'Ask anything',
    labels: undefined,
  },
} as const;

/** Does not overflow horizontally */
async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const lang of ['ja', 'en'] as const) {
  const l = L[lang];

  test(`phone ${lang}: the pre-login status text uses the full width and does not overflow`, async ({ page }) => {
    const state = await mockAll(page);
    state.offer = UNAVAILABLE;
    await page.goto(l.path);
    const line = page.locator('[data-el="upstream"]');
    await expect(line).toHaveAttribute('data-kind', 'refused');
    const lineBox = await line.boundingBox();
    const textBox = await line.locator('p').boundingBox();
    expect(lineBox).not.toBeNull();
    expect(textBox).not.toBeNull();
    // The description is not placed beside the button; it uses the full row width
    expect(textBox!.width).toBeGreaterThan(lineBox!.width - 40);
    await noOverflow(page);
    expect(state.unexpected).toEqual([]);
  });

  test(`phone ${lang}: during setup the balance section and chat history are collapsed, and after receiving credits the input fits in the first screen`, async ({
    page,
  }) => {
    const state = await mockAll(page);
    await page.goto(l.path);
    await loginWithKey(page, KEY, l.labels);

    // During setup: the top balance section is hidden (step 2 shows the balance). Chat history is collapsed
    await expect(page.locator('[data-step="funds"]')).toBeVisible();
    await expect(page.locator('.chat__status')).toBeHidden();
    // The history and the menu are in a drawer, opened from the top bar
    const open = page.locator('[data-app-open]');
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#chat-history')).toBeHidden();
    await open.click();
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#chat-history')).toBeVisible();
    await expect(page.locator('[data-el="unofficial"]')).toBeVisible();
    await page.locator('.app__drawer-close').click();
    await expect(page.locator('#chat-history')).toBeHidden();
    await noOverflow(page);

    // Once the faucet step is done, the step 2 description collapses
    const funds = page.locator('[data-step="funds"]');
    await funds.getByRole('button', { name: l.faucet }).click();
    await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
    await expect(funds.locator('.setup-step__body')).toBeHidden();

    // Receive credits (the longest case: the model is not in the current list, so a notice shows)
    state.unlisted = ['qwen/qwen3-8b'];
    const claim = page.locator('[data-step="claim"]');
    await claim.getByRole('button', { name: l.claim }).click();

    // After receiving: show remaining, expiry and model; the $FLOP balance and payment methods open under "details"
    const bar = page.locator('.chat__status');
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await expect(bar.locator('[data-el="model-unlisted"]')).toBeVisible({ timeout: 15_000 });
    await expect(bar.locator('[data-el="wallet-balance"]')).toBeHidden();
    const more = bar.getByRole('button', { name: l.more });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    const less = bar.getByRole('button', { name: l.less });
    await expect(less).toHaveAttribute('aria-expanded', 'true');
    await expect(bar.locator('[data-el="wallet-balance"]')).toBeVisible();
    await noOverflow(page);
    await less.click();

    // The input fits in the first screen (from the top of the page, without scrolling)
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const input = page.getByRole('textbox', { name: l.input });
    await expect(input).toBeVisible();
    const box = await input.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(VIEW.height);
    // Under the input: the tools switch on the left and the send button on the right, both on the first screen and
    // inside the width
    const chip = page.locator('[data-el="tools-chip"]');
    const sendBtn = page.locator('.chat__send');
    for (const el of [chip, sendBtn]) {
      const b = (await el.boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(box!.y + box!.height - 1);
      expect(b.y + b.height).toBeLessThanOrEqual(VIEW.height);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(VIEW.width);
    }
    expect((await chip.boundingBox())!.x).toBeLessThan((await sendBtn.boundingBox())!.x);
    // Touch targets are at least 44 px tall (docs/design.md). The send button is drawn that tall; the chip is drawn
    // smaller, and its hit area extends past its edge, so check that taps 44 px apart (centred) still land on it
    expect((await sendBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const hits = await chip.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      return [cy - 21.5, cy + 21.5].map((y) => e.contains(document.elementFromPoint(cx, y)));
    });
    expect(hits).toEqual([true, true]);
    await noOverflow(page);
    expect(state.unexpected).toEqual([]);
  });
}

// Phone widths of 360 and 390: the new guide glossary, its table-of-contents chip, and the longest setup text must not overflow
for (const width of [360, 390] as const) {
  for (const lang of ['ja', 'en'] as const) {
    const l = L[lang];

    test(`phone ${width} ${lang}: the guide glossary and its table-of-contents chip fit the width`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await mockAll(page);
      await page.goto(`${l.path}guide`);
      const chip = page.locator('.guide__toc').getByRole('link', { name: lang === 'ja' ? '用語の説明' : 'Glossary' });
      await expect(chip).toBeVisible();
      await noOverflow(page);
      await chip.click();
      const section = page.locator('#glossary');
      await expect(section.locator('dt')).toHaveCount(11);
      for (const dt of await section.locator('dt').all()) {
        await dt.scrollIntoViewIfNeeded();
        const box = await dt.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      for (const dd of await section.locator('dd').all()) {
        const box = await dd.boundingBox();
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      await noOverflow(page);
    });

    test(`phone ${width} ${lang}: the setup screen with the faucet refused (the longest wording) does not overflow`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const state = await mockAll(page);
      state.faucetRefusal = {
        status: 429,
        body: { error: 'This network already received a grant today.', reason: 'ip_daily_limit', action: 'wait' },
      };
      await page.goto(l.path);
      await loginWithKey(page, KEY, l.labels);
      const funds = page.locator('[data-step="funds"]');
      await funds.getByRole('button', { name: l.faucet }).click();
      await expect(funds.locator('[data-el="funds-alt"]')).toBeVisible({ timeout: 15_000 });
      await noOverflow(page);
      const box = await funds.locator('[data-el="funds-alt"]').boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    });
  }
}
