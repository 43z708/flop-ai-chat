// Wallet accounts (browser extensions): which accounts the site can use, asking one wallet only, message signatures,
// and the wallet login (no secret stored; the history key made once per account; a site-key account is not taken over).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sr25519 from '@scure/sr25519';
import { ss58Encode } from '../src/lib/flop/identity';
import { GENESIS } from '../src/lib/flop/chain';
import {
  enableWallet,
  ExtensionError,
  foundWallets,
  signMessage,
  sortAccounts,
  type InjectedExtension,
} from '../src/lib/flop/extension/inject';

const store = new Map<string, Map<string, unknown>>();
const table = (n: string) => {
  let t = store.get(n);
  if (!t) store.set(n, (t = new Map()));
  return t;
};
vi.mock('../src/lib/flop/db', () => ({
  HISTORY_CLEARED_EVENT: 'flop:history-cleared',
  idb: {
    put: (n: string, v: { address?: string }, k?: string) => {
      table(n).set(k ?? v.address ?? '', v);
      return Promise.resolve();
    },
    get: (n: string, k: string) => Promise.resolve(table(n).get(k)),
    delete: (n: string, k: string) => {
      table(n).delete(k);
      return Promise.resolve();
    },
    all: (n: string) => Promise.resolve([...table(n).values()]),
    byAddress: (n: string, a: string) =>
      Promise.resolve([...table(n).values()].filter((v) => (v as { address?: string }).address === a)),
  },
}));

const { loginWithWallet, lastWallet, logout, WalletAccountTakenError } = await import('../src/lib/flop/session');

const secret = sr25519.secretFromSeed(new Uint8Array(32).fill(7));
const pub = sr25519.getPublicKey(secret);
const ADDRESS = ss58Encode(pub);
/** The same key in Polkadot's own format (prefix 0), as a wallet may show it */
const POLKADOT_FORMAT = ss58Encode(pub, 0);

function fakeWallet(o: { accounts?: unknown[]; sign?: (data: string) => string } = {}): InjectedExtension {
  return {
    accounts: {
      get: () =>
        Promise.resolve((o.accounts ?? [{ address: POLKADOT_FORMAT, name: 'Test', type: 'sr25519' }]) as never),
      subscribe: () => () => undefined,
    },
    signer: {
      signRaw: (raw) =>
        Promise.resolve({ id: 1, signature: (o.sign?.(raw.data) ?? '0x' + '11'.repeat(64)) as `0x${string}` }),
      signPayload: () => Promise.resolve({ id: 1, signature: `0x01${'22'.repeat(64)}` }),
    },
  };
}

beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', { injectedWeb3: {} });
});
afterEach(async () => {
  await logout();
  vi.unstubAllGlobals();
});

