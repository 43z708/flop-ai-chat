// Site-wide login UI. Policy: docs/architecture.md, "Login and keys".
// - The seed (secret key) is held in this module's variables only during creation, login and passkey registration, and wiped with fill(0) afterwards.
// - Nothing is sent to this site's server. Only what the user explicitly triggers ("Copy", "Download") leaves the page.
// Why this file is long (about 380 lines): the variables that hold the seed (heldSeed etc.) and every path that wipes them with fill(0) are confined to one closure.
// Splitting the flows (creation, login, passkey registration) into files would make the seed cross module boundaries and make a missed wipe harder to spot.
import { shortAddress } from '../lib/format';
import { KEY_SCHEMES, publicIdentity, seedFromHex, seedToHex, type KeyScheme } from '../lib/flop/identity';
import { createChain, faucetLimits, formatFlop, fundAndWait } from '../lib/flop/chain';
import { faucetClosedKey, fundOutcomeKey, refusalDetails } from '../lib/faucet-text';
import {
  lastWallet,
  loadSession,
  loginWithSeed,
  loginWithWallet,
  logout,
  SeedAccountTakenError,
  onSessionChange,
  WalletAccountTakenError,
  type Session,
} from '../lib/flop/session';
import { HISTORY_CLEARED_EVENT, idb } from '../lib/flop/db';
import {
  detectWallets,
  enableWallet,
  ExtensionError,
  foundWallets,
  KNOWN_WALLETS,
  sortAccounts,
  type FoundWallet,
  type WalletAccount,
} from '../lib/flop/extension/inject';
import { controlDialog } from './dialog';
import { READ_TIMEOUT_MS, timeoutSignal } from '../lib/flop/timeout';
import {
  passkeyMaybeSupported,
  PasskeyError,
  registerPasskey,
  removePasskey,
  storedPasskeys,
  unlockWithPasskey,
} from '../lib/flop/passkey';

type Step =
  | 'choose'
  | 'existing'
  | 'paste'
  | 'key-kind'
  | 'save'
  | 'confirm'
  | 'passkey-offer'
  | 'done'
  | 'wallet'
  | 'accounts'
  | 'wallets';

/** One of the two accounts a pasted key gives, as the key-kind view lists it (balance absent: it could not be read) */
interface KeyKindRow {
  scheme: KeyScheme;
  address: string;
  balance?: bigint;
}

const TITLES: Record<Step, string> = {
  choose: 'acct.title',
  existing: 'acct.existing',
  paste: 'acct.pasteTitle',
  'key-kind': 'acct.keyKindTitle',
  wallet: 'acct.walletTitle',
  accounts: 'acct.accountsTitle',
  wallets: 'acct.walletsTitle',
  save: 'acct.saveTitle',
  confirm: 'acct.confirmTitle',
  'passkey-offer': 'acct.passkeyTitle',
  done: 'acct.doneTitle',
};

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- both arrays have the same length (checked above); this compares seeds, so the line is not rewritten
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** querySelector that fails loudly: the markup in Account.astro is part of this file's contract */
function must<T extends Element>(el: T | null, what: string): T {
  if (!el) throw new Error(`account: missing element: ${what}`);
  return el;
}

/** A DOM listener that may be async. A rejection is not handled here: it surfaces as an unhandled rejection, as it did before. */
function listen(target: EventTarget, type: string, handler: (e: Event) => unknown): void {
  target.addEventListener(type, (e) => {
    void handler(e);
  });
}

