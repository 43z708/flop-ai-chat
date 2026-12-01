import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  JA_LABELS,
  MINER,
  OTHER_MODEL,
  SIMPLE_MODEL,
  TOOLS_MODEL,
  accountAddress,
  dumpBrowserStorage,
  loginWithKey,
  mockAll,
  openKeyEntry,
  openLogin,
  publicKeyHex,
} from './mocks';

const KEY_A = '07'.repeat(32);
const KEY_B = '08'.repeat(32);

test('chat: faucet -> sign for credits -> miner answer. Chat history stays encrypted and only the same key can read it', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'AI chat that runs on FLOP miners' })).toBeVisible();
  await loginWithKey(page, KEY_A);

  // The credit meter shows 0 before receiving anything. The address balance ($FLOP) is shown separately
  const bar = page.locator('.chat__status');
  await expect(bar.locator('[data-el="budget-remaining"]')).toHaveText('0');
  await expect(bar).toContainText('Not received yet');
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('0 $FLOP');
  // The network is shown once in the bar (it does not say "for testing")
  await expect(bar.locator('[data-el="network"]')).toHaveText('testnet');
  await expect(bar.getByRole('meter', { name: 'Credit balance' })).toHaveAttribute('aria-valuenow', '0');

  // Step 2 (faucet) and step 3 (credits) are separate. The balance is 0, so step 3 is not clickable yet
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await expect(funds).toContainText('Your account has 0 $FLOP. You need at least 1 $FLOP.');
  await expect(claim.getByRole('button', { name: 'Get credits' })).toBeDisabled();
  // Until step 2 is done, step 3 shows only the one-line requirement (not yet what will be received)
  await expect(claim).toContainText('Available once your account has at least 1 $FLOP.');
  await expect(claim.locator('[data-el="claim-gets"]')).toHaveCount(0);
  // The input box stays hidden during setup (finish the steps first)
  await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeHidden();

  await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(funds).toContainText('Your account has 25 $FLOP. You can continue to step 3.');
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('25 $FLOP');
  expect(state.faucetCalls).toHaveLength(1);
  // The faucet alone does not get credits (signing happens only when the step 3 button is pressed)
  expect(state.enrolls).toHaveLength(0);

  // There is no choice to make: credits are for a model with tools, so the button can be pressed right away.
  // The irreversible condition is said before pressing
  await expect(claim.getByRole('button', { name: 'Get credits' })).toBeEnabled();
  await expect(claim.getByRole('radio')).toHaveCount(0);
  await expect(claim).toContainText('you can’t change the model after you get them');
  await expect(claim.locator('[data-el="claim-gets"]')).toHaveAttribute('data-mode', 'tools');
  await expect(claim.locator('[data-el="claim-gets"]')).toContainText(
    'You’ll get credits for a model that can use tools.',
  );
  // offer's model is said only as "currently", not as the model the user gets (it is not a reservation)
  await expect(claim.locator('[data-el="tools-state"]')).toContainText(
    `FLOP would currently assign ${TOOLS_MODEL}, but this isn’t a reservation.`,
  );
  // Every live model is listed with whether it can use tools, tools first (a list, nothing to press)
  await expect(claim.locator('[data-el="models-live"] li')).toHaveText([
    `${TOOLS_MODEL}, Tools, Input up to 15,872 tokens, output up to 512`,
    `${OTHER_MODEL}, Tools, Input up to 8,192 tokens, output up to 32,768`,
    `${SIMPLE_MODEL}, No tools, Input up to 24,576 tokens, output up to 8,192`,
  ]);
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.getByRole('heading', { name: 'Ask anything' })).toBeVisible({ timeout: 15_000 });
  // The credits are asked for with the tools purpose (v2)
  expect(state.challengePurposes).toEqual(['hermes-tools-v1']);
  // After claiming: the model the gateway assigned is shown in one line (no kind to re-select)
  await expect(page.locator('[data-el="ready-model"]')).toHaveText(`Model: ${TOOLS_MODEL}`);
  await expect(page.locator('[data-el="mode-fixed"]')).toHaveCount(0);
  await expect(page.locator('[data-el="modes-new"]')).toHaveCount(0);
  expect(state.faucetCalls).toHaveLength(1);
  expect(state.enrolls).toHaveLength(1);
  expect(state.enrolls[0]!.valid).toBe(true);
  // Payment source display: devnet credits, remaining, expiry, remaining sends, model, miner count
  // Both payment methods are shown. Paying with your own $FLOP is disabled until FLOP supports it
  // The bar always names the payment method; the $FLOP balance is under "details", the methods under "Change" (even on wide screens)
  await expect(bar.locator('[data-el="pay-current"]')).toContainText('Free credits');
  await bar.getByRole('button', { name: 'Show $FLOP balance' }).click();
  await bar.getByRole('button', { name: 'Change' }).click();
  await expect(bar.getByRole('radio', { name: /^Free credits/ })).toHaveAttribute('aria-checked', 'true');
  // Paying a miner directly is the other choice, and can be picked (e2e/wallet.spec.ts covers it)
  const direct = bar.getByRole('radio', { name: /^Pay a miner directly/ });
  await expect(direct).toBeEnabled();
  await expect(direct).toHaveAttribute('aria-checked', 'false');
  // Each card says who picks the miner; the direct one names the only listed miner and the author's involvement
  await expect(bar.getByRole('radio', { name: /^Free credits/ })).toContainText('picks the miner');
  await expect(direct).toContainText('For now, only Omakase’s miners.');
  await expect(direct.locator('[data-el="author-involved"]')).toHaveText(
    'The author of this site is involved in running them.',
  );
  await expect(bar.locator('.budget__value')).toContainText('20,000/ 20,000FLOP');
  await expect(bar).toContainText(/Expires in\s*2[34] h \d+ min/);
  await expect(bar).toContainText('2 of 2 left');
  await expect(bar).toContainText(TOOLS_MODEL);
  await expect(bar).not.toContainText('miners serving it');
  await expect(bar).toContainText('$FLOP in your account isn’t spent');

  // Tools are off by default, so this message is one question, one answer (the switch has its own test)
  const chip = page.locator('[data-el="tools-chip"]');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  const input = page.getByRole('textbox', { name: 'Ask anything' });
  await input.fill('What is FLOP?');
  await page.getByRole('button', { name: 'Ask' }).click();
  const answer = page.locator('.msg--assistant').last();
  await expect(answer).toContainText('Echo: What is FLOP?');
  await expect(answer.locator('strong')).toHaveText('Echo:');
  await expect(answer.locator('.msg__from')).toContainText(`Answered by miner ${MINER.slice(0, 5)}…${MINER.slice(-4)}`);
  // Cost and token counts per response. The remainder drops after keys/me is re-read
  await expect(answer.locator('.msg__meta')).toContainText('Cost: 0.21 FLOP');
  await expect(answer.locator('.msg__meta')).toContainText('Tokens: 120 in, 30 out');
  await expect(bar.locator('[data-el="budget-remaining"]')).toHaveText('19,999.79');
  await expect(bar).toContainText('1 of 2 left');
  // HTML in the model output is not interpreted
  await expect(answer.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  // Request sent: bearer, model, output limit. With the switch off no tools are sent; qwen3 with a 512-token output limit gets /no_think
  expect(state.chats).toHaveLength(1);
  expect(state.chats[0]!.auth).toBe('Bearer sk-test-1');
  expect(state.chats[0]!.body.model).toBe(TOOLS_MODEL);
  expect(state.chats[0]!.body.max_tokens).toBe(512);
  expect(state.chats[0]!.body.messages[0]!.content).toContain('/no_think');
  expect(state.chats[0]!.body).not.toHaveProperty('tools');

  // Cost is kept in the chat history (shown after reload). History and bearer are stored encrypted; no plaintext body, bearer or secret key remains
  await expect(page.locator('.chat__thread-title')).toHaveText(['What is FLOP?']);
  const dump = await dumpBrowserStorage(page);
  expect(dump.text).not.toContain('What is FLOP?');
  expect(dump.text).not.toContain('sk-test-1');
  expect(dump.text).not.toContain(KEY_A);

  // Reload: history returns and the bearer is reused (no re-enroll)
  await page.reload();
  await expect(page.locator('.chat__thread-title')).toHaveText(['What is FLOP?']);
  await page.locator('.chat__thread').first().click();
  await expect(page.locator('.msg--user')).toHaveText('What is FLOP?');
  await expect(page.locator('.msg--assistant .msg__meta')).toContainText('Cost: 0.21 FLOP');
  await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeEnabled();
  expect(state.enrolls).toHaveLength(1);

  // The second message includes the earlier conversation. At the limit of 2 per minute, a wait time is shown
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('And then?');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: And then?');
  expect(state.chats[1]!.body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
  // The switch is remembered across the reload (still off: no tools)
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  expect(state.chats[1]!.body).not.toHaveProperty('tools');
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('Third');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: Third');
  await expect(page.getByText(/You can send another message in \d+ s/)).toBeVisible();

  // Log out -> a different key cannot see the history
  await page.locator('.account__chip').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Create a secret key to get started' })).toBeVisible();
  await loginWithKey(page, KEY_B);
  await expect(page.getByText('No chats yet.')).toBeVisible();

  // Logging in again with the original key restores history and credits (bearer). No re-enroll
  await page.locator('.account__chip').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await loginWithKey(page, KEY_A);
  await expect(page.locator('.chat__thread-title')).toHaveText(['What is FLOP?']);
  await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeEnabled();
  expect(state.enrolls).toHaveLength(1);
  expect(state.unexpected).toEqual([]);
});

