import { describe, expect, it } from 'vitest';
import { didKey, seedFromHex, seedToHex, ss58Encode } from '../src/lib/flop/identity';
import { identityFromSeed } from './helpers';

const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));

describe('identity', () => {
  it('SS58 matches the known Substrate vector (the public key of Alice, prefix 42)', () => {
    const alice = hex('d43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d');
    expect(ss58Encode(alice)).toBe('5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY');
  });

  it('did:key has the Ed25519 form that starts with z6Mk', () => {
    const id = identityFromSeed(new Uint8Array(32).fill(7));
    expect(id.did).toMatch(/^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]{44}$/);
    expect(didKey(id.publicKey)).toBe(id.did);
  });

  it('seed hex round-trips and invalid input gives null', () => {
    const id = identityFromSeed(new Uint8Array(32).fill(1));
    const h = seedToHex(id.seed);
    expect(h).toHaveLength(64);
    expect(identityFromSeed(seedFromHex(h)!).address).toBe(id.address);
    expect(seedFromHex('0x' + h.toUpperCase())).not.toBeNull();
    expect(seedFromHex('abc')).toBeNull();
    expect(seedFromHex('word '.repeat(12))).toBeNull();
  });
});
