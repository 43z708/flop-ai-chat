// What the screen says when FLOP's gateway fails: the answer's own words, measured credits, the early warning from the public
// record, and that nothing is sent again by itself. Every external call is mocked (e2e/mocks.ts); nothing reaches FLOP.
import { expect, test, type Page } from '@playwright/test';
import { JA_LABELS, loginWithKey, mockAll, type MockState } from './mocks';

const KEY = '0f'.repeat(32);
const INPUT = '何でも聞いてみてください';
/** What the gateway returned in the reported case: a 503 whose body names the missing standing offer */
const STANDING_OFFER = {
  error: {
    code: 'provider_error',
    message: 'Error: no valid miner-signed standing offer for consented channel opening',
    type: 'invalid_request_error',
  },
};
const HOURS = 3_600_000;

/**
 * Log in, get free $FLOP, and receive the credits (for a model with tools). Leaves the chat ready to send with the tools
 * switch off, so each message is exactly one gateway request (the failures below are about that request).
 */
async function readyChat(page: Page, state: MockState) {
  await page.goto('/ja/');
  await loginWithKey(page, KEY, JA_LABELS);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  expect(state.enrolls).toHaveLength(1);
  await toolsOff(page);
}

/** Turn the tools switch under the input off (one message, one request) */
async function toolsOff(page: Page) {
  const chip = page.locator('[data-el="tools-chip"]');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
}

/** Switch the early warning on in the page (it is off as shipped, so nothing is asked of the explorer otherwise) */
const warningOn = (page: Page) =>
  page.addInitScript(() => {
    (globalThis as { __FLOP_BROKER_WARNING__?: boolean }).__FLOP_BROKER_WARNING__ = true;
  });

async function send(page: Page, text: string) {
  const input = page.getByRole('textbox', { name: INPUT });
  await input.fill(text);
  await input.press('Enter');
  return input;
}