test('when credits run out, guide the user to create a new key. The account menu can request the faucet', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);

  // Account menu faucet (requests only when pressed)
  await page.locator('.account__chip').click();
  await expect(page.locator('[data-el="acct-balance"]')).toHaveText('0.00 FLOP');
  await page.locator('[data-el="acct-faucet"]').click();
  await expect(page.locator('[data-el="acct-faucet-status"]')).toHaveText('$FLOP が届きました。', { timeout: 15_000 });
  await expect(page.locator('[data-el="acct-balance"]')).toHaveText('25.00 FLOP');
  expect(state.faucetCalls).toHaveLength(1);
  await page.locator('.account__chip').click();

  // The balance arrived, so step 2 is done. Claim credits without calling the faucet
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done');
  await page.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await page.locator('.chat__status').getByRole('button', { name: '切り替える' }).click();
  await expect(page.locator('.chat__status').getByRole('radio', { name: /^無料クレジット/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.locator('.chat__status').getByRole('radio', { name: /^マイナーに直接払う/ })).toBeEnabled();
  expect(state.faucetCalls).toHaveLength(1);

  // Without cost_flop in the stream, show the credit difference prefixed with "about". With the tools switch off a
  // message is one request, so the difference is that request's cost (and one send of the 2 per minute is used)
  const chip = page.locator('[data-el="tools-chip"]');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  state.omitCost = true;
  await page.getByRole('textbox', { name: '何でも聞いてみてください' }).fill('first');
  await page.getByRole('button', { name: '質問する' }).click();
  await expect(page.locator('.msg--assistant').last().locator('.msg__meta')).toContainText('費用 約 0.21 FLOP');
  await expect(page.locator('.chat__status')).toContainText('この 1 分あと 1 回（2 回まで）');

  // When the gateway reports expiry, say this key cannot continue and show how to create a new key
  state.keyError = { status: 401, code: 'api_key_expired' };
  await page.getByRole('textbox', { name: '何でも聞いてみてください' }).fill('hello');
  await page.getByRole('button', { name: '質問する' }).click();
  await expect(page.locator('.msg--assistant .msg__error')).toHaveText('この鍵のクレジットは使えなくなりました。');
  // The meter stays, showing 0 and "ended"
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('0');
  await expect(page.locator('.chat__status')).toContainText('使用不可');
  // Even with a conversation open, show above the input that it ended and what to do next
  await expect(page.locator('.chat__ended')).toContainText('クレジットの期限が過ぎました。');
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await expect(page.getByRole('heading', { name: 'この鍵のクレジットは使えなくなりました' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '何でも聞いてみてください' })).toBeDisabled();
  await page.getByRole('button', { name: '新しい秘密鍵を作る' }).click();
  await expect(page.locator('dialog.login [data-step="save"]')).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

for (const lang of ['en', 'ja'] as const) {
  test(`${lang}: when a chat cannot be deleted from the browser, it stays in the list and the user is told`, async ({
    page,
  }) => {
    // Make deletes from IndexedDB fail only while the flag is set (the real failure is a blocked or broken store)
    await page.addInitScript(() => {
      const original = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (this: IDBObjectStore, ...args: Parameters<typeof original>) {
        if ((window as unknown as { __failDelete?: boolean }).__failDelete)
          throw new DOMException('blocked', 'InvalidStateError');
        return original.apply(this, args);
      };
    });
    const ja = lang === 'ja';
    const state = await mockAll(page);
    await page.goto(ja ? '/ja/' : '/');
    await loginWithKey(page, KEY_A, ja ? JA_LABELS : undefined);
    const funds = page.locator('[data-step="funds"]');
    await funds.getByRole('button', { name: ja ? 'faucet から無料で受け取る' : 'Get free $FLOP' }).click();
    await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
    const claim = page.locator('[data-step="claim"]');
    await claim.getByRole('button', { name: ja ? 'クレジットを受け取る' : 'Get credits' }).click();
    const input = page.getByRole('textbox', {
      name: ja ? '何でも聞いてみてください' : 'Ask anything',
    });
    await input.fill('keep me');
    await page.getByRole('button', { name: ja ? '質問する' : 'Ask' }).click();
    await expect(page.locator('.msg--assistant').last()).toContainText('Echo: keep me', { timeout: 15_000 });
    await expect(page.locator('.chat__thread-title')).toHaveText(['keep me']);

    // Delete erases the chat at once, with "Undo" in a toast; undo saves it again from the screen
    const toasts = page.locator('[data-el="toasts"]');
    const del = page.getByRole('button', { name: ja ? 'このチャットを削除' : 'Delete this chat' });
    await del.click();
    await expect(page.locator('.chat__thread-title')).toHaveCount(0);
    await toasts.getByRole('button', { name: ja ? '元に戻す' : 'Undo' }).click();
    await expect(page.locator('.chat__thread-title')).toHaveText(['keep me']);

    // The erase fails: the chat stays in the list and a toast says so
    await page.evaluate(() => ((window as unknown as { __failDelete?: boolean }).__failDelete = true));
    await del.click();
    await expect(toasts).toContainText(
      ja ? '削除できませんでした。もう一度試してください。' : 'Couldn’t delete this chat. Try again.',
      { timeout: 15_000 },
    );
    await expect(page.locator('.chat__thread-title')).toHaveText(['keep me']);

    // Once deletes work again, deleting erases it (still gone after a reload)
    await page.evaluate(() => ((window as unknown as { __failDelete?: boolean }).__failDelete = false));
    await del.click();
    await expect(page.locator('.chat__thread-title')).toHaveCount(0);
    await expect(toasts).toContainText(ja ? 'チャットを削除しました。' : 'Chat deleted.');
    await page.reload();
    await expect(page.getByRole('textbox', { name: ja ? '何でも聞いてみてください' : 'Ask anything' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('.chat__thread-title')).toHaveCount(0);
    expect(state.unexpected).toEqual([]);
  });
}

test('when the faucet succeeds but the FLOP-side cap blocks claiming credits, only step 3 is shown as failed', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.enrollError = {
    status: 503,
    code: 'wallet_enrollment_cap_reached',
    message: 'The daily wallet enrollment cap is reached; retry later.',
  };
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);

  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();

  // Step 2 stays done. Only step 3 fails, showing that it is FLOP's side and the time of the attempt
  await expect(claim).toHaveAttribute('data-status', 'error');
  await expect(claim).toContainText('新しいクレジットの上限に達しています');
  await expect(claim).toContainText('手順 2 の faucet は別の仕組みなので、影響を受けません。');
  await expect(claim).toContainText('最後に試した時刻');
  await expect(funds).toHaveAttribute('data-status', 'done');
  await expect(page.locator('.chat__status')).toContainText('まだ受け取っていません');
  await expect(page.locator('.chat__status [data-el="wallet-balance"]')).toHaveText('25 $FLOP');

  // Once the cap lifts, retrying is enough (the faucet is not called again)
  state.enrollError = undefined;
  await claim.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  expect(state.faucetCalls).toHaveLength(1);
  expect(state.enrolls).toHaveLength(2);
  expect(state.unexpected).toEqual([]);
});

/** Shrinks every AbortSignal.timeout by 1/50 (8 s -> 160 ms, 20 s -> 400 ms) so a service that does not answer can be tested quickly */
const shrinkTimeouts = (page: Page) =>
  page.addInitScript(() => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms: number) => real(Math.max(1, Math.round(ms / 50)));
  });