export function mountAccount(widget: HTMLElement, dialog: HTMLDialogElement): void {
  const str = JSON.parse(widget.dataset.strings ?? '{}') as Record<string, string>;
  const locale = widget.dataset.locale ?? 'en';
  const S = (k: string, vars: Record<string, string> = {}) =>
    (str[k] ?? k).replace(/\{(\w+)\}/g, (_, v: string) => vars[v] ?? '');
  // The caller names the element type; the DOM cannot know it. Both fail loudly if Account.astro and this file disagree.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- see above
  const w = <T extends HTMLElement = HTMLElement>(name: string) =>
    must(widget.querySelector<T>(`[data-el="${name}"]`), name);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- see above
  const d = <T extends HTMLElement = HTMLElement>(name: string) =>
    must(dialog.querySelector<T>(`[data-el="${name}"]`), name);
  const chain = createChain();

  // The secret key input is type="text" with only the display masked (so it is not saved as a password). In browsers that cannot mask it, it reverts to type="password"
  if (!CSS.supports('-webkit-text-security', 'disc')) {
    for (const input of dialog.querySelectorAll<HTMLInputElement>('input.secret')) input.type = 'password';
  }

  // The seed being created, and the seed right after login (until the passkey registration decision is made). Both are memory only
  let newSeed: Uint8Array | undefined;
  let heldSeed: Uint8Array | undefined;
  /** The key type of heldSeed */
  let heldScheme: KeyScheme = 'ed25519';
  /** A pasted seed while the user chooses which of its two accounts is theirs (the key-kind view). Memory only */
  let pickSeed: Uint8Array | undefined;
  let mode: 'login' | 'passkey-setup' = 'login';
  let session: Session | null = null;

  function wipe() {
    newSeed?.fill(0);
    heldSeed?.fill(0);
    pickSeed?.fill(0);
    newSeed = heldSeed = pickSeed = undefined;
    heldScheme = 'ed25519';
    d('new-key').textContent = '';
    for (const input of dialog.querySelectorAll('input')) {
      if (input.type === 'checkbox') input.checked = false;
      else input.value = '';
    }
    for (const e of dialog.querySelectorAll('.error')) e.textContent = '';
  }

  let step: Step = 'choose';
  /** The title of the first view: "Log in" when this browser remembers a way back (a passkey or a wallet), else "Get started" */
  let returning = false;
  const dlg = controlDialog(dialog, {
    onClose: () => {
      stopWallet();
      wipe();
    },
    onBack: () => void actions.back?.(),
    // A new key that has not been confirmed yet would be lost
    confirmClose: () => !newSeed || confirm(S('acct.closeConfirm')),
  });
  const BACK: Partial<Record<Step, true>> = {
    existing: true,
    paste: true,
    'key-kind': true,
    confirm: true,
    wallet: true,
    accounts: true,
    wallets: true,
  };

  function show(next: Step, vars: Record<string, string> = {}) {
    step = next;
    const key =
      mode === 'passkey-setup' && next === 'paste'
        ? 'acct.passkeyTitle'
        : next === 'choose' && returning
          ? 'acct.titleReturn'
          : TITLES[next];
    dlg.show(next, S(key, vars), { back: Boolean(BACK[next]) && !(mode === 'passkey-setup' && next === 'paste') });
    d('login-error').textContent = '';
    // Current position in the key-creation steps (save, then confirm). Not shown in other steps
    const steps = d('login-steps');
    steps.hidden = step !== 'save' && step !== 'confirm';
    for (const li of steps.querySelectorAll<HTMLElement>('li')) {
      if (li.dataset.for === step) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    }
    (firstFocus(next) ?? d('login-title')).focus();
    autoFocus = true;
  }
  // Focus that show() placed (not the user): the rows found a moment later may move it to the highlighted row
  let autoFocus = false;
  for (const type of ['keydown', 'pointerdown']) dialog.addEventListener(type, () => (autoFocus = false));

  /** Where focus goes in a view: its input, else the highlighted row, else the first row or button that is shown */
  function firstFocus(view: Step): HTMLElement | null {
    const at = `[data-step="${view}"]`;
    const row = `li:not([hidden]) > .login__row:not(:disabled)`;
    return (
      dialog.querySelector<HTMLElement>(`${at} input:not([type=checkbox])`) ??
      dialog.querySelector<HTMLElement>(`${at} ${row}[data-primary]`) ??
      dialog.querySelector<HTMLElement>(`${at} .btn, ${at} ${row}`)
    );
  }

  // --- Ways in. First view: a way back this browser remembers (passkey, the last wallet), a new key, or one the user has.
  // "One you have": each wallet found in this browser ("Use Talisman"), or where to get one; and the secret key made here ---
  const walletName = (id: string) =>
    foundWallets().find((w) => w.id === id)?.name ?? KNOWN_WALLETS.find((w) => w.id === id)?.name ?? id;

  function walletRow(w: FoundWallet, last: { source: string; address: string } | null): HTMLElement {
    const tpl = d<HTMLTemplateElement>('wallet-row-tpl');
    const li = must(tpl.content.firstElementChild, 'wallet row').cloneNode(true) as HTMLElement;
    li.dataset.walletRow = '';
    const btn = must(li.querySelector<HTMLButtonElement>('button'), 'wallet row button');
    btn.dataset.wallet = w.id;
    const again = last?.source === w.id;
    must(btn.querySelector('b'), 'b').textContent = S(again ? 'acct.walletContinue' : 'acct.walletUse', {
      wallet: w.name,
    });
    must(btn.querySelector('span'), 'span').textContent = again
      ? shortAddress(last.address)
      : S('acct.walletNote', { wallet: w.name });
    return li;
  }

  function markPrimary(rows: HTMLElement, primary: HTMLElement | null | undefined) {
    for (const b of rows.querySelectorAll<HTMLElement>('.login__row')) delete b.dataset.primary;
    if (primary) primary.dataset.primary = '';
  }

  async function refreshEntries() {
    const [supported, records, last] = await Promise.all([passkeyMaybeSupported(), storedPasskeys(), lastWallet()]);
    // The rows are rebuilt below: keep focus on the same row (or on the view) rather than losing it to the page
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusedWallet = focused?.closest<HTMLElement>('[data-wallet-row]') ? focused.dataset.wallet : undefined;
    const focusedHere = Boolean(focused && dialog.contains(focused) && focused !== dialog);
    const passkey = supported && records.length > 0;
    d('passkey-row').hidden = !passkey;
    const wallets = foundWallets().sort((a, b) => Number(b.id === last?.source) - Number(a.id === last?.source));
    const lastFound = last ? wallets.find((w) => w.id === last.source) : undefined;

    // First view: the last wallet used, when it is still here, next to the passkey
    const rows = d('entry-rows');
    for (const li of rows.querySelectorAll('[data-wallet-row]')) li.remove();
    if (lastFound) rows.insertBefore(walletRow(lastFound, last), d('create-row'));
    returning = passkey || Boolean(lastFound);
    markPrimary(
      rows,
      returning
        ? rows.querySelector<HTMLElement>('li:not([hidden]) .login__row')
        : d('create-row').querySelector('button'),
    );

    // "One you have": every wallet found, then the secret key
    const existing = d('existing-rows');
    for (const li of existing.querySelectorAll('[data-wallet-row]')) li.remove();
    for (const w of wallets) existing.insertBefore(walletRow(w, last), d('no-wallet-row'));
    d('no-wallet-row').hidden = wallets.length > 0;
    // The first wallet found; with none (always so on phones), the secret key rather than the install list
    markPrimary(
      existing,
      wallets.length > 0
        ? existing.querySelector<HTMLElement>('[data-wallet-row] .login__row')
        : d('paste-row').querySelector('button'),
    );

    if (step === 'choose' && dialog.open)
      d('login-title').textContent = S(returning ? 'acct.titleReturn' : 'acct.title');
    if (dialog.open && (step === 'choose' || step === 'existing')) {
      const view = `[data-step="${step}"]`;
      const same = focusedWallet
        ? dialog.querySelector<HTMLElement>(`${view} [data-wallet="${CSS.escape(focusedWallet)}"]`)
        : null;
      const stillShown = focused?.isConnected && focused.offsetParent !== null;
      // Move focus only when it was on a row that went away, or is nowhere in the view (the view opened before its rows were known)
      if (same) same.focus();
      else if (autoFocus || !focusedHere || !stillShown || focused === d('login-title')) firstFocus(step)?.focus();
    }
  }

  // --- Wallet: ask the one picked; then pick the account (skipped when there is one) ---
  let walletRun = 0;
  let walletAbort: AbortController | undefined;
  let walletHint: ReturnType<typeof setTimeout> | undefined;
  let pendingWallet: FoundWallet | undefined;
  let pendingAccounts: WalletAccount[] = [];
  let walletFrom: 'choose' | 'existing' = 'existing';

  function stopWallet() {
    walletRun++;
    walletAbort?.abort();
    walletAbort = undefined;
    clearTimeout(walletHint);
  }

  async function startWallet(w: FoundWallet) {
    stopWallet();
    const run = walletRun;
    walletAbort = new AbortController();
    pendingWallet = w;
    d('wallet-wait').textContent = S('acct.walletWait', { wallet: w.name });
    d('wallet-hint').hidden = true;
    d('wallet-error').textContent = '';
    d('wallet-retry').hidden = true;
    d('wallet-cancel').textContent = S('acct.walletStop');
    show('wallet', { wallet: w.name });
    // No answer yet: the wallet's window may be behind this one, the wallet may be locked, or it only shows a badge
    walletHint = setTimeout(() => {
      if (run !== walletRun) return;
      d('wallet-hint').textContent = S('acct.walletHint', { wallet: w.name });
      d('wallet-hint').hidden = false;
    }, 4_000);
    try {
      const ext = await enableWallet(w.id, walletAbort.signal);
      const sorted = sortAccounts(await ext.accounts.get());
      if (run !== walletRun) return;
      clearTimeout(walletHint);
      if (sorted.usable.length === 0) throw new ExtensionError('no-accounts', 'no usable account');
      const last = await lastWallet();
      if (run !== walletRun) return;
      pendingAccounts = sorted.usable.sort(
        (a, b) => Number(b.address === last?.address) - Number(a.address === last?.address),
      );
      const [only] = pendingAccounts;
      if (only && pendingAccounts.length === 1) {
        await useAccount(w, only);
        return;
      }
      showAccounts(sorted.unusable.length > 0);
    } catch (e) {
      if (run !== walletRun) return;
      clearTimeout(walletHint);
      if (e instanceof ExtensionError && e.code === 'cancelled') return;
      walletFailed(w, e);
    }
  }

  function walletFailed(w: FoundWallet, e: unknown) {
    const code = e instanceof ExtensionError ? e.code : undefined;
    const key =
      e instanceof WalletAccountTakenError
        ? 'acct.walletTaken'
        : code === 'no-accounts'
          ? 'acct.walletNoAccounts'
          : code === 'refused'
            ? 'acct.walletRefused'
            : code === 'not-found'
              ? 'acct.walletGone'
              : 'acct.walletFailed';
    d('wallet-wait').textContent = '';
    d('wallet-hint').hidden = true;
    d('wallet-error').textContent = S(key, { wallet: w.name });
    d('wallet-retry').hidden = code === 'not-found' || e instanceof WalletAccountTakenError;
    d('wallet-cancel').textContent = S('acct.back');
    if (step !== 'wallet') show('wallet', { wallet: w.name });
  }

  function showAccounts(someUnusable: boolean) {
    const list = d('account-rows');
    list.replaceChildren();
    for (const a of pendingAccounts) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'login__row';
      btn.dataset.act = 'account';
      btn.dataset.address = a.address;
      const b = document.createElement('b');
      // The account's name comes from the wallet: external text, rendered as text only
      b.textContent = a.name ?? shortAddress(a.address);
      const span = document.createElement('span');
      span.textContent = shortAddress(a.address);
      btn.append(b, span);
      li.append(btn);
      list.append(li);
    }
    d('unusable-note').hidden = !someUnusable;
    show('accounts', { wallet: pendingWallet?.name ?? '' });
  }

  async function useAccount(w: FoundWallet, a: WalletAccount) {
    // Stopped or closed meanwhile: do not log in behind the user's back
    if (!dlg.el.open) return;
    try {
      await loginWithWallet(w.id, a);
      dlg.close();
    } catch (e) {
      walletFailed(w, e);
    }
  }

  function showInstall() {
    const list = d('install-rows');
    list.replaceChildren();
    for (const w of KNOWN_WALLETS) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'login__row';
      a.href = w.install;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const b = document.createElement('b');
      b.textContent = w.name;
      const span = document.createElement('span');
      span.textContent = S('acct.walletGet', { wallet: w.name });
      a.append(b, span);
      li.append(a);
      list.append(li);
    }
    // Phones have no extensions; the wallets' own apps open sites in their browser
    d('wallets-note').textContent = S(
      matchMedia('(pointer: coarse)').matches ? 'acct.walletsMobile' : 'acct.walletsNote',
    );
    show('wallets');
  }

  // A wallet installed while the dialog is open shows up when the user comes back to this tab (no reload needed)
  const recheck = () => {
    if (!dialog.open || (step !== 'choose' && step !== 'existing' && step !== 'wallets')) return;
    void detectWallets(1_500).then(async (found) => {
      await refreshEntries();
      if (step === 'wallets' && found.length > 0) show('existing');
    });
  };
  window.addEventListener('focus', recheck);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheck();
  });

  async function canOfferPasskey(address: string): Promise<boolean> {
    if (!(await passkeyMaybeSupported())) return false;
    return !(await storedPasskeys()).some((r) => r.address === address);
  }

  /** Bumped by every open(): a balance read that finishes after the dialog was reopened or left must not log in */
  let openCount = 0;

  function open(start: string) {
    openCount++;
    wipe();
    stopWallet();
    mode = start === 'passkey-setup' ? 'passkey-setup' : 'login';
    d('paste-lead').textContent = S(mode === 'passkey-setup' ? 'acct.passkeySetupLead' : 'acct.pasteLead');
    d('paste-submit').textContent = S(mode === 'passkey-setup' ? 'acct.next' : 'acct.loginBtn');
    if (start === 'create') startCreate();
    else if (start === 'existing') show('existing');
    else show(mode === 'passkey-setup' || start === 'paste' ? 'paste' : 'choose');
    void refreshEntries();
    // Wallets inject a moment after load: look again shortly
    void detectWallets().then(() => refreshEntries());
  }

  function finish(text: string) {
    heldSeed?.fill(0);
    heldSeed = undefined;
    d('done-text').textContent = text;
    show('done');
  }

  /** "Logged in as …", plus, for a login held only in this tab, that closing the page logs out */
  const doneText = (s: Session) =>
    S(s.scheme === 'sr25519' ? 'acct.doneTextKey' : 'acct.doneText', { address: shortAddress(s.address) });

  /** Right after login. Suggest a passkey, or finish */
  async function afterLogin(seed: Uint8Array, s: Session) {
    heldSeed = seed;
    heldScheme = s.scheme ?? 'ed25519';
    d('passkey-memory-note').hidden = s.scheme !== 'sr25519';
    if (await canOfferPasskey(s.address)) show('passkey-offer');
    else finish(doneText(s));
  }

  /** Whether this browser has anything for the address: history, a credit key, or a passkey */
  async function knownHere(address: string): Promise<boolean> {
    try {
      const [threads, bearer, vault] = await Promise.all([
        idb.byAddress<unknown>('threads', address),
        idb.get<unknown>('bearer', address),
        storedPasskeys(),
      ]);
      return threads.length > 0 || Boolean(bearer) || vault.some((r) => r.address === address);
    } catch {
      return false;
    }
  }

  /**
   * One seed gives two accounts (Ed25519: keys made here; sr25519: keys from Polkadot tools and the FLOP SDK).
   * Pick the one the user has been using without asking: the one this browser knows, else the only one holding FLOP,
   * else (neither holds any) the key made here. When both hold FLOP or the chain cannot be read, the user chooses,
   * with each account's balance shown.
   */
  async function pickScheme(seed: Uint8Array): Promise<{ scheme: KeyScheme } | { ask: KeyKindRow[] }> {
    const options = KEY_SCHEMES.map((scheme) => ({ scheme, address: publicIdentity(seed, scheme).address }));
    const known = await Promise.all(options.map((o) => knownHere(o.address)));
    if (known.filter(Boolean).length === 1) return { scheme: options[known.indexOf(true)]?.scheme ?? 'ed25519' };
    const balances = await Promise.all(
      options.map((o) => chain.freeBalance(o.address, timeoutSignal(READ_TIMEOUT_MS)).catch(() => undefined)),
    );
    if (balances.every((b) => b !== undefined)) {
      const funded = balances.map((b) => b > 0n);
      const n = funded.filter(Boolean).length;
      if (n === 1) return { scheme: options[funded.indexOf(true)]?.scheme ?? 'ed25519' };
      // Neither holds FLOP: most likely a key made here that has not received any yet
      if (n === 0) return { scheme: 'ed25519' };
    }
    return { ask: options.map((o, i) => ({ ...o, balance: balances[i] })) };
  }

  function showKeyKinds(rows: KeyKindRow[]) {
    const list = d('key-kind-rows');
    list.replaceChildren();
    for (const r of rows) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'login__row';
      btn.dataset.act = 'key-kind';
      btn.dataset.scheme = r.scheme;
      // The key made here comes first and is the default
      if (r.scheme === 'ed25519') btn.dataset.primary = '';
      const b = document.createElement('b');
      b.textContent = S(r.scheme === 'sr25519' ? 'acct.keyKindPolkadot' : 'acct.keyKindSite');
      const span = document.createElement('span');
      span.textContent =
        r.balance === undefined
          ? S('acct.keyKindNoBalance', { address: shortAddress(r.address) })
          : S('acct.keyKindDetail', { address: shortAddress(r.address), balance: formatFlop(r.balance) });
      btn.append(b, span);
      li.append(btn);
      list.append(li);
    }
    show('key-kind');
  }

  /** Log in with a pasted seed. On failure the seed is wiped and the paste view says why */
  async function loginPasted(seed: Uint8Array, scheme: KeyScheme) {
    try {
      await afterLogin(seed, await loginWithSeed(seed, scheme));
    } catch (e) {
      seed.fill(0);
      show('paste');
      d('paste-error').textContent = S(e instanceof SeedAccountTakenError ? 'acct.seedTaken' : 'acct.loginFailed');
    }
  }

  function startCreate() {
    wipe();
    newSeed = crypto.getRandomValues(new Uint8Array(32));
    d('new-key').textContent = seedToHex(newSeed);
    d<HTMLInputElement>('saved-check').disabled = true;
    d<HTMLButtonElement>('save-next').disabled = true;
    d('saved-hint').hidden = false;
    d('save-status').textContent = '';
    show('save');
  }

  function markSaved(message: string) {
    d<HTMLInputElement>('saved-check').disabled = false;
    d('saved-hint').hidden = true;
    d('save-status').textContent = message;
  }

  const actions: Record<string, (btn?: HTMLElement) => void | Promise<void>> = {
    'goto-paste': () => show('paste'),
    existing: () => show('existing'),
    back: () => {
      stopWallet();
      if (step === 'confirm') show('save');
      else if (step === 'key-kind') {
        pickSeed?.fill(0);
        pickSeed = undefined;
        show('paste');
      } else if (mode === 'passkey-setup') dlg.close();
      // A wallet, its accounts, the install list and the key all sit under "one you have"
      // A wallet and its accounts go back to the view the wallet was picked in ("Continue with" sits on the first view)
      else if (step === 'wallet' || step === 'accounts') show(walletFrom);
      // The key and the install list sit under "one you have"
      else if (step === 'paste' || step === 'wallets') show('existing');
      else show('choose');
    },
    wallet: (btn) => {
      walletFrom = step === 'choose' ? 'choose' : 'existing';
      const w = foundWallets().find((x) => x.id === btn?.dataset.wallet);
      if (w) void startWallet(w);
      else void refreshEntries();
    },
    'wallet-retry': () => {
      if (pendingWallet) void startWallet(pendingWallet);
    },
    account: (btn) => {
      const a = pendingAccounts.find((x) => x.address === btn?.dataset.address);
      if (a && pendingWallet) void useAccount(pendingWallet, a);
    },
    'key-kind': async (btn) => {
      const seed = pickSeed;
      const scheme = btn?.dataset.scheme;
      if (!seed || (scheme !== 'ed25519' && scheme !== 'sr25519')) return;
      pickSeed = undefined;
      await loginPasted(seed, scheme);
    },
    wallets: showInstall,
    create: startCreate,
    'cancel-create': () => {
      wipe();
      show('choose');
    },
    'goto-save': () => show('save'),
    'goto-confirm': () => show('confirm'),
    close: () => dlg.close(),
    'copy-key': async () => {
      if (!newSeed) return;
      await navigator.clipboard.writeText(seedToHex(newSeed));
      markSaved(S('copied'));
    },
    'download-key': () => {
      if (!newSeed) return;
      const { address } = publicIdentity(newSeed);
      const text = [
        S('acct.fileTitle'),
        '',
        `${S('acct.address')}: ${address}`,
        `${S('id.keyLabel')}: ${seedToHex(newSeed)}`,
        '',
        S('acct.fileNote'),
        new Date().toISOString(),
        '',
      ].join('\n');
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `flop-ai-chat-key-${address.slice(0, 8)}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      markSaved(S('acct.downloaded'));
    },
    passkey: async () => {
      d('login-error').textContent = '';
      try {
        const { seed, scheme } = await unlockWithPasskey();
        try {
          const s = await loginWithSeed(seed, scheme);
          finish(doneText(s));
        } finally {
          seed.fill(0);
        }
      } catch (e) {
        d('login-error').textContent = passkeyMessage(e);
      }
    },
    'register-passkey': async () => {
      if (!heldSeed) return;
      d('passkey-error').textContent = '';
      try {
        await registerPasskey(
          heldSeed,
          `FLOP AI Chat ${shortAddress(publicIdentity(heldSeed, heldScheme).address)}`,
          heldScheme,
        );
        finish(S('acct.passkeyDone'));
      } catch (e) {
        d('passkey-error').textContent = passkeyMessage(e);
      }
    },
    'skip-passkey': () => (session ? finish(doneText(session)) : dlg.close()),
  };

  function passkeyMessage(e: unknown): string {
    if (e instanceof PasskeyError) {
      if (e.code === 'prf-unsupported' || e.code === 'unsupported') return S('acct.passkeyUnsupported');
      if (e.code === 'cancelled') return S('acct.passkeyCancelled');
    }
    return S('acct.passkeyFailed');
  }

  dialog.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    const act = btn?.dataset.act;
    // The header's back button is handled by the dialog controller
    if (btn && act && !btn.classList.contains('dlg__back')) void actions[act]?.(btn);
  });

  d<HTMLInputElement>('saved-check').addEventListener('change', (e) => {
    d<HTMLButtonElement>('save-next').disabled = !(e.target as HTMLInputElement).checked;
  });

  listen(must(dialog.querySelector<HTMLFormElement>('[data-step="paste"]'), 'paste form'), 'submit', async (e) => {
    e.preventDefault();
    const input = must(dialog.querySelector<HTMLInputElement>('#login-key'), 'login key input');
    const seed = seedFromHex(input.value);
    input.value = '';
    if (!seed) {
      d('paste-error').textContent = S('id.invalidKey');
      return;
    }
    d('paste-error').textContent = '';
    if (mode === 'passkey-setup') {
      const scheme = session?.scheme ?? 'ed25519';
      if (publicIdentity(seed, scheme).address !== session?.address) {
        seed.fill(0);
        d('paste-error').textContent = S('acct.otherKey');
        return;
      }
      heldSeed = seed;
      heldScheme = scheme;
      d('passkey-memory-note').hidden = scheme !== 'sr25519';
      show('passkey-offer');
      return;
    }
    const submit = d<HTMLButtonElement>('paste-submit');
    submit.disabled = true;
    submit.textContent = S('acct.checkingKey');
    const opened = openCount;
    // Still the same dialog, on this view, logging in (not closed, reopened, gone back or setting up a passkey)
    const current = () => dlg.el.open && opened === openCount && step === 'paste' && mode === 'login';
    let picked: Awaited<ReturnType<typeof pickScheme>> | undefined;
    try {
      picked = await pickScheme(seed);
    } catch {
      picked = undefined;
    }
    if (opened === openCount) {
      submit.disabled = false;
      submit.textContent = S('acct.loginBtn');
    }
    // The seed was not used: wipe it
    if (!picked || !current()) {
      seed.fill(0);
      if (!picked && current()) d('paste-error').textContent = S('acct.loginFailed');
      return;
    }
    if ('scheme' in picked) await loginPasted(seed, picked.scheme);
    else {
      pickSeed = seed;
      showKeyKinds(picked.ask);
    }
  });

  listen(must(dialog.querySelector<HTMLFormElement>('[data-step="confirm"]'), 'confirm form'), 'submit', async (e) => {
    e.preventDefault();
    const input = must(dialog.querySelector<HTMLInputElement>('#confirm-key'), 'confirm key input');
    const typed = seedFromHex(input.value);
    input.value = '';
    if (!newSeed || !typed || !sameBytes(typed, newSeed)) {
      typed?.fill(0);
      d('confirm-error').textContent = S('acct.confirmMismatch');
      return;
    }
    typed.fill(0);
    const seed = newSeed;
    newSeed = undefined;
    d('new-key').textContent = '';
    try {
      await afterLogin(seed, await loginWithSeed(seed));
    } catch {
      seed.fill(0);
      d('login-error').textContent = S('acct.loginFailed');
    }
  });

  // Can be opened from [data-open-login] on any page (including buttons rendered by React)
  document.addEventListener('click', (e) => {
    const opener = (e.target as HTMLElement).closest<HTMLElement>('[data-open-login]');
    if (!opener) return;
    e.preventDefault();
    w<HTMLDetailsElement>('acct-menu').open = false;
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- an empty attribute must fall back to 'choose' too
    open(opener.dataset.openLogin || 'choose');
  });

  // --- Header display ---
  const menu = w<HTMLDetailsElement>('acct-menu');
  document.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target as Node)) menu.open = false;
  });
  const showBalance = (b: bigint) => (w('acct-balance').textContent = `${formatFlop(b)} FLOP`);
  // While the faucet says it is closed (GET /limits), its button cannot be pressed and the menu says why
  let faucetBusy = false;
  async function showFaucetState() {
    const key = faucetClosedKey(await faucetLimits());
    if (faucetBusy) return;
    w<HTMLButtonElement>('acct-faucet').disabled = Boolean(key);
    w('acct-faucet-status').textContent = key ? S(key) : '';
  }
  listen(menu, 'toggle', async () => {
    if (!menu.open || !session) return;
    void showFaucetState();
    w('acct-balance').textContent = '…';
    try {
      showBalance(await chain.freeBalance(session.address));
    } catch {
      w('acct-balance').textContent = S('acct.balanceError');
    }
  });
  // The faucet is always in the menu too (it asks only when pressed)
  listen(w('acct-faucet'), 'click', async () => {
    if (!session) return;
    const button = w<HTMLButtonElement>('acct-faucet');
    const status = w('acct-faucet-status');
    const address = session.address;
    button.disabled = true;
    faucetBusy = true;
    status.dataset.busy = 'true';
    const signer = session.signer;
    const { outcome, refusal } = await fundAndWait(chain, address, {
      onPhase: (p) => (status.textContent = S(p === 'requesting' ? 'faucet.requesting' : 'faucet.waiting')),
      onBalance: showBalance,
      live: () => session?.address === address,
      // Testnet's faucet takes a claim signed by the receiving account (the site key, or the wallet asks)
      sign: (m) => signer.sign(m),
    });
    faucetBusy = false;
    // When refused, add the wait time and the text the faucet wrote (the faucet's text is external data; render with textContent)
    const lang = document.documentElement.lang || 'en';
    delete status.dataset.busy;
    status.textContent =
      outcome === 'cancelled'
        ? ''
        : [S(fundOutcomeKey(outcome)), ...refusalDetails(refusal, lang).map((d) => S(d.key, d.vars))].join(
            lang.startsWith('ja') ? '' : ' ',
          );
    button.disabled = false;
    // The faucet may have closed meanwhile (a daily cap): read /limits again, keeping the result text shown
    if (faucetClosedKey(await faucetLimits())) button.disabled = true;
    window.dispatchEvent(new CustomEvent('flop:balance-changed'));
  });
  listen(w('acct-copy'), 'click', async () => {
    if (!session) return;
    await navigator.clipboard.writeText(session.address);
    w('acct-copy-status').textContent = S('copied');
    setTimeout(() => (w('acct-copy-status').textContent = ''), 2000);
  });
  listen(w('acct-forget-passkey'), 'click', async () => {
    if (!session || !confirm(S('acct.forgetConfirm'))) return;
    for (const r of await storedPasskeys()) if (r.address === session.address) await removePasskey(r.credentialId);
    await render(session);
  });
  listen(w('acct-logout'), 'click', async () => {
    menu.open = false;
    await logout();
  });
  // Like other chat apps: every chat of this account on this browser, after one question
  listen(w('acct-clear-history'), 'click', async () => {
    if (!session || !confirm(S('acct.clearConfirm'))) return;
    const status = w('acct-clear-status');
    try {
      // Stop the open chat first (it aborts and stops saving), then delete; tell it again once the store is empty
      window.dispatchEvent(new CustomEvent(HISTORY_CLEARED_EVENT));
      await idb.deleteByAddress('threads', session.address);
      status.textContent = S('acct.cleared');
      window.dispatchEvent(new CustomEvent(HISTORY_CLEARED_EVENT));
    } catch {
      status.textContent = S('acct.clearFailed');
    }
  });

  const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  async function render(s: Session | null) {
    session = s;
    w('acct-login').hidden = Boolean(s);
    menu.hidden = !s;
    document.documentElement.dataset.session = s ? 'in' : 'out';
    if (!s) {
      // "Log in" when this browser remembers a way back, else "Get started"
      const [records, last] = await Promise.all([storedPasskeys().catch(() => []), lastWallet()]);
      w('acct-login').textContent = S(records.length > 0 || last ? 'acct.loginReturn' : 'acct.start');
      return;
    }
    w('acct-short').textContent = shortAddress(s.address);
    w('acct-address').textContent = s.address;
    w('acct-memory').hidden = s.persistent;
    w('acct-memory').textContent = S(s.scheme === 'sr25519' ? 'acct.memoryOnlyKey' : 'acct.memoryOnly');
    w('acct-clear-status').textContent = '';
    const wallet = s.wallet;
    w('acct-wallet-k').hidden = !wallet;
    w('acct-wallet').hidden = !wallet;
    w('acct-disconnect-note').hidden = !wallet;
    w('acct-logout').textContent = S(wallet ? 'acct.disconnect' : 'acct.logout');
    if (wallet) {
      const name = walletName(wallet.source);
      // The account's name comes from the wallet: external text, rendered as text only
      w('acct-wallet').textContent = wallet.accountName
        ? S('acct.walletWithName', { wallet: name, name: wallet.accountName })
        : name;
      w('acct-disconnect-note').textContent = S('acct.disconnectNote', { wallet: name });
      w('acct-expiry').textContent = '';
      w('acct-passkey').hidden = true;
      w('acct-forget-passkey').hidden = true;
      return;
    }
    w('acct-expiry').textContent = s.persistent ? S('acct.until', { date: dateFmt.format(s.expiresAt) }) : '';
    // An sr25519 login is never stored, so a passkey is its way back (an Ed25519 memory-only login is a browser limit)
    w('acct-passkey').hidden = !(s.persistent || s.scheme === 'sr25519') || !(await canOfferPasskey(s.address));
    w('acct-forget-passkey').hidden = !(await storedPasskeys()).some((r) => r.address === s.address);
  }

  onSessionChange((s) => void render(s));
  void loadSession().then(render);
}