describe('wallet accounts', () => {
  it('keeps sr25519 and Ed25519 accounts in this network’s address format, and leaves out Ethereum, ECDSA and other chains', () => {
    const other = '0x' + '00'.repeat(32);
    const sorted = sortAccounts([
      { address: POLKADOT_FORMAT, name: 'Main', type: 'sr25519' },
      { address: POLKADOT_FORMAT, name: 'Same key again' },
      { address: '0x1234567890123456789012345678901234567890', name: 'Eth', type: 'ethereum' },
      { address: POLKADOT_FORMAT, name: 'Pinned elsewhere', genesisHash: other },
      { address: ADDRESS, name: 'Pinned here', genesisHash: GENESIS, type: 'ed25519' },
      { address: 'not an address', name: 'Broken' },
    ]);
    expect(sorted.usable).toHaveLength(1);
    expect(sorted.usable[0]?.address).toBe(ADDRESS);
    expect(sorted.usable[0]?.name).toBe('Main');
    expect(sorted.unusable.map((a) => a.name)).toEqual(['Eth', 'Broken']);
  });

  it('lists only injected wallets that can be enabled, known ones first, and Nova by its own name', () => {
    vi.stubGlobal('window', {
      injectedWeb3: { 'polkadot-js': { enable: () => undefined }, other: { enable: () => undefined }, talisman: {} },
      walletExtension: { isNovaWallet: true },
    });
    expect(foundWallets()).toEqual([
      { id: 'polkadot-js', name: 'Nova Wallet' },
      { id: 'other', name: 'other' },
    ]);
  });

  it('asks only the wallet picked, and stops waiting when told to (the wallet may still answer later)', async () => {
    const asked: string[] = [];
    vi.stubGlobal('window', {
      injectedWeb3: {
        talisman: { enable: (app: string) => (asked.push(`talisman:${app}`), Promise.resolve(fakeWallet())) },
        'subwallet-js': { enable: () => (asked.push('subwallet'), new Promise(() => undefined)) },
      },
    });
    await enableWallet('talisman');
    expect(asked).toEqual(['talisman:FLOP AI Chat (unofficial)']);
    const stop = new AbortController();
    const waiting = enableWallet('subwallet-js', stop.signal);
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'cancelled' });
    await expect(enableWallet('nope')).rejects.toBeInstanceOf(ExtensionError);
  });

  it('a wallet’s refusal is reported as refused', async () => {
    vi.stubGlobal('window', {
      injectedWeb3: {
        talisman: { enable: () => Promise.reject(new Error('No Talisman wallet accounts are authorised')) },
      },
    });
    await expect(enableWallet('talisman')).rejects.toMatchObject({ code: 'refused' });
  });

  it('a message signature from the wallet verifies over the <Bytes>-wrapped message; a type byte in front is removed', async () => {
    const message = new TextEncoder().encode('api.flop.network wants you to enroll a FLOP devnet gateway key');
    const wrapped = (data: string) => {
      const raw = Uint8Array.from(data.slice(2).match(/../g) ?? [], (h) => parseInt(h, 16));
      return new Uint8Array([...new TextEncoder().encode('<Bytes>'), ...raw, ...new TextEncoder().encode('</Bytes>')]);
    };
    const hex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    const wallet = fakeWallet({ sign: (data) => hex(sr25519.sign(secret, wrapped(data))) });
    const sig = await signMessage(wallet, ADDRESS, message);
    expect(sig).toHaveLength(64);
    const bytes = new Uint8Array([
      ...new TextEncoder().encode('<Bytes>'),
      ...message,
      ...new TextEncoder().encode('</Bytes>'),
    ]);
    expect(sr25519.verify(bytes, sig, pub)).toBe(true);
    const typed = fakeWallet({ sign: () => '0x01' + '33'.repeat(64) });
    expect(await signMessage(typed, ADDRESS, message)).toEqual(new Uint8Array(64).fill(0x33));
    await expect(signMessage(fakeWallet({ sign: () => '0x1234' }), ADDRESS, message)).rejects.toThrow(/length/);
  });
});

describe('wallet login', () => {
  const account = { address: ADDRESS, publicKey: pub, name: 'Test' };

  it('stores only public facts and a non-extractable history key, kept for the account after disconnecting', async () => {
    const s = await loginWithWallet('talisman', account);
    expect(s.kind).toBe('extension');
    expect(s.tx.mode).toBe('wallet');
    expect(s.wallet).toEqual({ source: 'talisman', accountName: 'Test' });
    expect(s.expiresAt).toBe(Number.POSITIVE_INFINITY);
    expect(s.historyKey.extractable).toBe(false);
    const saved = table('session').get('current') as Record<string, unknown>;
    expect(Object.keys(saved).sort()).toEqual(
      ['address', 'createdAt', 'historyKey', 'kind', 'name', 'publicKey', 'source'].sort(),
    );
    await logout();
    expect(table('session').size).toBe(0);
    // Connecting again opens the same history
    const again = await loginWithWallet('talisman', account);
    expect(again.historyKey).toBe(s.historyKey);
    expect(await lastWallet()).toEqual({ source: 'talisman', address: ADDRESS });
  });

  it('refuses an account whose history was sealed with a key made on this site', async () => {
    table('threads').set('t1', { id: 't1', address: ADDRESS });
    await expect(loginWithWallet('talisman', account)).rejects.toBeInstanceOf(WalletAccountTakenError);
    expect(table('keys').size).toBe(0);
  });
});

describe('the enrollment message in a wallet', () => {
  it('is not a sign-in message, so Talisman does not refuse it as one for another domain', async () => {
    // Talisman refuses signRaw of a "<domain> wants you to sign in with your …" text whose domain is not the site
    // (TalismanSociety/talisman apps/extension/src/core/domains/signing/helpers.ts, 2026-10-27; docs/flop/wallets.md)
    const { readFileSync } = await import('node:fs');
    const sample = readFileSync('docs/flop/endpoints.md', 'utf8')
      .split('\n')
      .find((l) => l.includes(' wants you to '));
    expect(sample).toMatch(/^api\.flop\.network wants you to enroll /);
    expect(sample).not.toMatch(/ wants you to sign in with your /);
  });
});