test('when enroll does not return in time, do not claim a double enrollment; say it is safe to press again. Pressing again claims credits', async ({
  page,
}) => {
  const state = await mockAll(page);
  await shrinkTimeouts(page);
  let release!: () => void;
  state.enrollGate = new Promise<void>((r) => (release = r));
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);

  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();

  // Timeout with no reply: only step 3 fails, saying "if it already went through, it will not count twice". Step 2 stays done
  await expect(claim).toHaveAttribute('data-status', 'error');
  await expect(claim).toContainText('時間内に応答がありませんでした');
  await expect(claim).toContainText('2 回分にはなりません');
  await expect(funds).toHaveAttribute('data-status', 'done');
  await expect(claim).toContainText('24 時間の期限は、最初に受け取った時点から数えています');
  expect(state.enrolls).toHaveLength(1);

  // The attempt may have been applied (with tools), so the next one asks for the same credits (with the reason)
  await expect(claim.locator('[data-el="mode-locked"]')).toContainText('同じ条件（ツールあり）で申し込みます。');
  await expect(claim.locator('[data-el="claim-gets"]')).toHaveAttribute('data-mode', 'tools');

  // Once replies return, pressing again is enough (the faucet is not called again)
  state.enrollGate = undefined;
  release();
  await claim.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  expect(state.faucetCalls).toHaveLength(1);
  expect(state.enrolls).toHaveLength(2);
  expect(state.enrolls.every((e) => e.valid)).toBe(true);
  // Both attempts were for the same credits (v2, the tools purpose)
  expect(state.challengePurposes).toEqual(['hermes-tools-v1', 'hermes-tools-v1']);
  expect(state.unexpected).toEqual([]);
});

