// Which sessions keep a copy of the seed in memory. The screen's wording depends on it: "can't be exported" is true only
// when the signing key is a non-extractable WebCrypto key (seedInMemory false).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Keys from '../src/lib/flop/keys';
import { loginWithSeed, logout } from '../src/lib/flop/session';
import { welcomeKeyTextKey } from '../src/chat/allowance';

const state = { noEd25519: false, storeFails: false };

vi.mock('../src/lib/flop/db', () => ({
  idb: {
    put: () => (state.storeFails ? Promise.reject(new Error('no storage')) : Promise.resolve()),
    delete: () => Promise.resolve(),
    get: () => Promise.resolve(undefined),
  },
}));
vi.mock('../src/lib/flop/keys', async (orig) => {
  const real = (await orig()) as typeof Keys;
  return {
    ...real,
    sessionKeysFromSeed: async (seed: Uint8Array) => {
      const keys = await real.sessionKeysFromSeed(seed);
      return state.noEd25519 ? { ...keys, signKey: null } : keys;
    },
  };
});

afterEach(async () => {
  await logout();
  state.noEd25519 = false;
  state.storeFails = false;
});

const seed = () => new Uint8Array(32).fill(7);

describe('session.seedInMemory', () => {
  it('is false when the signing key is a non-extractable WebCrypto key', async () => {
    const s = await loginWithSeed(seed());
    expect(s.persistent).toBe(true);
    expect(s.seedInMemory).toBe(false);
    expect(welcomeKeyTextKey(s)).toBe('chat.keyStep.done');
  });

  it('is false when only the storage failed: the key is still non-extractable, so "can’t be exported" stays true', async () => {
    state.storeFails = true;
    const s = await loginWithSeed(seed());
    expect(s.persistent).toBe(false);
    expect(s.seedInMemory).toBe(false);
    expect(welcomeKeyTextKey(s)).toBe('chat.keyStep.done');
  });

  it('is true when the browser has no Ed25519 in WebCrypto (a seed copy lives in this tab), and it says so', async () => {
    state.noEd25519 = true;
    const s = await loginWithSeed(seed());
    expect(s.persistent).toBe(false);
    expect(s.seedInMemory).toBe(true);
    expect(welcomeKeyTextKey(s)).toBe('chat.keyStep.doneMemory');
  });
});
