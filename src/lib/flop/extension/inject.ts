// Browser-extension wallets (Talisman, SubWallet, polkadot{.js}; Nova's in-app browser) as the account
// (docs/architecture.md, "Login and keys"). The site never sees the wallet's secret: it asks the wallet to sign.
//
// The injection interface is the one polkadot-js/extension defines (`window.injectedWeb3[id].enable(appName)`,
// packages/extension-inject/src/types.ts, Apache-2.0); the few types used are written out here instead of adding a
// dependency. One wallet is enabled at a time, the one the user picked: `web3Enable` from @polkadot/extension-dapp would
// enable every installed wallet and open all their popups at once (as the Polkadot staking dashboard also avoids).
import { GENESIS } from '../chain';
import { ss58Decode, ss58Encode } from '../identity';

export interface InjectedAccount {
  address: string;
  genesisHash?: string | null;
  name?: string;
  /** 'sr25519' | 'ed25519' | 'ecdsa' | 'ethereum' (absent in older wallets: treated as a Substrate key) */
  type?: string;
}

export interface SignerPayloadRaw {
  address: string;
  data: `0x${string}`;
  type: 'bytes';
}

export interface SignerResult {
  id: number;
  signature: `0x${string}`;
  /** Set when the wallet changed the transaction it signed (the site refuses it: direct/signer.ts) */
  signedTransaction?: string;
}

export interface MetadataDef {
  chain: string;
  genesisHash: string;
  icon: string;
  ss58Format: number;
  chainType?: 'substrate' | 'ethereum';
  specVersion: number;
  tokenDecimals: number;
  tokenSymbol: string;
  types: Record<string, unknown>;
  metaCalls?: string;
}

export interface InjectedExtension {
  accounts: {
    get(anyType?: boolean): Promise<InjectedAccount[]>;
    subscribe(cb: (accounts: InjectedAccount[]) => unknown): () => void;
  };
  signer: {
    signRaw?(raw: SignerPayloadRaw): Promise<SignerResult>;
    signPayload?(payload: unknown): Promise<SignerResult>;
  };
  metadata?: {
    get(): Promise<Array<{ genesisHash: string; specVersion: number }>>;
    provide(def: MetadataDef): Promise<boolean>;
  };
}

interface InjectedProvider {
  enable?(origin: string): Promise<InjectedExtension>;
  version?: string;
}

declare global {
  interface Window {
    injectedWeb3?: Record<string, InjectedProvider | undefined>;
    walletExtension?: { isNovaWallet?: boolean };
  }
}

/** The name the site gives itself when asking a wallet for access (shown in the wallet's popup). */
export const APP_NAME = 'FLOP AI Chat (unofficial)';

export interface KnownWallet {
  id: string;
  name: string;
  /** The wallet's own download page (opened in a new tab; not a connect-src destination). */
  install: string;
}

/** Listed for install when not found. Sources and dates: docs/flop/wallets.md. */
export const KNOWN_WALLETS: readonly KnownWallet[] = [
  { id: 'talisman', name: 'Talisman', install: 'https://talisman.xyz/download' },
  { id: 'subwallet-js', name: 'SubWallet', install: 'https://www.subwallet.app/download.html' },
  { id: 'polkadot-js', name: 'polkadot{.js}', install: 'https://polkadot.js.org/extension/' },
];

export interface FoundWallet {
  id: string;
  name: string;
}

function walletName(id: string): string {
  if (id === 'polkadot-js' && window.walletExtension?.isNovaWallet) return 'Nova Wallet';
  return KNOWN_WALLETS.find((w) => w.id === id)?.name ?? id;
}

/** The wallets injected in this page now. Never opens a popup. */
export function foundWallets(): FoundWallet[] {
  const injected = typeof window === 'undefined' ? undefined : window.injectedWeb3;
  if (!injected) return [];
  const ids = Object.keys(injected).filter((id) => typeof injected[id]?.enable === 'function');
  const order = (id: string) => {
    const i = KNOWN_WALLETS.findIndex((w) => w.id === id);
    return i < 0 ? KNOWN_WALLETS.length : i;
  };
  return ids.sort((a, b) => order(a) - order(b)).map((id) => ({ id, name: walletName(id) }));
}

/**
 * Wallets inject a little after the page loads. Re-reads `injectedWeb3` every 200 ms for up to `waitMs`, and resolves
 * as soon as the list is the same twice in a row with at least one wallet (or when the time is up).
 */