test('when the model of tools credits loses tool support after a reload, the tools switch is dimmed and says why, the note blames the model, and messages go without tools', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/');
  await loginWithKey(page, KEY_A);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  await expect(page.locator('[data-el="tools-dropped"]')).toHaveCount(0);
  const chip = page.locator('[data-el="tools-chip"]');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip).toHaveAttribute('aria-disabled', 'false');

  // The list now says the model cannot use tools: the key is unchanged, but tools cannot go with a message
  state.noToolSupport = true;
  await page.reload();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  await expect(page.locator('[data-el="ready-model"]')).toHaveText(`Model: ${TOOLS_MODEL}`);
  await expect(page.locator('[data-el="tools-dropped"]')).toHaveText(
    'FLOP’s list shows that the model for these credits can’t use tools right now, so it answers without them.',
  );
  // The switch stays visible but dimmed and off; pressing it says why (the model, not these credits) and changes nothing
  await expect(chip).toHaveAttribute('aria-disabled', 'true');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  // aria-disabled keeps it pressable for a person (only dimmed); Playwright counts it as disabled, so force the click
  await chip.click({ force: true });
  await expect(page.locator('[data-el="toasts"]')).toContainText(
    'This model can’t use tools right now, so it answers without them.',
  );
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  // The preference itself is kept (on), so tools come back once the model supports them again
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:tools'))).not.toBe('off');

  // A message now goes without tools
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('No tools now');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: No tools now');
  expect(state.chats).toHaveLength(1);
  expect(state.chats[0]!.body).not.toHaveProperty('tools');
  expect(state.enrolls).toHaveLength(1);
  expect(state.unexpected).toEqual([]);
});

test('the tools switch is off by default and sends no tools; switched off again it is remembered across a reload; on sends tools', async ({
  page,
}) => {
  const state = await mockAll(page);
  // A fake clock, to move past the limit of 2 requests per minute (a message with tools takes 2)
  await page.clock.install();
  await page.goto('/');
  await loginWithKey(page, KEY_A);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await page.locator('[data-step="claim"]').getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  const chip = page.locator('[data-el="tools-chip"]');
  const input = page.getByRole('textbox', { name: 'Ask anything' });
  const ask = page.getByRole('button', { name: 'Ask' });
  // A gateway request that carried the tool definitions
  const withTools = (i: number) => Array.isArray((state.chats[i]!.body as { tools?: unknown }).tools);

  // Default: off (nothing stored yet), labelled "Tools"; the next message carries no tools (one request, one answer)
  await expect(chip).toHaveText(/Tools/);
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveAttribute('aria-disabled', 'false');
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:tools'))).toBeNull();
  await input.fill('plain question');
  await ask.click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: plain question');
  expect(state.chats).toHaveLength(1);
  expect(withTools(0)).toBe(false);

  // On, then off again: remembered in this browser, still off after a reload
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:tools'))).toBe('off');
  await page.reload();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');

  await page.clock.fastForward(70_000);
  // On again: the next message goes with the tool definitions (the mock model calls search, then answers)
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('flop-ai-chat:tools'))).toBe('on');
  await page.locator('.chat__thread').first().click();
  await input.fill('look it up');
  await ask.click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: look it up [found: FLOP Network]', {
    timeout: 15_000,
  });
  expect(state.chats.length).toBeGreaterThan(1);
  expect(withTools(1)).toBe(true);
  expect(state.searches.length).toBeGreaterThan(0);
  expect(state.unexpected).toEqual([]);
});

test('the kind of credits stays locked after an unknown enroll outcome even when the next answer sends the user back to step 2 (unfunded)', async ({
  page,
}) => {
  const state = await mockAll(page);
  await shrinkTimeouts(page);
  state.enrollGate = new Promise<void>(() => {});
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await expect(claim.locator('[data-el="mode-locked"]')).toContainText('同じ条件（ツールあり）で申し込みます。');

  // The next answer says the balance is not enough: back to step 2, but the lock must not be dropped
  state.enrollGate = undefined;
  state.enrollError = { status: 403, code: 'wallet_unfunded', message: 'x' };
  await claim.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(funds).toHaveAttribute('data-status', 'error');
  state.enrollError = undefined;
  await funds.getByRole('button').first().click();
  await expect.poll(() => state.faucetCalls.length).toBe(2);
  state.balances.set(await publicKeyHex(page), 50n * 10n ** 18n);
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  await expect(claim.locator('[data-el="mode-locked"]')).toContainText('同じ条件（ツールあり）で申し込みます。');
  await expect(claim.locator('[data-el="claim-gets"]')).toHaveAttribute('data-mode', 'tools');
  expect(state.unexpected).toEqual([]);
});

