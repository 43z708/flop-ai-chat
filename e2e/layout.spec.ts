import { expect, test } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll } from './mocks';

test('the top page is the chat as an app screen: sidebar, the unofficial line, the menu with the footer content, language switch', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/ja/');
  await expect(page.getByRole('heading', { name: 'FLOP のマイナーで動く AI チャット' })).toBeVisible();
  // No test band, header or footer on the chat page; the guide keeps them
  await expect(page.locator('.testbar, .site-header, footer')).toHaveCount(0);
  // Always on screen at the bottom left: the network and that the site is unofficial
  await expect(page.locator('[data-el="unofficial"]')).toBeVisible();
  await expect(page.locator('[data-el="unofficial"]')).toContainText('testnet');
  await expect(page.locator('[data-el="unofficial"]')).toContainText('非公式');
  // No consultation link
  await expect(page.getByRole('link', { name: '個別相談' })).toHaveCount(0);
  // The menu holds the guide, the language, the theme and what the footer says
  const menu = page.locator('.app-menu__panel');
  await expect(menu).toBeHidden();
  await page.locator('.app-menu__btn').click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('link', { name: 'ガイド' })).toHaveAttribute('href', '/ja/guide');
  await expect(menu.getByRole('link', { name: 'English' })).toHaveAttribute('href', '/');
  await expect(menu.locator('[data-theme-toggle]')).toBeVisible();
  await expect(menu).toContainText('kiyocrypt が個人で作っている非公式のツール');
  await expect(menu).toContainText('FLOP Labs とは関係がありません');
  await expect(menu).toContainText('© 2026 kiyocrypt');
  await expect(menu.getByRole('link', { name: 'このサイトについて' })).toHaveAttribute('href', '/ja/guide#about');
  await expect(menu.getByRole('link', { name: 'ソースコード（GitHub）' })).toHaveAttribute(
    'href',
    'https://github.com/43z708/flop-ai-chat',
  );
  await expect(menu.getByText('コミット:')).toBeVisible();
  await expect(menu.locator('.site-footer__brand')).toContainText('unofficial, by kiyocrypt');
  // Escape and a click outside close it
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.locator('.app-menu__btn').click();
  await page.locator('.chat-gate h1').click();
  await expect(menu).toBeHidden();
  // The mark is inline SVG (no image file), hidden from assistive technology; the brand's name says unofficial
  await expect(page.locator('img')).toHaveCount(0);
  const brand = page.locator('.app__side .brand');
  await expect(brand.locator('svg.brand__mark')).toHaveAttribute('aria-hidden', 'true');
  await expect(brand).toHaveAccessibleName(/FLOP AI Chat/);
  await expect(brand).toHaveAccessibleName(/unofficial|非公式/);
  await expect(page).toHaveTitle(/FLOP AI Chat — unofficial, by kiyocrypt$/);
  // The tagline and the unofficial wording are both visible on the logged-out page
  await expect(page.locator('[data-el="tagline"]')).toContainText('Built for the FLOP ecosystem');
  await expect(page.locator('[data-el="tagline"]')).toContainText('オープンソースの非公式ツールです。');
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'FLOP AI Chat');
  // The guide keeps the header (with the language switch to the same page), the test band and the footer
  await page.goto('/guide');
  await expect(page.getByRole('link', { name: '日本語' })).toHaveAttribute('href', '/ja/guide');
  await expect(page.locator('.testbar')).toContainText('Unofficial');
  await expect(page.locator('footer .site-footer__brand')).toContainText('unofficial, by kiyocrypt');
  expect(state.unexpected).toEqual([]);
});

