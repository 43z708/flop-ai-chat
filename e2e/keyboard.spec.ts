// Phone software keyboard, orientation and text zoom. All external traffic is mocked.
// The emulator does not show a software keyboard. These tests check the equivalent states:
//   A. The layout viewport shrinks (same as Chrome 108+ with interactive-widget=resizes-content): shrink the window height
//   B. Only the visual viewport shrinks (iOS Safari and others): replace window.visualViewport and fire resize (the path in src/scripts/viewport.ts)
// Only on a real device is listed in docs/verification.md, "Only on a real device".
import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginWithKey, mockAll, openKeyEntry, openLogin, type MockState } from './mocks';

const KEY = '0c'.repeat(32);
const SIZES = [
  { name: '390x844', width: 390, height: 844 },
  { name: '360x740', width: 360, height: 740 },
] as const;
/** Keyboard height as a fraction of the screen height (real devices: about 40-45%) */
const KEYBOARD = 0.43;

/** Log in, finish the faucet and credits steps, and get to the point where the input box shows */
async function toReady(page: Page): Promise<MockState> {
  const state = await mockAll(page);
  await page.goto('/');
  await loginWithKey(page, KEY);
  const funds = page.locator('[data-step="funds"]');
  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(input(page)).toBeVisible({ timeout: 15_000 });
  return state;
}

const input = (page: Page) => page.getByRole('textbox', { name: 'Ask anything' });
const send = (page: Page) => page.getByRole('button', { name: 'Ask', exact: true });

/** The input row (.chat__composer) does not overflow the screen width (its parent clips it, so it never shows as page horizontal scroll) */
async function composerFits(page: Page) {
  const r = await page.locator('.chat__composer').evaluate((e) => ({
    right: e.getBoundingClientRect().right,
    left: e.getBoundingClientRect().left,
    w: window.innerWidth,
  }));
  expect(r.left).toBeGreaterThanOrEqual(0);
  expect(r.right).toBeLessThanOrEqual(r.w);
}

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The element fits in the visible area (0 to bottom) */
async function within(el: Locator, bottom: number) {
  const box = await el.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(-0.5);
  expect(box!.y + box!.height).toBeLessThanOrEqual(bottom + 0.5);
}

/** Add enough chat content to put the input box in its sticky, stuck-to-the-bottom state */
async function makeLongPage(page: Page, scrollY = 300) {
  await page.evaluate((y) => {
    const spacer = document.createElement('div');
    spacer.style.height = '3000px';
    document.querySelector('.chat__viewport')!.appendChild(spacer);
    window.scrollTo(0, y);
  }, scrollY);
}

/** Replace window.visualViewport to simulate only the visible area shrinking because of the keyboard. Inject before the page loads */
async function stubVisualViewport(page: Page) {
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
}
async function setVisible(page: Page, height: number, offsetTop = 0) {
  await page.evaluate(
    ([h, t]) => {
      const vv = (window as unknown as { __vv: EventTarget & { height: number; offsetTop: number } }).__vv;
      vv.height = h!;
      vv.offsetTop = t!;
      vv.dispatchEvent(new Event('resize'));
    },
    [height, offsetTop],
  );
}