test('while the enroll POST is slow, say so after 20 s and keep waiting (the limit is 90 s)', async ({ page }) => {
  const state = await mockAll(page);
  let release!: () => void;
  state.enrollGate = new Promise<void>((r) => (release = r));
  await page.clock.install();
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await page.clock.runFor(6_000);
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await expect(claim).toContainText('署名して、FLOP のゲートウェイに申し込んでいます');
  await page.clock.runFor(21_000);
  await expect(claim).toContainText('通常より時間がかかっています。このままお待ちください。');
  // Still waiting: no error yet, and when the answer comes the credits are received
  await expect(claim).toHaveAttribute('data-status', 'busy');
  release();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  expect(state.enrolls).toHaveLength(1);
  expect(state.unexpected).toEqual([]);
});

test('when the faucet does not answer in time but the funds arrive, the wait ends as arrived (no failure shown)', async ({
  page,
}) => {
  const state = await mockAll(page);
  await shrinkTimeouts(page);
  // The faucet never answers /fund, yet the funds do reach the address
  state.faucetGate = new Promise<void>(() => {});
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  const funds = page.locator('[data-step="funds"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect.poll(() => state.faucetCalls.length).toBe(1);
  state.balances.set(await publicKeyHex(page), 25n * 10n ** 18n);
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  await expect(funds).not.toContainText('faucet が応答しませんでした');
  expect(state.unexpected).toEqual([]);
});

test('when the RPC does not respond, say the balance cannot be read instead of waiting forever. Reload reads it once the RPC is back', async ({
  page,
}) => {
  const state = await mockAll(page);
  await shrinkTimeouts(page);
  let release!: () => void;
  state.rpcGate = new Promise<void>((r) => (release = r));
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);

  const bar = page.locator('.chat__status');
  await expect(bar).toContainText('残高を取得できませんでした。');
  await expect(page.locator('[data-step="funds"]').getByRole('button', { name: '残高を確認し直す' })).toBeVisible();

  state.rpcGate = undefined;
  release();
  state.balances.set(await publicKeyHex(page), 25n * 10n ** 18n);
  await bar.getByRole('button', { name: '再読み込み' }).click();
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('25 $FLOP');
  expect(state.unexpected).toEqual([]);
});