test('a 503 that names a missing standing offer: plain wording, the gateway’s own text folded away, credits measured, the text back in the input, nothing sent by itself', async ({
  page,
}) => {
  const state = await mockAll(page);
  // A fake clock, so a long wait can be watched without waiting: nothing may be sent again while it passes
  await page.clock.install();
  await readyChat(page, state);
  state.chatError = { status: 503, body: STANDING_OFFER };
  const input = await send(page, 'こんにちは');

  const notice = page.locator('[data-el="failure"]');
  await expect(notice.locator('.failure__main')).toHaveText('FLOP のゲートウェイでエラーが発生しています。');
  await expect(notice).toContainText('あなたの操作や秘密鍵が原因ではありません。');
  await expect(notice.locator('[data-el="failure-restored"]')).toHaveText('送った文は入力欄に戻しました。');
  await expect(notice.locator('[data-el="failure-reason"]')).toHaveText(
    'マイナーへの接続の準備でエラーが発生しています。',
  );
  // No claim about what is known elsewhere: no issue number, no "since when", no "known bug"
  await expect(notice).not.toContainText(/issue|既知|不具合|から続いて/);
  // The upstream text is inside a closed <details>, as plain text
  const details = notice.locator('[data-el="failure-details"]');
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').click();
  await expect(details).toContainText('503 provider_error');
  await expect(details).toContainText('no valid miner-signed standing offer for consented channel opening');
  // Credits come from a re-read after the failure: unchanged here
  await expect(notice.locator('[data-el="failure-credits"]')).toHaveText(
    /^送信の前後で、クレジットの残りは変わっていませんでした（.+ に確認）。$/,
  );
  await expect(notice.locator('[data-el="failure-expiry"]')).toContainText('クレジットの有効期限まで残り 23 時間');
  await expect(input).toHaveValue('こんにちは');
  await expect(page.locator('.chat__status [data-el="recent-result"]')).toContainText('FLOP 側のエラー');

  // Read-out: only the main sentence is a live region; the time left and the button are outside it
  await expect(notice.locator('[role="alert"]')).toHaveCount(1);
  await expect(notice.locator('[role="alert"]')).toHaveText('FLOP のゲートウェイでエラーが発生しています。');
  // The same sentence is not announced twice: the bar's copy is not a live region, and the one by the input is hidden meanwhile
  await expect(page.locator('[data-el="recent-result"][role="status"]')).toHaveCount(0);

  // Nothing is sent again by itself, however long it takes
  await page.clock.runFor(5 * 60_000);
  expect(state.chats).toHaveLength(1);
  const retry = notice.getByRole('button', { name: /^もう一度送る（この 1 分はあと \d 回）$/ });
  await expect(retry).toBeVisible();
  state.chatError = undefined;
  await retry.click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: こんにちは');
  expect(state.chats).toHaveLength(2);
  // The next answer clears both the notice and the recent line
  await expect(page.locator('[data-el="failure"]')).toHaveCount(0);
  await expect(page.locator('[data-el="recent-result"]')).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test('credits: unreadable after the failure says it could not check, and a measured drop is shown as a drop', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.clock.install();
  await readyChat(page, state);
  state.keyReadStatus = 503;
  state.chatError = {
    status: 503,
    body: { error: { code: 'overloaded', message: 'BrokerOverloadedError: gateway channel pool is full' } },
  };
  await send(page, 'こんにちは');
  const notice = page.locator('[data-el="failure"]');
  await expect(notice.locator('[data-el="failure-credits"]')).toHaveText(
    'クレジットが減ったかどうかは確認できませんでした。',
  );
  await expect(notice.locator('[data-el="failure-reason"]')).toHaveText(
    '接続数が上限に達した、というエラーが発生しています。',
  );
  await expect(notice).not.toContainText('使われていません');

  // Readable again, and the gateway charged for the failed send: the drop is stated, never "not used"
  state.keyReadStatus = undefined;
  state.spentOnError = 100;
  await page.clock.runFor(61_000);
  await notice.getByRole('button', { name: /もう一度送る/ }).click();
  await expect(notice.locator('[data-el="failure-credits"]')).toHaveText(
    /^送信の前後で、クレジットは 100 FLOP 減っていました（.+ に確認）。$/,
  );

  // A drop too small to show is said as "slightly", never as "0 FLOP"
  state.spentOnError = 0.0001;
  await page.clock.runFor(61_000);
  await notice.getByRole('button', { name: /もう一度送る/ }).click();
  await expect(notice.locator('[data-el="failure-credits"]')).toHaveText(
    /^送信の前後で、クレジットはわずかに減っていました（.+ に確認）。$/,
  );
  await expect(notice).not.toContainText('0 FLOP');
});

test.describe('a 429', () => {
  test('without a word about a limit it is "busy": the button waits a full minute, shows the seconds, and shows no count of sends left', async ({
    page,
  }) => {
    const state = await mockAll(page);
    await page.clock.install();
    await readyChat(page, state);
    state.chatError = { status: 429, body: { error: { code: 'http_429', message: 'Overloaded' } } };
    await send(page, 'こんにちは');
    const notice = page.locator('[data-el="failure"]');
    await expect(notice.locator('.failure__main')).toHaveText(
      'FLOP のゲートウェイが混雑しています（429）。少し待ってから、もう一度お試しください。',
    );
    await expect(notice.locator('[data-el="failure-details"]')).toHaveCount(1);
    const retry = notice.getByRole('button', { name: /^もう一度送る（あと \d+ 秒）$/ });
    await expect(retry).toBeDisabled();
    await expect(notice).not.toContainText('回）');
    state.chatError = undefined;
    await page.clock.runFor(30_000);
    await expect(retry).toBeDisabled();
    await page.clock.runFor(31_000);
    // After the wait: enabled, still with no count (the count would not match the gateway's)
    const again = notice.getByRole('button', { name: 'もう一度送る', exact: true });
    await expect(again).toBeEnabled();
    await again.click();
    await expect(page.locator('.msg--assistant').last()).toContainText('Echo: こんにちは');
    expect(state.chats).toHaveLength(2);
  });

  test('when its own words say it is the send limit, it says so and is not an error of the gateway', async ({
    page,
  }) => {
    const state = await mockAll(page);
    await readyChat(page, state);
    state.chatError = { status: 429, body: { error: { code: 'rate_limited', message: 'too many requests' } } };
    const input = await send(page, 'こんにちは');
    const notice = page.locator('[data-el="failure"]');
    await expect(notice).toContainText('1 分あたりの送信回数の上限に達しました');
    await expect(notice).not.toContainText('エラーが発生');
    await expect(notice).not.toContainText('あなたの操作や秘密鍵が原因ではありません');
    await expect(notice.locator('[data-el="failure-details"]')).toHaveCount(0);
    await expect(notice.getByRole('button', { name: /もう一度送る（あと \d+ 秒）/ })).toBeDisabled();
    await expect(input).toHaveValue('こんにちは');
    // A send limit is not "FLOP failed": no recent-result line
    await expect(page.locator('[data-el="recent-result"]')).toHaveCount(0);
  });
});

test.describe('other failures', () => {
  test('a 404 and a 400 are said as what they are, with the original text folded', async ({ page }) => {
    const state = await mockAll(page);
    await page.clock.install();
    await readyChat(page, state);
    state.chatError = {
      status: 404,
      body: { error: 'model_not_found', message: 'Exact model slug is not advertised' },
    };
    await send(page, 'こんにちは');
    const notice = page.locator('[data-el="failure"]');
    await expect(notice.locator('.failure__main')).toHaveText(
      'FLOP のゲートウェイで、このモデルが提供中の一覧にないというエラーが返りました。',
    );
    await notice.locator('summary').click();
    await expect(notice.locator('[data-el="failure-details"]')).toContainText('Exact model slug is not advertised');
    state.chatError = { status: 400, body: { error: 'invalid_request', message: 'bad field', details: { x: 1 } } };
    await page.clock.runFor(61_000);
    await notice.getByRole('button', { name: /もう一度送る/ }).click();
    await expect(notice.locator('.failure__main')).toHaveText(
      'FLOP のゲートウェイで、リクエストが正しくないというエラー（400）が返りました。',
    );
    // A request our side built is not called "not caused by you"? It is not FLOP's error either: no such sentence
    await expect(notice).not.toContainText('あなたの操作や秘密鍵が原因ではありません');
  });

  test('a body whose code is a number still gives a notice, the text back and a usable screen', async ({ page }) => {
    const state = await mockAll(page);
    await readyChat(page, state);
    state.chatError = { status: 503, body: { error: { code: 503, message: null } } };
    const input = await send(page, 'こんにちは');
    const notice = page.locator('[data-el="failure"]');
    await expect(notice.locator('.failure__main')).toHaveText('FLOP のゲートウェイでエラーが発生しています。');
    await expect(input).toHaveValue('こんにちは');
    await expect(page.getByRole('button', { name: '止める' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '質問する' })).toBeVisible();
  });

  test('a connection that drops after a long wait is not called FLOP’s error or "not your fault"', async ({ page }) => {
    const state = await mockAll(page);
    await page.clock.install();
    await readyChat(page, state);
    let release!: () => void;
    state.chatGate = new Promise((r) => (release = r));
    state.chatDrop = true;
    await send(page, 'こんにちは');
    await expect(page.locator('.msg--assistant').last().locator('[data-el="phase"]')).toBeVisible();
    await page.clock.runFor(101_000);
    state.chatGate = undefined;
    release();
    const notice = page.locator('[data-el="failure"]');
    await expect(notice.locator('.failure__main')).toHaveText(
      '長く待っても、答えが返ってきませんでした。回線の状態や FLOP 側の状態によることがあります。時間をおいて、もう一度お試しください。',
    );
    await expect(notice).not.toContainText('あなたの操作や秘密鍵が原因ではありません');
    await expect(page.locator('[data-el="recent-result"]')).toHaveCount(0);
  });

  test('stopping is not a failure: no notice appears', async ({ page }) => {
    const state = await mockAll(page);
    await readyChat(page, state);
    let release!: () => void;
    state.chatGate = new Promise((r) => (release = r));
    await send(page, 'こんにちは');
    await page.getByRole('button', { name: '止める' }).click();
    await expect(page.locator('.msg--assistant').last()).toContainText('止めました。');
    await expect(page.locator('[data-el="failure"]')).toHaveCount(0);
    await expect(page.locator('[data-el="recent-result"]')).toHaveCount(0);
    release();
  });

  test('if something else was typed meanwhile, the notice does not say the message was put back and offers no resend', async ({
    page,
  }) => {
    const state = await mockAll(page);
    await readyChat(page, state);
    let release!: () => void;
    state.chatGate = new Promise((r) => (release = r));
    const input = await send(page, 'いちばん目の質問');
    await expect(page.getByRole('button', { name: '止める' })).toBeVisible();
    await input.fill('別の質問');
    state.chatError = { status: 503, body: STANDING_OFFER };
    state.chatGate = undefined;
    release();
    const notice = page.locator('[data-el="failure"]');
    await expect(notice.locator('.failure__main')).toBeVisible();
    await expect(notice.locator('[data-el="failure-restored"]')).toHaveCount(0);
    await expect(notice.locator('[data-el="failure-retry"]')).toHaveCount(0);
    await expect(input).toHaveValue('別の質問');
    // When the box holds the failed text again, the resend is offered
    await input.fill('いちばん目の質問');
    await expect(notice.locator('[data-el="failure-retry"]')).toBeVisible();
  });
});

test('on a small phone (375x667) the input and the send button stay visible and usable with the notice, an opened details and the explorer line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await warningOn(page);
  const state = await mockAll(page);
  state.explorer = { openedAt: Date.now() - 30 * HOURS };
  await readyChat(page, state);
  state.chatError = {
    status: 503,
    body: { error: { code: 'provider_error', message: `${STANDING_OFFER.error.message} `.repeat(6), type: 't' } },
  };
  const input = await send(page, 'こんにちは');
  const notice = page.locator('[data-el="failure"]');
  await expect(notice).toBeVisible();
  await notice.locator('summary').click();
  await expect(notice.locator('[data-el="broker-note"]')).toBeVisible();
  const ask = page.getByRole('button', { name: '質問する' });
  for (const el of [input, ask]) {
    await expect(el).toBeInViewport({ ratio: 1 });
    // Nothing covers it: a trial click would fail if something did
    await el.click({ trial: true });
  }
  const [n, i] = await Promise.all([notice.boundingBox(), input.boundingBox()]);
  expect(n!.y).toBeGreaterThanOrEqual(0);
  expect(n!.y + n!.height).toBeLessThanOrEqual(i!.y + 1);
  expect(n!.width).toBeLessThanOrEqual(375);
  // The text part scrolls inside itself instead of pushing the input away
  const body = notice.locator('.failure__body');
  expect(await body.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(667 * 0.23);
  await expect(notice.getByRole('button', { name: /もう一度送る/ })).toBeVisible();
});

test.describe('the early warning from the public record', () => {
  const OLD = 'マイナーとの接続を最後に確立したのは';

  test('off as shipped: nothing is asked of the explorer and nothing is shown, even if the record is old', async ({
    page,
  }) => {
    const state = await mockAll(page);
    state.explorer = { openedAt: Date.now() - 30 * HOURS };
    await readyChat(page, state);
    state.chatError = { status: 503, body: STANDING_OFFER };
    await send(page, 'こんにちは');
    await expect(page.locator('[data-el="failure"]')).toBeVisible();
    expect(state.explorerReads).toBe(0);
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
  });

  test('on: an old record shows one line in three places (before login, before receiving credits, in the failure notice), worded as depending on an inferred account', async ({
    page,
  }) => {
    await warningOn(page);
    const state = await mockAll(page);
    state.explorer = { openedAt: Date.now() - 30 * HOURS };
    await page.goto('/ja/');
    const note = page.locator('[data-el="broker-note"]');
    await expect(note).toContainText(
      'FLOP の公開エクスプローラーによると、ゲートウェイが使っていると思われるアカウントが',
    );
    await expect(note).toContainText(OLD);
    await expect(note).toContainText('（1 日前）');
    await expect(note).toContainText('に確認）');

    await loginWithKey(page, KEY, JA_LABELS);
    await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
    await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
    const claim = page.locator('[data-step="claim"]');
    await expect(claim.locator('[data-el="broker-note"]')).toContainText(OLD);
    await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
    await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');

    state.chatError = { status: 503, body: STANDING_OFFER };
    await send(page, 'こんにちは');
    await expect(page.locator('[data-el="failure"] [data-el="broker-note"]')).toContainText(OLD);
    // One warning is a hint only: nothing is disabled
    await expect(page.locator('[data-el="failure"]').getByRole('button', { name: /もう一度送る/ })).toBeEnabled();
    // Two requests (the broker's list and everyone's), shared by the three places
    expect(state.explorerReads).toBe(2);
    expect(state.unexpected).toEqual([]);
  });

  test('on: an explorer that answers 503 says nothing, and everything else works as usual', async ({ page }) => {
    await warningOn(page);
    const state = await mockAll(page);
    // The default answer of the mock is the 503 seen on 2026-11-22
    await page.goto('/ja/');
    await expect.poll(() => state.explorerReads).toBeGreaterThan(0);
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
    await readyChat(page, state);
    state.chatError = { status: 503, body: STANDING_OFFER };
    await send(page, 'こんにちは');
    await expect(page.locator('[data-el="failure"]')).toBeVisible();
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
    await expect(page.getByText(/公開エクスプローラー/)).toHaveCount(0);
  });

  test('on: a recent opening, another address opening channels, or an unexpected shape says nothing', async ({
    page,
  }) => {
    await warningOn(page);
    const state = await mockAll(page);
    state.explorer = { openedAt: Date.now() - HOURS };
    await page.goto('/ja/');
    await expect.poll(() => state.explorerReads).toBeGreaterThan(0);
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
    // Old for the broker, but another address opened a channel a moment ago: the gateway may use that one
    state.explorer = { openedAt: Date.now() - 30 * HOURS, otherOpenedAt: Date.now() - 60_000 };
    await page.reload();
    await expect.poll(() => state.explorerReads).toBeGreaterThan(2);
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
    state.explorer = { status: 200, body: { channels: [{ opened: 'x' }] } };
    await page.reload();
    await expect.poll(() => state.explorerReads).toBeGreaterThan(4);
    await expect(page.locator('[data-el="broker-note"]')).toHaveCount(0);
  });
});
