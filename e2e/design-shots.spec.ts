// Screenshots for visual comparison (design review). All external traffic is mocked; nothing is written to the real network.
// Does nothing when DESIGN_SHOTS_DIR is unset (verify.sh does not take these).
//   DESIGN_SHOTS_DIR=<output dir> [DESIGN_LANG=ja|en] playwright test e2e/design-shots.spec.ts
// Role: tour.spec.ts captures one screen per FLOP-side state (for AI UX review); this file captures whole-page looks for design review.
// Never capture a screen that shows the secret key (the key creation / backup step).
import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll, openLogin, type MockState } from './mocks';

const DIR = process.env.DESIGN_SHOTS_DIR;
test.skip(!DIR, 'Skipped unless DESIGN_SHOTS_DIR is set');
const LANG = (process.env.DESIGN_LANG ?? 'ja') as 'ja' | 'en';
test.use({ locale: LANG === 'ja' ? 'ja-JP' : 'en-US' });

const KEY = '0a'.repeat(32);
const VIEWPORTS = { pc: { width: 1280, height: 860 }, sp: { width: 390, height: 844 } } as const;
const base = LANG === 'ja' ? '/ja' : '';

const RICH_JA = `FLOP は、AI の推論を売り買いする市場です。

- マイナーが GPU で推論を行い、
- バリデーターが仕事の正しさを確かめます。

簡単に動かすには次のようにします。

\`\`\`ts
const answer = await ask('FLOP とは？');
console.log(answer.text);
\`\`\`

詳しくは [FLOP Network](https://flop.network/) を読んでください。`;
const RICH_EN = `FLOP is a marketplace for AI inference.

- Miners run the inference on GPUs.
- Validators check that the work was done.

To try it:

\`\`\`ts
const answer = await ask('What is FLOP?');
console.log(answer.text);
\`\`\`

Read more at [FLOP Network](https://flop.network/).`;

const T =
  LANG === 'ja'
    ? {
        claim: 'クレジットを受け取る',
        faucet: 'faucet から無料で受け取る',
        ask: '質問する',
        q: 'FLOP とは何ですか',
      }
    : {
        claim: 'Get credits',
        faucet: 'Get free $FLOP',
        ask: 'Ask',
        q: 'What is FLOP?',
      };

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