test('when chat history cannot be saved, say so only once. The chat can continue', async ({ page }) => {
  const state = await mockAll(page);
  // Every write to the encrypted history fails (the bearer store is left alone)
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'threads') throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  const funds = page.locator('[data-step="funds"]');
  const claim = page.locator('[data-step="claim"]');
  await funds.getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(funds).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  const input = page.getByRole('textbox', { name: '何でも聞いてみてください' });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  // Tools off: one request per message, so the two messages stay within the limit of 2 per minute
  const chip = page.locator('[data-el="tools-chip"]');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');

  const notice = page.getByText('このチャットをブラウザに保存できませんでした');
  await input.fill('one');
  await page.getByRole('button', { name: '質問する' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: one');
  await expect(notice).toBeVisible();

  // The notice belongs to that chat: starting a new chat clears it
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await expect(notice).toHaveCount(0);

  // No notice on the second failure (the notice clears before sending and the same one does not come back)
  await input.fill('two');
  await page.getByRole('button', { name: '質問する' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('Echo: two');
  await expect(notice).toHaveCount(0);
  expect(state.chats).toHaveLength(2);
  expect(state.unexpected).toEqual([]);
});

test('with no miner able to respond, the upstream proxy times out (524). Show the reason, keep the state in the bar, and put the sent text back in the input (issue #397)', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');

  // Cloudflare's 524 has the body "error code: 524", not JSON
  state.chatError = { status: 524, body: 'error code: 524' };
  const input = page.getByRole('textbox', { name: '何でも聞いてみてください' });
  await input.fill('こんにちは');
  await input.press('Enter');
  await expect(page.locator('.msg--assistant .msg__error')).toHaveText(
    '長く待っても、答えが返ってきませんでした。回線の状態や FLOP 側の状態によることがあります。時間をおいて、もう一度お試しください。',
  );
  // A 524 is an answer from FLOP's front layer, so it counts as FLOP's side
  await expect(page.locator('[data-el="recent-result"]').first()).toContainText(
    'FLOP 側のエラーで答えが返りませんでした',
  );
  await expect(input).toHaveValue('こんにちは');
});

test('when the model does not respond on the FLOP side (503 no admitted miner), show the reason and put the sent text back in the input. Once fixed, the same question is sent exactly once', async ({
  page,
}) => {
  const state = await mockAll(page);
  // A send after a tool waits until a slot of the 2-per-minute limit frees up, so advance the clock to check
  await page.clock.install();
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);
  const claim = page.locator('[data-step="claim"]');
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'faucet から無料で受け取る' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  // Before claiming (once step 2 is done), show the model FLOP would currently assign and that the expiry starts running from the claim
  await expect(claim).toContainText(
    '有効期限は受け取った時点から数えます。FLOP 側のエラーで、受け取ったあとも質問に答えが返らない時間帯があります。',
  );
  await expect(claim.locator('[data-el="tools-state"]')).toContainText(
    '今なら FLOP は qwen/qwen3-8b を割り当てる見込みですが、予約ではありません。',
  );
  await claim.getByRole('button', { name: 'クレジットを受け取る' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  // Tools are off by default: switch them on for this test
  await page.locator('[data-el="tools-chip"]').click();
  await expect(page.locator('[data-el="tools-chip"]')).toHaveAttribute('aria-pressed', 'true');
  expect(state.challengePurposes).toEqual(['hermes-tools-v1']);

  state.chatError = { status: 503, body: { error: "no admitted miner for model 'qwen/qwen3-8b' and budget" } };
  const input = page.getByRole('textbox', { name: '何でも聞いてみてください' });
  await input.fill('FLOP とは？');
  await input.press('Enter');
  await expect(page.locator('.msg--assistant .msg__error')).toHaveText(
    'FLOP のゲートウェイで、このモデルに対応できるマイナーが見つからないというエラーが返りました。時間をおいて、もう一度お試しください。',
  );
  // Keep the state in the bar too and put the sent text back in the input. The credits are measured, not assumed
  await expect(page.locator('[data-el="recent-result"]').first()).toContainText(
    'FLOP 側のエラーで答えが返りませんでした',
  );
  await expect(page.locator('[data-el="failure-credits"]')).toContainText('クレジットの残りは変わっていませんでした');
  await expect(input).toHaveValue('FLOP とは？');
  await expect(input).toHaveAttribute('placeholder', '直近の質問は答えが返りませんでした。もう一度送ることはできます');
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');

  // Once fixed, send again. The failed question stays in the history but goes to the gateway only once
  state.chatError = undefined;
  await input.press('Enter');
  // The failed send and this send used up the 2 for this minute. A send after a tool waits for a free slot and shows the wait time (avoids hitting 429)
  await expect(page.getByText(/1 分に 2 回までの制限のため、\d+ 秒待ってから続けます。/)).toBeVisible({
    timeout: 15_000,
  });
  const before = state.chats.length;
  await page.clock.runFor(61_000);
  await expect.poll(() => state.chats.length).toBe(before + 1);
  // With search: the model calls search_web, the browser queries DuckDuckGo and (since the text is Japanese) the ja Wikipedia, passes the results back and receives the answer
  const last = page.locator('.msg--assistant').last();
  await expect(last).toContainText('Echo: FLOP とは？ [found: FLOP Network]', { timeout: 15_000 });
  await expect(last.locator('[data-el="tool-traces"]')).toContainText('検索: FLOP とは？');
  await expect(last.locator('[data-el="tool-traces"]')).toContainText('2 件');
  await last.locator('[data-el="tool-traces"] summary').click();
  await expect(last.getByRole('link', { name: 'FLOP Network' })).toHaveAttribute('href', 'https://flop.network/');
  // Links in the answer: URLs from tool results are clickable. Others (which may carry the conversation in the query) are shown as text with the full URL
  await expect(last.locator('.md').getByRole('link', { name: 'source' })).toHaveAttribute(
    'href',
    'https://flop.network/',
  );
  await expect(last.locator('[data-el="unlinked"]')).toHaveText('more (https://evil.example/?d=chat)');
  await expect(last.getByRole('link', { name: /more/ })).toHaveCount(0);
  expect(state.searches.map((u) => new URL(u).host).sort()).toEqual(['api.duckduckgo.com', 'ja.wikipedia.org']);
  await expect(page.locator('[data-el="model-down"]')).toHaveCount(0);
  // First request (calls the tool) and second (answers with the tool results). The failed question is not resent, so there is only one user message
  const [ask, answerReq] = state.chats.slice(-2);
  expect(ask!.body.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['FLOP とは？']);
  expect((ask!.body as { tools?: unknown[] }).tools).toHaveLength(10);
  expect(answerReq!.body.messages.some((m) => m.role === 'tool')).toBe(true);
  // A send after a tool also counts toward "this minute" (the clock advanced 61 s, so the previous 2 are outside the window; only this one remains)
  await expect(page.locator('.chat__status')).toContainText('あと 1 回');
  expect(state.unexpected).toEqual([]);
});

test('when the balance cannot be read, show reload and re-read on press. The balance is re-read automatically every 30 s', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.rpcDown = true;
  await page.clock.install();
  await page.goto('/ja/');
  await loginWithKey(page, KEY_A, JA_LABELS);

  const bar = page.locator('.chat__status');
  await expect(bar).toContainText('残高を取得できませんでした。');
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('…');
  // While the balance is unknown, do not suggest the faucet; show only re-read
  const funds = page.locator('[data-step="funds"]');
  await expect(funds.getByRole('button', { name: '残高を確認し直す' })).toBeVisible();
  await expect(funds.getByRole('button', { name: 'faucet から無料で受け取る' })).toHaveCount(0);

  // Pressing reload after the RPC is back shows the balance
  state.rpcDown = false;
  state.balances.set(await publicKeyHex(page), 25n * 10n ** 18n);
  await bar.getByRole('button', { name: '再読み込み' }).click();
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('25 $FLOP');
  await expect(bar).toContainText('マイナーに直接払うときだけ使います');
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done');

  // The refresh button also re-reads
  const before = state.balanceReads;
  const refresh = bar.getByRole('button', { name: '残高を更新' });
  if (!(await refresh.isVisible())) await bar.getByRole('button', { name: '$FLOP 残高を見る' }).click();
  await refresh.click();
  await expect.poll(() => state.balanceReads).toBeGreaterThan(before);

  // Re-read automatically every 30 s. Keep the previous value even when reading fails
  state.balances.set(await publicKeyHex(page), 30n * 10n ** 18n);
  await page.clock.runFor(31_000);
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('30 $FLOP');
  state.rpcDown = true;
  await page.clock.runFor(31_000);
  await expect(bar).toContainText('残高を取得できませんでした。');
  await expect(bar.locator('[data-el="wallet-balance"]')).toHaveText('30 $FLOP');
  expect(state.faucetCalls).toHaveLength(0);
  expect(state.unexpected).toEqual([]);
});

test('login (en): creating a secret key requires saving and re-pasting to confirm. The key is not kept in plaintext in the browser, and the login survives reload and other pages', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('dialog.login')).toBeHidden();

  await openLogin(page);
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('button', { name: 'Create a new key' }).click();
  await expect(dialog.getByRole('heading', { name: 'Save your secret key' })).toBeVisible();
  const key = (await dialog.locator('[data-el="new-key"]').textContent())!;
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  // Cannot proceed until saved
  await expect(dialog.getByRole('checkbox')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();

  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download as a file' }).click();
  const download = await downloadPromise;
  const file = await readFile((await download.path())!, 'utf8');
  expect(file).toContain(key);
  expect(file).toContain('This site doesn’t keep a copy');

  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Next' }).click();
  // A wrong re-paste blocks progress. A correct one logs in
  await dialog.getByRole('textbox', { name: 'Secret key (64 hex characters)' }).fill('ab'.repeat(32));
  await dialog.getByRole('button', { name: 'Confirm and log in' }).click();
  await expect(dialog.locator('[data-el="confirm-error"]')).toContainText('doesn’t match');
  await dialog.getByRole('textbox', { name: 'Secret key (64 hex characters)' }).fill(key);
  await dialog.getByRole('button', { name: 'Confirm and log in' }).click();

  // Skip the passkey prompt (when this browser supports it)
  const skip = dialog.getByRole('button', { name: 'Not now' });
  const loggedIn = dialog.getByRole('heading', { name: 'You’re logged in' });
  await skip.or(loggedIn).first().waitFor();
  if (await skip.isVisible()) await skip.click();
  await expect(loggedIn).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  const address = await accountAddress(page);
  expect(address).toMatch(/^5[1-9A-HJ-NP-Za-km-z]{40,}$/);

  // The secret key is not stored in plaintext anywhere. All stored keys are non-extractable
  const dump = await dumpBrowserStorage(page);
  expect(dump.text).not.toContain(key);
  expect(dump.keys.length).toBeGreaterThanOrEqual(2);
  expect(dump.keys.every((k) => !k.extractable)).toBe(true);

  // Still logged in after reload and after navigating to another page
  const short = await page.locator('[data-el="acct-short"]').textContent();
  await page.reload();
  expect(await accountAddress(page)).toBe(address);
  await page.locator('.app-menu__btn').click();
  await page.locator('.app-menu__panel').getByRole('link', { name: 'Guide', exact: true }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await expect(page.locator('[data-el="acct-short"]')).toHaveText(short!);
  expect(state.unexpected).toEqual([]);
});

test('login (ja): an invalid key is rejected and a secret key logs in. Logging out removes the key', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/ja/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('dialog.login')).toBeHidden();

  await openLogin(page);
  const dialog = page.locator('dialog.login');
  await expect(dialog).toContainText('このサイトは FLOP testnet のアカウントで使います。');
  await openKeyEntry(page, JA_LABELS);
  await dialog.getByRole('textbox', { name: '秘密鍵（16 進 64 文字）' }).fill('abandon '.repeat(12));
  await dialog.locator('[data-step="paste"]').getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(dialog.locator('[data-el="paste-error"]')).toHaveText(
    '64 文字の秘密鍵ではありません。貼り付けた内容を確かめてください。',
  );
  await dialog.getByRole('textbox', { name: '秘密鍵（16 進 64 文字）' }).fill(KEY_A);
  await dialog.locator('[data-step="paste"]').getByRole('button', { name: 'ログイン', exact: true }).click();
  const skip = dialog.getByRole('button', { name: '今は設定しない' });
  const done = dialog.getByRole('button', { name: '完了' });
  await skip.or(done).first().waitFor();
  if (await skip.isVisible()) await skip.click();
  await done.click();
  expect(await accountAddress(page)).toMatch(/^5[1-9A-HJ-NP-Za-km-z]{40,}$/);

  // Logging out removes the key (only the encrypted history may remain)
  await page.locator('.account__chip').click();
  await page.getByRole('button', { name: 'ログアウト' }).click();
  await expect(page.locator('[data-el="acct-login"]')).toBeVisible();
  const dump = await dumpBrowserStorage(page);
  expect(dump.keys).toEqual([]);
  expect(dump.text).not.toContain(KEY_A);
  expect(state.unexpected).toEqual([]);
});

