// Wallet accounts on the real network with a real wallet (polkadot{.js} extension), run by scripts/live-check.sh --wallet.
// The exception to AGENTS.md, Critical rule 4, as for the rest of live-check.sh: 1 faucet request, 1 credit claim and
// 2 chat sends (one paid directly, which signs one force_open; one with credits). The limits are enforced here.
//
// The account is created inside the wallet in a fresh browser profile, with a random password that is never written
// out; the wallet's recovery phrase is never read by this script. Screenshots are taken only of the site, never of
// the wallet's pages. The profile is deleted by live-check.sh afterwards.
//
// Usage (from live-check.sh): node scripts/live-check-wallet.mjs <url> <extension dir> <chromium> <output dir> [--connect-only]
// --connect-only stops after connecting the wallet: nothing is requested from the faucet, the gateway or a miner.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const [url, extDir, executablePath, out, flag] = process.argv.slice(2);
const connectOnly = flag === '--connect-only';
if (!url || !extDir || !executablePath || !out) {
  console.error('usage: live-check-wallet.mjs <url> <extension dir> <chromium> <output dir>');
  process.exit(2);
}
const LIMITS = { faucet: 1, claim: 1, send: 2 };
const used = { faucet: 0, claim: 0, send: 0 };
const spend = (k) => {
  if (used[k] >= LIMITS[k]) throw new Error(`limit reached: ${k}`);
  used[k] += 1;
};
const results = [];
const popups = [];
const t0 = Date.now();
const step = async (name, run) => {
  const start = Date.now();
  try {
    const note = await run();
    results.push({ step: name, ok: true, seconds: Math.round((Date.now() - start) / 1000), note: note ?? '' });
  } catch (e) {
    results.push({
      step: name,
      ok: false,
      seconds: Math.round((Date.now() - start) / 1000),
      note: String(e).slice(0, 400),
    });
    throw e;
  }
};
// Text from pages may include a recovery phrase on the wallet's own pages: never keep 12 lowercase words in a row
const redact = (s) =>
  s
    .replace(/\b([a-z]+\s+){11,23}[a-z]+\b/g, '[REDACTED]')
    .replace(/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g, '[REDACTED]');

const password = randomBytes(18).toString('base64url');
const ctx = await chromium.launchPersistentContext(`${out}/profile`, {
  headless: true,
  executablePath,
  viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
});
let page;
const shot = (n) => page.screenshot({ path: `${out}/shots/${n}.png` });

// The wallet's windows: connect, metadata, and signatures. Each is answered as a person would, and recorded.
ctx.on('page', (p) => {
  if (!p.url().startsWith('chrome-extension://')) return;
  void (async () => {
    const seen = new Set();
    for (let i = 0; i < 120 && !p.isClosed(); i++) {
      await p.waitForTimeout(500).catch(() => {});
      if (p.isClosed()) break;
      const text = await p
        .locator('body')
        .innerText()
        .catch(() => '');
      const title = text.split('\n').find((l) => l.trim()) ?? '';
      if (!title || seen.has(title + i)) continue;
      const button = (name) => p.getByRole('button', { name });
      if (/connection request/i.test(text)) {
        if (!seen.has('connect'))
          popups.push({ at: Math.round((Date.now() - t0) / 1000), kind: 'connect', text: redact(text).slice(0, 300) });
        seen.add('connect');
        // "Select all" toggles: press it only while no account is selected, then connect
        if (
          await button(/^Connect 0 /)
            .isVisible()
            .catch(() => false)
        )
          await p
            .getByText('Select all')
            .click()
            .catch(() => {});
        const connect = button(/^Connect [1-9]/);
        if (await connect.isVisible({ timeout: 2000 }).catch(() => false)) await connect.click().catch(() => {});
      } else if (
        /metadata/i.test(text) &&
        (await button(/metadata update/i)
          .isVisible()
          .catch(() => false))
      ) {
        popups.push({ at: Math.round((Date.now() - t0) / 1000), kind: 'metadata', text: redact(text).slice(0, 400) });
        await button(/metadata update/i)
          .click()
          .catch(() => {});
      } else if (
        await p
          .locator('input[type=password]')
          .isVisible()
          .catch(() => false)
      ) {
        const kind = /transaction/i.test(text) ? 'sign-transaction' : 'sign-message';
        popups.push({ at: Math.round((Date.now() - t0) / 1000), kind, text: redact(text).slice(0, 900) });
        await p.locator('input[type=password]').fill(password);
        await button(/^Sign the /).click();
        await p.waitForTimeout(1500).catch(() => {});
      }
    }
  })();
});

