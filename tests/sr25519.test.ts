// sr25519 keys pasted at login (src/lib/flop/identity.ts, keys.ts, session.ts, direct/signer.ts).
// Known vector: Polkadot's development account Alice. Its 32-byte mini secret (the seed of `//Alice`) gives the public key
// d43593c7…a27d and the generic-prefix (42) address 5GrwvaEF…utQY, as polkadot.js `Keyring({ type: 'sr25519' })
// .addFromSeed` and subkey give. The FLOP SDK reads a 32-byte seed the same way.
import * as sr from '@scure/sr25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GENESIS } from '../src/lib/flop/chain';
import { channelSigner, type SignerPayload } from '../src/lib/flop/direct/signer';
import { publicIdentity, seedFromHex, verify } from '../src/lib/flop/identity';
import { memorySigner } from '../src/lib/flop/keys';
import { loginWithSeed, logout, SeedAccountTakenError } from '../src/lib/flop/session';
import { welcomeKeyTextKey } from '../src/chat/allowance';

const deleted: unknown[] = [];
/** What the mocked IndexedDB holds, by "store/key" */
const stored = new Map<string, unknown>();
vi.mock('../src/lib/flop/db', () => ({
  idb: {
    put: () => Promise.resolve(),
    delete: (store: string, key: string) => {
      deleted.push([store, key]);
      stored.delete(`${store}/${key}`);
      return Promise.resolve();
    },
    get: (store: string, key: string) => Promise.resolve(stored.get(`${store}/${key}`)),
  },
}));

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const hex = (s: string) => Uint8Array.from(s.replace(/^0x/, '').match(/../g) ?? [], (h) => parseInt(h, 16));

const ALICE_SEED = '0xe5be9a5092b81bca64be81d212e7f2f9eba183bb7a90954f7b76361f6edb5c0a';
const ALICE_PUBLIC = 'd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d';
const ALICE_ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';

const aliceSeed = () => {
  const s = seedFromHex(ALICE_SEED);
  if (!s) throw new Error('bad test seed');
  return s;
};

afterEach(async () => {
  await logout();
  deleted.length = 0;
  stored.clear();
});

describe('sr25519 identity', () => {
  it('derives the known public key and address from the seed, with no did:key', () => {
    const id = publicIdentity(aliceSeed(), 'sr25519');
    expect(toHex(id.publicKey)).toBe(ALICE_PUBLIC);
    expect(id.address).toBe(ALICE_ADDRESS);
    expect(id.did).toBeUndefined();
  });

  it('gives a different account than Ed25519 from the same seed (the reason a pasted key can show another address)', () => {
    const ed = publicIdentity(aliceSeed());
    expect(ed.address).not.toBe(ALICE_ADDRESS);
    expect(ed.did).toMatch(/^did:key:z/);
  });

  it('signs in memory, the signature verifies, and nothing signs after dispose', async () => {
    const signer = memorySigner(aliceSeed(), 'sr25519');
    expect(signer.address).toBe(ALICE_ADDRESS);
    const message = new TextEncoder().encode('flop-faucet-agent/v1|test');
    const sig = await signer.sign(message);
    expect(sig).toHaveLength(64);
    expect(verify(sig, message, hex(ALICE_PUBLIC), 'sr25519')).toBe(true);
    expect(sr.verify(message, sig, hex(ALICE_PUBLIC))).toBe(true);
    // An Ed25519 check of an sr25519 signature fails
    expect(verify(sig, message, hex(ALICE_PUBLIC))).toBe(false);
    signer.dispose();
    await expect(signer.sign(message)).rejects.toThrow(/disposed/);
  });
});

describe('sr25519 login', () => {
  it('is refused for an address this browser uses through a wallet (its history is sealed with the wallet key)', async () => {
    stored.set(`keys/${ALICE_ADDRESS}`, { address: ALICE_ADDRESS, source: 'talisman' });
    await expect(loginWithSeed(aliceSeed(), 'sr25519')).rejects.toThrow(SeedAccountTakenError);
  });

  it('deletes nothing when no login is stored', async () => {
    await loginWithSeed(aliceSeed(), 'sr25519');
    expect(deleted).toEqual([]);
  });

  it('is held only in this tab, replaces any stored login, and says so on the chat screen', async () => {
    stored.set('session/current', { address: 'an earlier login' });
    const s = await loginWithSeed(aliceSeed(), 'sr25519');
    expect(s.address).toBe(ALICE_ADDRESS);
    expect(s.scheme).toBe('sr25519');
    expect(s.persistent).toBe(false);
    // The login is not stored, but its chats and credit key are (encrypted with the seed's history key)
    expect(s.savesData).toBe(true);
    expect(s.seedInMemory).toBe(true);
    expect(deleted).toEqual([['session', 'current']]);
    expect(welcomeKeyTextKey(s)).toBe('chat.keyStep.doneKeyMemory');
    const message = new Uint8Array([1, 2, 3]);
    expect(verify(await s.signer.sign(message), message, s.publicKey, 'sr25519')).toBe(true);
  });

  it('opens the same history as an Ed25519 login with the same seed', async () => {
    const sr25519 = await loginWithSeed(aliceSeed(), 'sr25519');
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: new Uint8Array(12) },
      sr25519.historyKey,
      new Uint8Array([9]),
    );
    const ed = await loginWithSeed(aliceSeed());
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, ed.historyKey, sealed);
    expect(new Uint8Array(plain)).toEqual(new Uint8Array([9]));
  });

  it('signs channel transactions as MultiSignature::Sr25519 (0x01)', async () => {
    const s = await loginWithSeed(aliceSeed(), 'sr25519');
    const bytes = new Uint8Array([1, 2, 3]);
    const payload: SignerPayload = { address: s.address, genesisHash: GENESIS, method: '0x01', version: 4 };
    const { account } = channelSigner({
      address: s.address,
      accountId: '0x' + ALICE_PUBLIC,
      tx: s.tx,
      live: () => true,
      codec: {
        decodeCall: () => ({
          section: 'computeChannel',
          method: 'forceOpen',
          miner: '0x' + 'ab'.repeat(32),
          channel: '0x' + 'c1'.repeat(32),
          escrow: 1n,
        }),
        signingBytes: () => bytes,
      },
      limits: { miner: '0x' + 'ab'.repeat(32), maxChannel: 1000n, budget: 1500n },
    });
    const { signature } = await account.signer.signPayload(payload);
    expect(signature.slice(0, 4)).toBe('0x01');
    expect(sr.verify(bytes, hex(signature.slice(4)), hex(ALICE_PUBLIC))).toBe(true);
  });
});