test('passkey (PRF) logs in without pasting the secret key', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'virtual authenticators exist only via Chromium CDP');
  const state = await mockAll(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto('/ja/');
  await openLogin(page);
  const dialog = page.locator('dialog.login');
  await openKeyEntry(page, JA_LABELS);
  await dialog.getByRole('textbox', { name: '秘密鍵（16 進 64 文字）' }).fill(KEY_A);
  await dialog.locator('[data-step="paste"]').getByRole('button', { name: 'ログイン', exact: true }).click();
  await dialog.getByRole('button', { name: 'パスキーを設定する' }).click();
  await expect(dialog.locator('[data-el="done-text"]')).toContainText('パスキーを設定しました');
  await dialog.getByRole('button', { name: '完了' }).click();
  const address = await accountAddress(page);
  expect(address).toMatch(/^5[1-9A-HJ-NP-Za-km-z]{40,}$/);

  // Only the seed encrypted with the passkey remains (no plaintext seed)
  expect((await dumpBrowserStorage(page)).text).not.toContain(KEY_A);

  await page.locator('.account__chip').click();
  await page.getByRole('button', { name: 'ログアウト' }).click();
  await openLogin(page);
  await dialog.getByRole('button', { name: 'パスキーでログイン' }).click();
  await expect(dialog.locator('[data-el="done-text"]')).toContainText('としてログインしました');
  await dialog.getByRole('button', { name: '完了' }).click();
  expect(await accountAddress(page)).toBe(address);
  expect(state.unexpected).toEqual([]);
});