let exit = 0;
try {
  await step('wallet: create a throwaway account in the extension', async () => {
    let [sw] = ctx.serviceWorkers();
    sw ??= await ctx.waitForEvent('serviceworker');
    const id = new URL(sw.url()).host;
    const e = await ctx.newPage();
    await e.goto(`chrome-extension://${id}/index.html`);
    await e.getByRole('button', { name: 'Understood, let me continue' }).click();
    await e
      .getByRole('button', { name: 'I Understand' })
      .click({ timeout: 3000 })
      .catch(() => {});
    await e.goto(`chrome-extension://${id}/index.html#/account/create`);
    await e.getByText('I have saved my mnemonic seed safely.').click();
    await e.getByRole('button', { name: 'Next step' }).click();
    await e.locator('input[type=text]').fill('flop-ai-chat live check');
    await e.locator('input[type=password]').first().fill(password);
    await e.waitForTimeout(300);
    const pws = e.locator('input[type=password]');
    if ((await pws.count()) > 1) await pws.nth(1).fill(password);
    await e.getByRole('button', { name: 'Add the account with the generated seed' }).click();
    await e.getByText('flop-ai-chat live check').waitFor();
    await e.close();
  });

  page = await ctx.newPage();
  await step('site: connect the wallet from the account dialog', async () => {
    await page.goto(url);
    await page.locator('[data-el="acct-login"]').click();
    await page.locator('dialog.login [data-act="existing"]').click();
    const row = page.locator('dialog.login [data-step="existing"] [data-act="wallet"]').first();
    await row.waitFor();
    const label = (await row.innerText()).split('\n')[0];
    await shot('01-choose');
    await row.click();
    await page.locator('dialog.login').waitFor({ state: 'hidden', timeout: 60_000 });
    const who = await page.locator('[data-el="acct-wallet"]').textContent();
    await shot('02-logged-in');
    return `row "${label}", account ${who?.trim()}`;
  });

  if (connectOnly) throw new Error('stop: --connect-only');

  await step('faucet (1 request)', async () => {
    const funds = page.locator('[data-step="funds"]');
    spend('faucet');
    await funds.getByRole('button', { name: 'Get free $FLOP' }).click();
    await page
      .locator('[data-step="funds"][data-status="done"], [data-step="funds"][data-status="error"]')
      .waitFor({ timeout: 180_000 });
    await shot('03-faucet');
    const status = await funds.getAttribute('data-status');
    const text = (await funds.innerText()).replace(/\s+/g, ' ').slice(0, 300);
    if (status !== 'done') throw new Error(`faucet: ${text}`);
    return text;
  });

  const send = async (question) => {
    spend('send');
    const input = page.getByRole('textbox', { name: 'Ask anything' });
    await input.waitFor({ timeout: 180_000 });
    const chip = page.locator('[data-el="tools-chip"]');
    if ((await chip.getAttribute('aria-pressed').catch(() => null)) === 'true') await chip.click();
    const before = await page.locator('.msg--assistant').count();
    await input.fill(question);
    await page.getByRole('button', { name: 'Ask' }).click();
    const answer = page.locator('.msg--assistant').nth(before);
    // The reply is over when "Stop" gives way to "Ask" again (a wallet signature and the channel open come first)
    await answer.waitFor();
    await page.getByRole('button', { name: 'Stop' }).waitFor({ state: 'hidden', timeout: 300_000 });
    await page.waitForTimeout(1500);
    const text = (await answer.innerText()).replace(/\s+/g, ' ').slice(0, 600);
    if (await answer.locator('.msg__error, [role="alert"]').count()) throw new Error(`failed: ${text}`);
    if (/Waiting for/i.test(text) || text.length < 40) throw new Error(`no answer: ${text}`);
    return text;
  };

  await step('direct payment: first message (the wallet signs one force_open)', async () => {
    await shot('04-direct-ready');
    const a = await send('What is FLOP Network? Two sentences.');
    await shot('05-direct-answer');
    return a;
  });

  await step('credits: claim once (the wallet signs the enrollment message)', async () => {
    const bar = page.locator('.chat__status');
    await bar.getByRole('button', { name: 'Change' }).click();
    await bar.getByRole('radio', { name: /^Free credits/ }).click();
    // With a chat open, the credit steps sit behind the bar above the input: open them first
    const resume = page.locator('[data-el="resume"]').getByRole('button', { name: 'Get credits' });
    const claim = page.locator('[data-step="claim"]');
    await resume
      .or(claim.getByRole('button', { name: 'Get credits' }))
      .first()
      .waitFor({ timeout: 60_000 });
    if (await resume.isVisible()) await resume.click();
    await claim.getByRole('button', { name: 'Get credits' }).waitFor({ timeout: 60_000 });
    await shot('06-claim');
    spend('claim');
    await claim.getByRole('button', { name: 'Get credits' }).click();
    // Done when the claim step goes away (the chat or the ready screen takes its place), or fails
    const failed = page.locator('[data-step="claim"][data-status="error"]');
    await Promise.race([claim.waitFor({ state: 'detached', timeout: 180_000 }), failed.waitFor({ timeout: 180_000 })]);
    await shot('07-claimed');
    if (await page.locator('[data-step="claim"][data-status="error"]').count())
      throw new Error((await claim.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    return (
      await page
        .locator('[data-el="ready-model"]')
        .textContent()
        .catch(() => '')
    )?.trim();
  });

  await step('credits: one message', async () => {
    const a = await send('What is the capital of Japan?');
    await shot('08-credits-answer');
    return a;
  });

  await step('phone width (no send); then wait for the direct channel to settle', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(800);
    await shot('09-phone');
    const wide = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
    if (wide > 390) throw new Error(`horizontal overflow: ${wide}px`);
    // The direct channel closed when the payment method changed; its settlement needs the page open a little longer
    await page.waitForTimeout(30_000);
  });
} catch (e) {
  await page?.screenshot({ path: `${out}/shots/99-failed.png` }).catch(() => {});
  exit = connectOnly && String(e).includes('--connect-only') ? 0 : 1;
} finally {
  writeFileSync(`${out}/wallet-report.json`, JSON.stringify({ url, used, limits: LIMITS, results, popups }, null, 2));
  await ctx.close();
}
console.log(
  JSON.stringify({ used, results: results.map((r) => `${r.ok ? 'ok ' : 'NG '} ${r.step} (${r.seconds}s)`) }, null, 2),
);
process.exit(exit);