for (const size of SIZES) {
  test.describe(`phone ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });
    const shrunk = Math.round(size.height * (1 - KEYBOARD));

    test('A. layout viewport shrinks (keyboard equivalent): the input and send button are visible, sending works, nothing overflows', async ({
      page,
    }) => {
      const state = await toReady(page);
      await makeLongPage(page);
      await input(page).focus();
      await page.setViewportSize({ width: size.width, height: shrunk });
      await expect(input(page)).toBeInViewport({ ratio: 1 });
      await input(page).fill('hello');
      await expect(send(page)).toBeInViewport({ ratio: 1 });
      await within(input(page), shrunk);
      await within(send(page), shrunk);
      // The tools switch shares the row under the input with the send button
      await within(page.locator('[data-el="tools-chip"]'), shrunk);
      await composerFits(page);
      await noOverflow(page);
      await send(page).click();
      // The message reached the gateway (tools are on by default, so it may take a second request for the answer)
      await expect.poll(() => state.chats.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      expect(state.unexpected).toEqual([]);
    });

    test('B. only the visual viewport shrinks (iOS equivalent): the input sticks above the keyboard and the send button is clickable', async ({
      page,
    }) => {
      await stubVisualViewport(page);
      const state = await toReady(page);
      await makeLongPage(page);
      await expect(page.locator('html')).not.toHaveAttribute('data-kb', /.*/);
      const before = await input(page).boundingBox();
      expect(before!.y + before!.height).toBeGreaterThan(shrunk); // Without the fix, this position would be under the keyboard
      await input(page).focus();
      await setVisible(page, shrunk);
      await expect(page.locator('html')).toHaveAttribute('data-kb', '');
      await within(input(page), shrunk);
      await within(send(page), shrunk);
      // The tools switch shares the row under the input with the send button
      await within(page.locator('[data-el="tools-chip"]'), shrunk);
      await input(page).fill('hello');
      await send(page).click();
      // The message reached the gateway (tools are on by default, so it may take a second request for the answer)
      await expect.poll(() => state.chats.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      // When the keyboard closes, remove the variable
      await setVisible(page, size.height);
      await expect(page.locator('html')).not.toHaveAttribute('data-kb', /.*/);
      expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--kb'))).toBe('');
      expect(state.unexpected).toEqual([]);
    });

    test('login dialog (layout viewport shrinks): the key input and primary button are reachable by scrolling, and the dialog scrolls internally', async ({
      page,
    }) => {
      await mockAll(page);
      await page.goto('/');
      await openLogin(page);
      const dialog = page.locator('dialog.login');
      await openKeyEntry(page);
      const field = dialog.getByRole('textbox', { name: 'Secret key (64 hex characters)' });
      await field.focus();
      // Shrink until the step content is taller than the dialog (close to a phone in landscape)
      const tiny = 300;
      await page.setViewportSize({ width: size.width, height: tiny });
      const box = await dialog.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(-0.5);
      expect(box!.y + box!.height).toBeLessThanOrEqual(tiny + 0.5);
      const scrollable = await dialog.evaluate((d) => d.scrollHeight > d.clientHeight);
      expect(scrollable).toBe(true);
      const submit = dialog.locator('[data-step="paste"]').getByRole('button', { name: 'Log in', exact: true });
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport({ ratio: 1 });
      expect(await dialog.evaluate((d) => d.scrollTop)).toBeGreaterThan(0);
      await field.scrollIntoViewIfNeeded();
      await expect(field).toBeInViewport({ ratio: 1 });
      await noOverflow(page);
    });

    test('login dialog (only the visual viewport shrinks): fits in the visible area', async ({ page }) => {
      await stubVisualViewport(page);
      await mockAll(page);
      await page.goto('/');
      await openLogin(page);
      const dialog = page.locator('dialog.login');
      await openKeyEntry(page);
      await dialog.getByRole('textbox', { name: 'Secret key (64 hex characters)' }).focus();
      await setVisible(page, shrunk);
      await expect(page.locator('html')).toHaveAttribute('data-kb', '');
      const box = await dialog.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(-0.5);
      expect(box!.y + box!.height).toBeLessThanOrEqual(shrunk + 0.5);
      const submit = dialog.locator('[data-step="paste"]').getByRole('button', { name: 'Log in', exact: true });
      await submit.scrollIntoViewIfNeeded();
      await within(submit, shrunk);
    });
  });
}

test.describe('input text is at least 16px (prevents iOS zoom on focus)', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  for (const [lang, path] of [
    ['en', '/'],
    ['ja', '/ja/'],
  ] as const) {
    test(`all inputs in chat, login and key paste ${lang}`, async ({ page }) => {
      await mockAll(page);
      await page.goto(path);
      // Check every input in the DOM, even before setup (before the input box shows). Hidden inputs (such as the confirmation field) are checked by their computed value too
      const sizes = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('input, textarea, select')]
          .filter((e) => !['checkbox', 'radio', 'hidden'].includes((e as HTMLInputElement).type))
          .map((e) => ({ id: e.id || e.className, size: parseFloat(getComputedStyle(e).fontSize) })),
      );
      expect(sizes.map((s) => s.id)).toEqual(expect.arrayContaining(['login-key', 'confirm-key']));
      for (const s of sizes) expect(s.size, s.id).toBeGreaterThanOrEqual(16);
    });
  }

  test('chat input (after setup)', async ({ page }) => {
    await toReady(page);
    const size = await input(page).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
    await expect(input(page)).toHaveAttribute('enterkeyhint', 'send');
  });

  test('the secret key input is type=text with masking (less likely to be saved as a password); it has attributes that disable copy, paste and autofill', async ({
    page,
    browserName,
  }) => {
    await mockAll(page);
    await page.goto('/');
    await openLogin(page);
    await openKeyEntry(page);
    const field = page.locator('#login-key');
    const supported = await page.evaluate(() => CSS.supports('-webkit-text-security', 'disc'));
    if (supported) {
      await expect(field).toHaveAttribute('type', 'text');
      expect(await field.evaluate((e) => getComputedStyle(e).getPropertyValue('-webkit-text-security'))).toBe('disc');
    } else {
      await expect(field).toHaveAttribute('type', 'password'); // Browsers that cannot mask fall back to password
    }
    for (const id of ['#login-key', '#confirm-key']) {
      const el = page.locator(id);
      await expect(el).toHaveAttribute('autocomplete', 'off');
      await expect(el).toHaveAttribute('autocapitalize', 'off');
      await expect(el).toHaveAttribute('spellcheck', 'false');
      for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) await expect(el).toHaveAttribute(a, /.*/);
    }
    // A pasted value goes into the input's value (screen readers and paste treat it as a normal input)
    await field.fill(KEY);
    await expect(field).toHaveValue(KEY);
    void browserName;
  });
});

test.describe('Enter during Japanese IME composition does not send', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Enter during composition (isComposing / keyCode 229) does not send; Enter after composition ends does', async ({
    page,
  }) => {
    const state = await toReady(page);
    const box = input(page);
    await box.fill('こんにちは');
    const dispatch = (init: { isComposing: boolean; keyCode: number }) =>
      box.evaluate((el, i) => {
        const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...i });
        // Some implementations cannot take keyCode in init, so override the getter
        Object.defineProperty(ev, 'keyCode', { get: () => i.keyCode });
        el.dispatchEvent(ev);
        return ev.defaultPrevented;
      }, init);

    await box.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    await dispatch({ isComposing: true, keyCode: 229 }); // Enter that confirms the composition
    await page.waitForTimeout(400);
    expect(state.chats).toHaveLength(0);
    await box.evaluate((el) =>
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'こんにちは' })),
    );
    // Safari: after compositionend, the confirming Enter keydown arrives with isComposing: false, keyCode: 229
    await dispatch({ isComposing: false, keyCode: 229 });
    await page.waitForTimeout(400);
    expect(state.chats).toHaveLength(0);
    await expect(box).toHaveValue('こんにちは');
    // Enter after composition ends sends
    await box.press('Enter');
    await expect.poll(() => state.chats.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  });
});

test.describe('landscape (844x390)', () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test('the input and send button are visible and usable, and nothing overflows', async ({ page }) => {
    const state = await toReady(page);
    await makeLongPage(page, 200);
    await expect(input(page)).toBeInViewport({ ratio: 1 });
    await input(page).fill('hello');
    await expect(send(page)).toBeInViewport({ ratio: 1 });
    await composerFits(page);
    await noOverflow(page);
    await send(page).click();
    await expect.poll(() => state.chats.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  });

  test('the input and send button stay visible with the keyboard up (height 390 -> 190 equivalent)', async ({
    page,
  }) => {
    await stubVisualViewport(page);
    await toReady(page);
    // The sticky input can only move inside its parent (the conversation area). Check it after scrolling down to the bottom, not partway through the conversation
    await makeLongPage(page, 1000);
    await input(page).focus();
    await setVisible(page, 190);
    await expect(page.locator('html')).toHaveAttribute('data-kb', '');
    await within(input(page), 190);
    await within(send(page), 190);
    await within(page.locator('[data-el="tools-chip"]'), 190);
  });

  test('the login dialog scrolls internally to reach the primary button', async ({ page }) => {
    await mockAll(page);
    await page.goto('/');
    await openLogin(page);
    const dialog = page.locator('dialog.login');
    await openKeyEntry(page);
    const submit = dialog.locator('[data-step="paste"]').getByRole('button', { name: 'Log in', exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 1 });
    await noOverflow(page);
  });
});

test.describe('text and page zoom (200%)', () => {
  // 200% page zoom halves the CSS pixel width (1280 -> 640, 390 -> 195). Text-only 200% is reproduced with the html font-size
  for (const [label, vp, bigText] of [
    ['desktop 1280 at 200% = width 640', { width: 640, height: 450 }, false],
    ['phone 390 at 200% = width 195', { width: 195, height: 422 }, false],
    ['phone 390 with text-only 200%', { width: 390, height: 844 }, true],
  ] as const) {
    test(`${label}: no horizontal scroll (chat, login, guide)`, async ({ page }) => {
      await mockAll(page);
      const big = () => page.addStyleTag({ content: 'html { font-size: 200%; }' });
      await page.setViewportSize(vp);
      await page.goto('/');
      if (bigText) await big();
      await noOverflow(page);
      await openLogin(page);
      const dialog = page.locator('dialog.login');
      await expect(dialog).toBeVisible();
      await noOverflow(page);
      const box = await dialog.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(-0.5);
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 0.5);
      await openKeyEntry(page);
      await noOverflow(page);
      await page.keyboard.press('Escape');
      await page.goto('/guide');
      if (bigText) await big();
      await noOverflow(page);
    });
  }
});

test.describe('safe area (notch and home indicator; env(safe-area-inset-*) is supplied through Chromium CDP)', () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test('the safe area is added to the side and bottom padding; the bottom is not added while the keyboard is up', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP is Chromium only');
    await stubVisualViewport(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 47, right: 47, bottom: 21 } });
    await toReady(page);
    const wrapLeft = await page
      .locator('.chat__composer-wrap')
      .evaluate((e) => parseFloat(getComputedStyle(e).paddingLeft));
    expect(wrapLeft).toBeGreaterThanOrEqual(47);
    const pad = () =>
      page.locator('.chat__composer-wrap').evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom));
    expect(await pad()).toBeGreaterThanOrEqual(12 + 21);
    await makeLongPage(page, 1000);
    await input(page).focus();
    await setVisible(page, 190);
    await expect(page.locator('html')).toHaveAttribute('data-kb', '');
    expect(await pad()).toBe(12);
    await noOverflow(page);
  });
});