test('with search: when a tool host returns a rate limit (429), show the reason and drop that tool before answering', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/');
  await loginWithKey(page, KEY_A);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  // Tools are off by default: switch them on for this test
  await page.locator('[data-el="tools-chip"]').click();
  await expect(page.locator('[data-el="tools-chip"]')).toHaveAttribute('aria-pressed', 'true');

  state.toolStatus = 429;
  // Hold the response to check the in-progress screen
  let release!: () => void;
  state.chatGate = new Promise((r) => (release = r));
  const input = page.getByRole('textbox', { name: 'Ask anything' });
  await input.fill('What is FLOP?');
  await page.getByRole('button', { name: 'Ask' }).click();
  const last = page.locator('.msg--assistant').last();
  await expect(last.locator('[data-el="phase"]')).toHaveText('Waiting for a FLOP miner to respond…');
  // Cannot send while responding: the send button becomes "stop" and Enter does not send (typing is still possible)
  await expect(page.getByRole('button', { name: 'Ask' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await input.fill('second question');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: 'New chat' })).toBeDisabled();
  // The phase text is shown before the request leaves (the agent module loads on demand), so wait for the mock to receive it
  await expect.poll(() => state.chats.length).toBe(1);
  // Hold the second stage (after passing the tool results) too, and check the display
  const firstGate = release;
  state.chatGate = new Promise((r) => (release = r));
  firstGate();
  await expect(last.locator('[data-el="phase"]')).toHaveText('Tool results sent. Waiting for the miner’s answer…');
  await expect.poll(() => state.chats.length).toBe(2);
  state.chatGate = undefined;
  release();
  await expect(last).toContainText('Echo: What is FLOP? [found: api.duckduckgo.com hit its free rate limit.', {
    timeout: 15_000,
  });
  // Show the host name and the rate limit (Retry-After is not readable from the browser, so the wait time is a rough guide)
  await expect(last.locator('[data-el="tool-error"]')).toHaveText(
    'api.duckduckgo.com has reached its free usage limit. Try again in a minute or two.',
  );
  // The second request does not pass the failed tool. The model is told "do not call it again; tell the user"
  const [, answerReq] = state.chats.slice(-2);
  const names = ((answerReq!.body as { tools?: Array<{ function: { name: string } }> }).tools ?? []).map(
    (t) => t.function.name,
  );
  expect(names).toHaveLength(9);
  expect(names).not.toContain('search_web');
  const toolMsg = answerReq!.body.messages.find((m) => m.role === 'tool')!;
  expect(String(toolMsg.content)).toContain('Do not call this tool again');
  // Text typed while responding is kept and can be sent when it finishes
  await expect(input).toHaveValue('second question');
  await expect(page.getByRole('button', { name: 'Ask' })).toBeVisible();
  expect(state.chats).toHaveLength(2);
  expect(state.unexpected).toEqual([]);
});

test('when the input limit is exceeded, summarize older turns and send the summary. The summary is stored with the conversation and the next time only the overflow is added', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.promptTokens = 1_200;
  await page.goto('/');
  await loginWithKey(page, KEY_A);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');

  // Tools off (remembered across the reloads below): each message is one request, so the request shapes below are exact
  const chip = page.locator('[data-el="tools-chip"]');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  const input = page.getByRole('textbox', { name: 'Ask anything' });
  const ask = async (q: string) => {
    await input.fill(q);
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(page.locator('.msg--assistant').last()).toContainText(`Echo: ${q.slice(0, 10)}`);
  };
  const long = (tag: string) => `${tag} ${'あ'.repeat(300)}`;
  await ask(long('Q1'));
  await ask(long('Q2'));
  expect(state.summaries).toBe(0);
  // Reset the 2-per-minute count (the summary also counts as one request)
  await page.reload();
  await page.locator('.chat__thread').first().click();
  await ask(long('Q3'));
  expect(state.summaries).toBe(1);
  await expect(page.locator('.msg--assistant').last().locator('[data-el="ctx-summarized"]')).toHaveText(
    '4 earlier messages sent as a summary',
  );
  const third = state.chats.at(-1)!.body.messages;
  expect(third.map((m) => m.role)).toEqual(['system', 'user']);
  expect(third[0]!.content).toContain('SUMMARY-1');

  // The summary survives reload (stored encrypted); next time only the newly overflowed part is added to the previous summary
  await page.reload();
  await page.locator('.chat__thread').first().click();
  await ask(long('Q4'));
  expect(state.summaries).toBe(2);
  const summaryReq = state.chats.at(-2)!.body.messages[1]!.content;
  expect(summaryReq).toContain('Earlier summary:\nSUMMARY-1');
  expect(summaryReq).toContain('Q3');
  expect(summaryReq).not.toContain('Q1');
  expect(state.chats.at(-1)!.body.messages[0]!.content).toContain('SUMMARY-2');
  // The plaintext summary is not stored
  expect((await dumpBrowserStorage(page)).text).not.toContain('SUMMARY-');
  expect(state.unexpected).toEqual([]);
});

test('with search: calculation runs inside a Worker (under the CSP), and a heavy expression times out instead of freezing the tab', async ({
  page,
}) => {
  const state = await mockAll(page);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await loginWithKey(page, KEY_A);
  await page.locator('[data-step="funds"]').getByRole('button', { name: 'Get free $FLOP' }).click();
  await expect(page.locator('[data-step="funds"]')).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const claim = page.locator('[data-step="claim"]');
  await claim.getByRole('button', { name: 'Get credits' }).click();
  await expect(page.locator('.chat__status [data-el="budget-remaining"]')).toHaveText('20,000');
  // Tools are off by default: switch them on for this test
  await page.locator('[data-el="tools-chip"]').click();
  await expect(page.locator('[data-el="tools-chip"]')).toHaveAttribute('aria-pressed', 'true');

  const input = page.getByRole('textbox', { name: 'Ask anything' });
  await input.fill('calc: 1.08^10 * 5000');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('.msg--assistant').last()).toContainText('[found: 10794.624986364]', { timeout: 15_000 });

  // Exponentially heavy recursion. The Worker is stopped by timeout and the page keeps running (reload before sending because of the 2-per-minute limit)
  await page.reload();
  await page.locator('.chat__thread').first().click();
  await input.fill('calc: f(n) = n < 2 ? n : f(n-1) + f(n-2); f(40)');
  await page.getByRole('button', { name: 'Ask' }).click();
  const last = page.locator('.msg--assistant').last();
  await expect(last.locator('[data-el="tool-error"]')).toHaveText('The tool couldn’t use this input.', {
    timeout: 15_000,
  });
  await expect(last).toContainText('took longer than 2 s');
  expect(errors.filter((e) => /Content Security Policy|Refused/.test(e))).toEqual([]);
  expect(state.unexpected).toEqual([]);
});
