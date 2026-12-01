// A pasted secret key gives two accounts: Ed25519 (keys made on this site) and sr25519 (keys from the FLOP SDK or
// Polkadot tools). The dialog picks the one that holds FLOP, asks only when it cannot tell, and an sr25519 login is held
// only in the tab: the seed is never stored, so a reload logs out.
import { ed25519 } from '@noble/curves/ed25519.js';
import { expect, test, type Page } from '@playwright/test';
import * as sr from '@scure/sr25519';
import {
  JA_LABELS,
  accountAddress,
  dumpBrowserStorage,
  mockAll,
  openKeyEntry,
  publicKeyHex,
  showAccount,
} from './mocks';

const KEY = '2a'.repeat(32);
const seed = Uint8Array.from({ length: 32 }, () => 0x2a);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const ED_PK = toHex(ed25519.getPublicKey(seed));
const SR_PK = toHex(sr.getPublicKey(sr.secretFromSeed(seed)));
const FLOP = 10n ** 18n;

async function pasteKey(page: Page) {
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  await openKeyEntry(page, JA_LABELS);
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('textbox', { name: JA_LABELS.field }).fill(KEY);
  await dialog.locator('[data-step="paste"]').getByRole('button', { name: JA_LABELS.submit, exact: true }).click();
  return dialog;
}

async function finish(page: Page) {
  const dialog = page.locator('dialog.login');
  const skip = dialog.getByRole('button', { name: JA_LABELS.skip });
  await skip.click();
  await dialog.getByRole('button', { name: JA_LABELS.done }).click();
}

test('a key whose sr25519 account holds FLOP logs in to it without asking, and the login ends on reload', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.balances.set(SR_PK, 3n * FLOP);
  await page.goto('/ja/');
  const dialog = await pasteKey(page);
  // The passkey offer says this kind of key logs out when the page closes
  await expect(dialog.locator('[data-el="passkey-memory-note"]')).toBeVisible();
  await finish(page);
  await showAccount(page);
  expect(await publicKeyHex(page)).toBe(SR_PK);
  await expect(page.locator('[data-el="acct-memory"]')).toContainText('この種類の鍵では');
  const dump = await dumpBrowserStorage(page);
  expect(dump.text).not.toContain(KEY);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-session', 'out');
  expect(state.unexpected).toEqual([]);
});

test('when both accounts hold FLOP, the dialog asks which one, with each balance, and logs in to the one chosen', async ({
  page,
}) => {
  const state = await mockAll(page);
  state.balances.set(ED_PK, 5n * FLOP);
  state.balances.set(SR_PK, 2n * FLOP);
  await page.goto('/ja/');
  const dialog = await pasteKey(page);
  const view = dialog.locator('[data-step="key-kind"]');
  await expect(view).toBeVisible();
  await expect(dialog.locator('.dlg__title, h2').first()).toContainText('どちらのアカウントですか');
  const site = view.getByRole('button', { name: /このサイトで作った鍵/ });
  const polkadot = view.getByRole('button', { name: /FLOP の SDK や Polkadot 系のツールで作った鍵/ });
  await expect(site).toContainText('残高 5.00 FLOP');
  await expect(polkadot).toContainText('残高 2.00 FLOP');
  // The key made here is the default
  await expect(site).toBeFocused();
  await polkadot.click();
  await finish(page);
  await showAccount(page);
  expect(await publicKeyHex(page)).toBe(SR_PK);
  expect(await accountAddress(page)).toMatch(/^5/);
  expect(state.unexpected).toEqual([]);
});

test('a key with no FLOP on either account logs in as a key made on this site, which stays after reload', async ({
  page,
}) => {
  const state = await mockAll(page);
  await page.goto('/ja/');
  const dialog = await pasteKey(page);
  await expect(dialog.locator('[data-el="passkey-memory-note"]')).toBeHidden();
  await finish(page);
  await showAccount(page);
  expect(await publicKeyHex(page)).toBe(ED_PK);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-session', 'in');
  expect(state.unexpected).toEqual([]);
});