for (const scheme of ['light', 'dark'] as const) {
  for (const [vp, size] of Object.entries(VIEWPORTS)) {
    test(`design ${scheme}-${vp}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const shot = async (name: string, opts: { full?: boolean; top?: boolean } = {}) => {
        const inChat = ['chat-conversation', 'chat-error', 'chat-waiting'].includes(name);
        if (inChat && vp === 'sp') {
          // On phones the whole page scrolls; scroll so the newest question is at the top
          await page.evaluate(() => {
            const u = Array.from(document.querySelectorAll<HTMLElement>('.msg--user')).at(-1)!;
            window.scrollTo(0, u.getBoundingClientRect().top + window.scrollY - 130);
          });
        } else if (opts.top !== false && !name.startsWith('guide-about') && !name.startsWith('footer'))
          await page.evaluate(() => window.scrollTo(0, 0));
        await settle(page);
        await page.screenshot({ path: `${DIR}/${name}-${scheme}-${vp}.png`, fullPage: opts.full ?? false });
      };
      const fresh = async (setup: (s: MockState) => void = () => {}) => {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        const s = await mockAll(page);
        setup(s);
        return s;
      };

      // Advance the clock past the limit of 2 sends per minute
      await page.clock.install();

      // 1. Before login
      await fresh();
      await page.goto(`${base}/`);
      await expect(page.locator('[data-el="upstream"]')).toHaveAttribute('data-kind', 'available');
      await shot('chat-gate');
      if (vp === 'sp') {
        await page.setViewportSize({ width: 360, height: 800 });
        await settle(page);
        await page.screenshot({
          path: `${DIR}/header360-out-${scheme}-sp.png`,
          clip: { x: 0, y: 0, width: 360, height: 200 },
        });
        await page.setViewportSize(size);
      }

      // 2. Login dialog (a step where no key is shown)
      await openLogin(page);
      await expect(page.locator('dialog.login')).toBeVisible();
      await shot('dialog');
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog.login')).not.toBeVisible();

      // 3. Setup: faucet refuses at its limit -> funds received -> credits
      const s = await fresh((st) => {
        st.faucetRefusal = {
          status: 429,
          body: {
            error: 'This network already received a grant today.',
            reason: 'ip_daily_limit',
            action: 'retry_later',
            retryAfterSeconds: 7500,
          },
        };
        st.reply = LANG === 'ja' ? RICH_JA : RICH_EN;
      });
      await page.goto(`${base}/`);
      await loginWithKey(page, KEY, LANG === 'ja' ? JA_LABELS : undefined);
      const funds = page.locator('[data-step="funds"]');
      await expect(funds).toBeVisible();
      await shot('chat-setup-first');
      await funds.getByRole('button', { name: T.faucet }).click();
      await expect(funds).toHaveAttribute('data-status', 'error');
      await shot('chat-setup-error');
      s.faucetRefusal = undefined;
      await funds.getByRole('button', { name: T.faucet }).click();
      await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
      await shot('chat-setup', { full: true });

      // 4. Credits (always for a model with tools; the switch under the input is on by default) -> ready
      const claim = page.locator('[data-step="claim"]');
      await claim.getByRole('button', { name: T.claim }).click();
      const input = page.getByRole('textbox').last();
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await shot('chat-ready');

      // 5. Waiting for a reply -> conversation
      let release!: () => void;
      s.chatGate = new Promise<void>((r) => (release = r));
      await input.fill(T.q);
      await input.press('Enter');
      await expect(page.locator('[data-el="phase"]')).toBeVisible();
      await shot('chat-waiting');
      release();
      await expect(page.locator('[data-el="tool-traces"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.msg--assistant').last().locator('.md a')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-el="phase"]')).toHaveCount(0, { timeout: 15_000 });
      await page.evaluate(() => {
        const v = document.querySelector<HTMLElement>('.chat__viewport')!;
        const u = Array.from(document.querySelectorAll<HTMLElement>('.msg--user')).at(-1)!;
        v.scrollTop = u.getBoundingClientRect().top - v.getBoundingClientRect().top + v.scrollTop - 24;
      });
      await shot('chat-conversation');

      // 6. Error (the model is not responding on the FLOP side)
      await page.clock.fastForward(70_000);
      s.chatError = { status: 503, body: { error: "no admitted miner for model 'qwen/qwen3-8b'" } };
      await input.fill(LANG === 'ja' ? 'もう一度聞きます' : 'Asking again');
      await input.press('Enter');
      await expect(page.locator('.msg__error').first()).toBeVisible({ timeout: 15_000 });
      await shot('chat-error');

      // 7. Account menu
      await page.locator('[data-el="acct-menu"] > summary').click();
      await expect(page.locator('.account__panel')).toBeVisible();
      await shot('account-menu');
      if (vp === 'sp') {
        await page.setViewportSize({ width: 360, height: 800 });
        await settle(page);
        await page.locator('[data-el="acct-menu"] > summary').click();
        await page.screenshot({
          path: `${DIR}/header360-in-${scheme}-sp.png`,
          clip: { x: 0, y: 0, width: 360, height: 200 },
        });
        await page.setViewportSize(size);
      }

      // 8. Guide
      await fresh();
      await page.goto(`${base}/guide`);
      await shot('guide-top');
      await page.locator('#about').scrollIntoViewIfNeeded();
      await page.evaluate(() => document.getElementById('about')!.scrollIntoView());
      await shot('guide-about');
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page
        .locator('.site-footer details')
        .first()
        .evaluate((d) => ((d as HTMLDetailsElement).open = true));
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await shot('footer-open');
    });
  }
}
