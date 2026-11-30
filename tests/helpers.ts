// Test helpers. An Identity that holds the seed is never used in the app (src/); the app uses non-extractable keys, see src/lib/flop/keys.ts.
import { ed25519 } from '@noble/curves/ed25519.js';
import { didKey, ss58Encode } from '../src/lib/flop/identity';

export interface Identity {
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
  /** SS58 address (prefix 42) */
  readonly address: string;
  /** did:key:z6Mk... */
  readonly did: string;
  sign(message: Uint8Array): Uint8Array;
}

export function identityFromSeed(seed: Uint8Array): Identity {
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const s = seed.slice();
  const publicKey = ed25519.getPublicKey(s);
  return {
    seed: s,
    publicKey,
    address: ss58Encode(publicKey),
    did: didKey(publicKey),
    sign: (message) => ed25519.sign(message, s),
  };
}

/** A Response that returns JSON (for fetch mocks). */
export const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
