// Screenshots for AI UI verification (scripts/ui-check.sh). All external traffic is mocked.
// Does nothing when UI_TOUR_DIR is unset (verify.sh does not take these).
import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll, openKeyEntry, openLogin, type MockState } from './mocks';

const DIR = process.env.UI_TOUR_DIR;
test.skip(!DIR, 'Skipped unless UI_TOUR_DIR is set');

const KEY = '0a'.repeat(32);
const UNAVAILABLE = {
  status: 503,
  body: { error: 'wallet_enrollment_unavailable', message: 'Wallet enrollment is temporarily unavailable.' },
};
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, mobile: { width: 390, height: 844 } } as const;

type Lang = 'en' | 'ja';
const shot = (page: Page, name: string) => page.screenshot({ path: `${DIR}/${name}.png`, fullPage: true });
const login = (page: Page, lang: Lang) => loginWithKey(page, KEY, lang === 'ja' ? JA_LABELS : undefined);
const fundsButton = (lang: Lang) => (lang === 'ja' ? 'faucet から無料で受け取る' : 'Get free $FLOP');

async function open(page: Page, lang: Lang, setup: (s: MockState) => void = () => {}) {
  const state = await mockAll(page);
  setup(state);
  await page.goto(lang === 'ja' ? '/ja/' : '/');
  return state;
}

for (const lang of ['ja', 'en'] as const) {
  for (const [vp, size] of Object.entries(VIEWPORTS)) {
    for (const scheme of ['light', 'dark'] as const) {
      const tag = `${lang}-${vp}-${scheme}`;

      test(`tour ${tag}`, async ({ page }) => {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme });

        // 1. Before login (FLOP refuses search)
        await open(page, lang, (s) => (s.offer = UNAVAILABLE));
        await expect(page.locator('[data-el="upstream"]')).toHaveAttribute('data-kind', 'refused');
        await shot(page, `${tag}-01-loggedout-refused`);

        // 2. Before login (cannot be checked)
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await open(page, lang, (s) => (s.offer = { status: 0 }));
        await expect(page.locator('[data-el="upstream"]')).toHaveAttribute('data-kind', 'unknown');
        await shot(page, `${tag}-02-loggedout-unknown`);

        // 3. Setup: faucet refuses at its limit (wait time, same network, other ways to receive)
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        const s3 = await open(page, lang, (s) => {
          s.offer = UNAVAILABLE;
          s.faucetRefusal = {
            status: 429,
            body: {
              error: 'This network already received a grant today.',
              reason: 'ip_daily_limit',
              action: 'retry_later',
              retryAfterSeconds: 7500,
            },
          };
        });
        await login(page, lang);
        const funds = page.locator('[data-step="funds"]');
        await funds.getByRole('button', { name: fundsButton(lang) }).click();
        await expect(funds).toHaveAttribute('data-status', 'error');
        await shot(page, `${tag}-03-setup-faucet-wait`);

        // 4. Setup: faucet passed but tools credits are refused (credits without tools will be received)
        s3.faucetRefusal = undefined;
        await funds.getByRole('button', { name: fundsButton(lang) }).click();
        await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
        await shot(page, `${tag}-04-setup-tools-refused`);

        // 5. After receiving: the model is not in the current list
        s3.unlisted = ['qwen/qwen2.5-0.5b-instruct'];
        const claim = page.locator('[data-step="claim"]');
        await claim.getByRole('button', { name: lang === 'ja' ? 'クレジットを受け取る' : 'Get credits' }).click();
        await expect(page.locator('.chat__status [data-el="model-unlisted"]')).toBeVisible({ timeout: 15_000 });
        await shot(page, `${tag}-05-ready-model-unlisted`);
        // No unmocked requests (nothing was sent to the real FLOP)
        expect(s3.unexpected).toEqual([]);
      });
    }
  }
}

// Phone software keyboard equivalent (screen height shrunk by 43%) and landscape. Capture only the visible area (not fullPage).
// This is not a real device keyboard (docs/verification.md, "Only on a real device").
const SHOTS = [
  { tag: 'keyboard', size: { width: 390, height: 844 }, shrunk: 481 },
  { tag: 'landscape', size: { width: 844, height: 390 }, shrunk: 222 },
] as const;
for (const lang of ['ja', 'en'] as const) {
  for (const v of SHOTS) {
    test(`tour ${lang}-${v.tag}`, async ({ page }) => {
      const tag = `${lang}-mobile-light-${v.tag}`;
      await page.setViewportSize(v.size);
      const state = await open(page, lang);
      // 1. Login dialog (key paste). Shrink to the height with the keyboard up
      await openLogin(page);
      const dialog = page.locator('dialog.login');
      await openKeyEntry(page, lang === 'ja' ? JA_LABELS : undefined);
      await dialog.locator('#login-key').focus();
      await page.setViewportSize({ width: v.size.width, height: v.shrunk });
      await page.screenshot({ path: `${DIR}/${tag}-06-login-key.png` });
      await page.keyboard.press('Escape');
      await page.setViewportSize(v.size);
      // 2. Chat input
      await login(page, lang);
      await page
        .locator('[data-step="funds"]')
        .getByRole('button', { name: fundsButton(lang) })
        .click();
      await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
      const claim = page.locator('[data-step="claim"]');
      await claim.getByRole('button', { name: lang === 'ja' ? 'クレジットを受け取る' : 'Get credits' }).click();
      const box = page.locator('.chat__input');
      await expect(box).toBeVisible({ timeout: 15_000 });
      await box.focus();
      await page.setViewportSize({ width: v.size.width, height: v.shrunk });
      await page.screenshot({ path: `${DIR}/${tag}-07-chat-input.png` });
      expect(state.unexpected).toEqual([]);
    });
  }
}