test('guide: table of contents, links to official FLOP, login entry', async ({ page }) => {
  const state = await mockAll(page);
  await page.goto('/ja/guide');
  await expect(page.getByRole('heading', { name: 'ガイド', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation').getByRole('link', { name: 'ガイド' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // The headings the table of contents links to exist
  for (const href of await page.locator('.guide__toc a').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) {
    await expect(page.locator(href)).toBeVisible();
  }
  // Links to official FLOP open in a new tab and send no referrer
  const flopLinks = page.locator('#links a');
  await expect(flopLinks).toHaveCount(7);
  for (const a of await flopLinks.all()) {
    await expect(a).toHaveAttribute('href', /^https:\/\//);
    await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(page.locator('#faq')).toContainText('報酬やエアドロップについて何も約束しません');
  // About this site: independence, interests, DMs and where to enter the key, what is not promised
  const about = page.locator('#about');
  await expect(about).toContainText('kiyocrypt が個人で作っている非公式のツール');
  await expect(about).toContainText('マイナーを選ぶのは FLOP のゲートウェイで、このサイトは選びません');
  await expect(about).toContainText('flop.kiyo-tech.com のログイン画面だけ');
  await expect(about).toContainText('何も約束しません');
  // Links for verifying the author (X and GitHub). They open in a new tab and send no referrer. No support over DM
  await expect(about).toContainText('DM でのサポートはありません');
  const authorX = about.locator('a[href="https://x.com/kiyocrypt"]');
  const authorGh = about.locator('a[href="https://github.com/43z708"]');
  await expect(authorX).toHaveCount(1);
  await expect(authorGh).toHaveCount(1);
  for (const a of [authorX, authorGh]) {
    await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(a).toHaveAttribute('target', '_blank');
  }
  await page.locator('#start').getByRole('button', { name: '新しく鍵を作る' }).click();
  await expect(page.locator('dialog.login [data-step="save"]')).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test('the display theme can be chosen (auto -> light -> dark) and persists across reloads', async ({ page }) => {
  await mockAll(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  // The guide has the toggle in its header (on the chat page it is in the menu)
  await page.goto('/guide');
  const html = page.locator('html');
  const toggle = page.locator('[data-theme-toggle]');
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  // Auto: dark if the OS is dark
  await expect(html).not.toHaveAttribute('data-theme', /.+/);
  await expect(toggle).toHaveAttribute('aria-label', 'Theme: Auto');
  expect(await bg()).toBe('rgb(20, 17, 15)');

  // Choosing light gives light even when the OS is dark
  await toggle.click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(toggle).toHaveAttribute('aria-label', 'Theme: Light');
  expect(await bg()).toBe('rgb(244, 239, 234)');

  // Persists across reloads
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');

  // Dark -> auto
  await page.emulateMedia({ colorScheme: 'light' });
  await toggle.click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).toBe('rgb(20, 17, 15)');
  await toggle.click();
  await expect(html).not.toHaveAttribute('data-theme', /.+/);
  expect(await bg()).toBe('rgb(244, 239, 234)');
});

test.describe('browser primary language is Japanese', () => {
  test.use({ locale: 'ja-JP' });
  test('opening an English page from outside goes to the same page under /ja/; switching within the site stays in English; nothing is stored', async ({
    page,
  }) => {
    // A first visit: nothing remembered (mockAll otherwise remembers the credits as the payment method)
    const state = await mockAll(page, { payment: 'unset' });
    await page.goto('/');
    await expect(page).toHaveURL(/\/ja\/$/);
    await page.goto('/guide#faq');
    await expect(page).toHaveURL(/\/ja\/guide#faq$/);
    // The language switch (an in-site link) does not redirect
    await page.getByRole('link', { name: 'English' }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await expect(page.getByRole('heading', { name: 'Guide', level: 1 })).toBeVisible();
    // ?lang=en does not redirect either
    await page.goto('/guide?lang=en');
    await expect(page).toHaveURL(/\/guide\?lang=en$/);
    expect(await page.evaluate(() => [document.cookie, localStorage.length])).toEqual(['', 0]);
    expect(state.unexpected).toEqual([]);
  });
});

test('if the browser primary language is English, stay in English', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('the logged-out page shows the tagline together with the unofficial wording (en)', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await expect(page.locator('[data-el="tagline"]')).toBeVisible();
  await expect(page.locator('[data-el="tagline"]')).toContainText('Built for the FLOP ecosystem');
  await expect(page.locator('[data-el="tagline"]')).toContainText('unofficial');
  await expect(page.locator('[data-el="unofficial"]')).toContainText('Unofficial');
  await page.locator('.app-menu__btn').click();
  await expect(page.locator('.app-menu__panel .site-footer__brand')).toContainText('unofficial, by kiyocrypt');
  await expect(page.locator('.app-menu__panel')).toContainText('Not affiliated');
});

for (const [name, size, path, word] of [
  ['phone 360px', { width: 360, height: 740 }, '/', /unofficial/i],
  ['desktop 1280px', { width: 1280, height: 800 }, '/', /unofficial/i],
  ['phone 360px (ja)', { width: 360, height: 740 }, '/ja/', /非公式/],
  ['desktop 1280px (ja)', { width: 1280, height: 800 }, '/ja/', /非公式/],
] as const) {
  test(`the unofficial line is on screen at ${name} (sidebar; top bar on phones), and the guide's band shows it`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await mockAll(page);
    await page.goto(path);
    const line = page.locator('[data-el="unofficial"]');
    await expect(line).toContainText(word);
    if (size.width < 761) {
      // Phones: the top bar carries it while the drawer is closed, logged in or not
      await expect(page.locator('.app__note--top')).toBeVisible();
      await expect(page.locator('.app__note--top')).toContainText(word);
      await expect(page.locator('.app__note--top')).toContainText('testnet');
      await loginWithKey(page, '0d'.repeat(32), path === '/' ? undefined : JA_LABELS);
      await expect(page.locator('.app__note--top')).toBeInViewport();
      await page.locator('[data-app-open]').click();
      // The drawer is modal: the conversation behind it is inert
      await expect(page.locator('.app__side')).toHaveAttribute('aria-modal', 'true');
      expect(await page.locator('.app__main').evaluate((e) => (e as HTMLElement).inert)).toBe(true);
    }
    await expect(line).toBeVisible();
    await page.goto(path === '/' ? '/guide' : '/ja/guide');
    const shown = page.locator('.testbar__off:visible, .testbar__short:visible');
    await expect(shown).toHaveCount(1);
    await expect(shown).toContainText(word);
    await expect(page.locator('footer .site-footer__brand')).toBeVisible();
  });
}

test('the favicon and the OG image are served, and the OG meta is present', async ({ page, request }) => {
  await mockAll(page);
  await page.goto('/');
  const fav = await request.get('/favicon.svg');
  expect(fav.status()).toBe(200);
  expect(await fav.text()).toContain('<svg');
  const og = await request.get('/og.png');
  expect(og.status()).toBe(200);
  expect(og.headers()['content-type']).toContain('image/png');
  const png = await og.body();
  // PNG header: width and height are big-endian at bytes 16 and 20
  expect(png.readUInt32BE(16)).toBe(1200);
  expect(png.readUInt32BE(20)).toBe(630);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/og\.png$/);
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute('content', '1200');
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute('content', '630');
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute('content', /Unofficial, by kiyocrypt/);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
});

test('logged in on a wide screen, the chat fills the screen beside the sidebar; the bar is one slim line and the input stays at the bottom', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockAll(page);
  await page.goto('/ja/');
  await loginWithKey(page, '0b'.repeat(32), JA_LABELS);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  const bar = page.locator('.chat__status');
  await expect(bar.locator('[data-el="budget-remaining"]')).toHaveText('20,000');

  const box = await page.evaluate(() => {
    const chat = document.querySelector('.chat')!.getBoundingClientRect();
    const side = document.querySelector('.app__side')!.getBoundingClientRect();
    return {
      top: chat.top,
      bottom: chat.bottom,
      left: chat.left,
      right: chat.right,
      sideRight: side.right,
      sideBottom: side.bottom,
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
      scrollY: window.scrollY,
    };
  });
  // From the top to the bottom of the screen, right of the sidebar; the page itself never scrolls
  expect(box.scrollY).toBe(0);
  expect(box.top).toBeLessThanOrEqual(1);
  expect(Math.abs(box.bottom - box.vh)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.left - box.sideRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.right - box.vw)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.sideBottom - box.vh)).toBeLessThanOrEqual(1);
  // The input is on the first screen, at the bottom
  const input = page.getByRole('textbox', { name: '何でも聞いてみてください' });
  await expect(input).toBeInViewport();
  // Closed, the bar is slim and names the payment method; "Details" opens the wallet balance, "Change" the payment cards
  expect((await bar.boundingBox())!.height).toBeLessThan(110);
  await expect(bar.locator('[data-el="pay-current"]')).toContainText('支払い方法無料クレジット');
  await expect(bar.locator('[data-el="wallet-balance"]')).toBeHidden();
  await bar.getByRole('button', { name: '$FLOP 残高を見る' }).click();
  await expect(bar.locator('[data-el="wallet-balance"]')).toBeVisible();
  await bar.getByRole('button', { name: '切り替える' }).click();
  await expect(bar.getByRole('radio', { name: /^無料クレジット/ })).toBeVisible();
  // The unofficial line stays on screen
  await expect(page.locator('[data-el="unofficial"]')).toBeInViewport();
});