export async function detectWallets(waitMs = 2_000, signal?: AbortSignal): Promise<FoundWallet[]> {
  let last = '';
  const until = Date.now() + waitMs;
  for (;;) {
    const now = foundWallets();
    const key = now.map((w) => w.id).join(',');
    if ((key && key === last) || Date.now() >= until || signal?.aborted) return now;
    last = key;
    await new Promise((r) => setTimeout(r, 200));
  }
}

export class ExtensionError extends Error {
  constructor(
    readonly code: 'not-found' | 'refused' | 'no-accounts' | 'cancelled' | 'unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'ExtensionError';
  }
}

/**
 * Ask one wallet for access. A known site is answered at once; otherwise the wallet opens its own popup. Never times
 * out on its own (the user may be unlocking the wallet): the caller passes a signal to stop waiting.
 */
export async function enableWallet(id: string, signal?: AbortSignal): Promise<InjectedExtension> {
  const provider = window.injectedWeb3?.[id];
  if (!provider?.enable) throw new ExtensionError('not-found', `${id} is not installed`);
  const pending = provider.enable(APP_NAME);
  const ext = await new Promise<InjectedExtension>((resolve, reject) => {
    const stop = () => reject(new ExtensionError('cancelled', 'stopped waiting for the wallet'));
    if (signal?.aborted) {
      stop();
      return;
    }
    signal?.addEventListener('abort', stop, { once: true });
    pending.then(resolve, (e: unknown) =>
      reject(new ExtensionError('refused', e instanceof Error ? e.message : String(e))),
    );
  });
  if (typeof ext.signer.signRaw !== 'function' || typeof ext.signer.signPayload !== 'function')
    throw new ExtensionError('unsupported', `${id} cannot sign`);
  return ext;
}

export interface WalletAccount {
  /** SS58 with this network's prefix (42), whatever format the wallet used */
  address: string;
  /** The 32-byte account id */
  publicKey: Uint8Array;
  /** The name the user gave the account in the wallet (external text: render with textContent) */
  name?: string;
}

export interface SortedAccounts {
  usable: WalletAccount[];
  /** Ethereum-style (and ECDSA) accounts: their address is not the key the site can use */
  unusable: Array<{ name?: string; address: string }>;
}

/**
 * Keep the accounts this network can use: sr25519 / ed25519 (or no type), not pinned to another chain's genesis, with a
 * valid SS58 address. ECDSA accounts are left out because their account id is a hash of the key, not the key.
 */
export function sortAccounts(accounts: readonly InjectedAccount[]): SortedAccounts {
  const out: SortedAccounts = { usable: [], unusable: [] };
  const seen = new Set<string>();
  for (const a of accounts) {
    if (a.genesisHash && a.genesisHash.toLowerCase() !== GENESIS) continue;
    if (a.type === 'ethereum' || a.type === 'ecdsa') {
      out.unusable.push({ name: a.name, address: a.address });
      continue;
    }
    let publicKey: Uint8Array;
    try {
      publicKey = ss58Decode(a.address);
    } catch {
      out.unusable.push({ name: a.name, address: a.address });
      continue;
    }
    const address = ss58Encode(publicKey);
    if (seen.has(address)) continue;
    seen.add(address);
    out.usable.push({ address, publicKey, name: a.name });
  }
  return out;
}

const hex = (b: Uint8Array) => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}` as const;

function fromHex(h: string): Uint8Array {
  const s = h.replace(/^0x/, '');
  if (!/^(?:[0-9a-f]{2})*$/i.test(s)) throw new Error('not hex');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}

/**
 * Sign a message with the wallet (`signRaw`, which wraps it in `<Bytes>…</Bytes>`; the gateway accepts that form).
 * Returns the 64-byte signature: a type byte some wallets put in front (MultiSignature) is removed.
 */
export async function signMessage(ext: InjectedExtension, address: string, message: Uint8Array): Promise<Uint8Array> {
  if (!ext.signer.signRaw) throw new ExtensionError('unsupported', 'the wallet cannot sign messages');
  const { signature } = await ext.signer.signRaw({ address, data: hex(message), type: 'bytes' });
  const sig = fromHex(signature);
  if (sig.length === 64) return sig;
  if (sig.length === 65 && (sig[0] === 0 || sig[0] === 1)) return sig.slice(1);
  throw new Error(`unexpected signature length ${sig.length}`);
}
