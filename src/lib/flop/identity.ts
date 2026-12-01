// FLOP test identity (keys made on this site are Ed25519; a pasted key may be sr25519; wallet accounts are in extension/).
// From one 32-byte seed, derives the FLOP SS58 address (and the did:key for Ed25519).
// The same seed gives two different accounts: Ed25519 (keys made here) and sr25519 (the seed as a Polkadot "mini secret",
// as `Keyring({ type: 'sr25519' }).addFromSeed` and the FLOP SDK read it).
// The seed lives only in memory; it is never sent or stored.
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { base58, base64urlnopad } from '@scure/base';
import * as sr25519 from '@scure/sr25519';

/** SS58 prefix of FLOP devnet (ss58Format of the faucet /chain) */
export const SS58_PREFIX = 42;

const ED25519_MULTICODEC = Uint8Array.of(0xed, 0x01);
const SS58PRE = new TextEncoder().encode('SS58PRE');
const SEED_HEX_RE = /^[0-9a-f]{64}$/;

/** How a 32-byte seed becomes a key pair. 'ed25519': keys made on this site. 'sr25519': a Polkadot-style key */
export type KeyScheme = 'ed25519' | 'sr25519';
export const KEY_SCHEMES: readonly KeyScheme[] = ['ed25519', 'sr25519'];

/** An entity that can sign. Some implementations hold no seed (WebCrypto non-extractable keys) */
export interface Signer {
  readonly publicKey: Uint8Array;
  readonly address: string;
  /** did:key (Ed25519 keys made on this site only) */
  readonly did?: string;
  /** Returns the 64-byte signature (Ed25519 here; sr25519 or Ed25519 from a wallet) */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** Derive public information only from the seed (the seed is not retained). did:key only for Ed25519 */
export function publicIdentity(
  seed: Uint8Array,
  scheme: KeyScheme = 'ed25519',
): { publicKey: Uint8Array; address: string; did?: string } {
  if (scheme === 'sr25519') {
    const secret = sr25519.secretFromSeed(seed);
    try {
      const publicKey = sr25519.getPublicKey(secret);
      return { publicKey, address: ss58Encode(publicKey) };
    } finally {
      secret.fill(0);
    }
  }
  const publicKey = ed25519.getPublicKey(seed);
  return { publicKey, address: ss58Encode(publicKey), did: didKey(publicKey) };
}

/** Sign with an sr25519 key from the seed (the expanded secret is wiped before returning) */
export function sr25519Sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  const secret = sr25519.secretFromSeed(seed);
  try {
    return sr25519.sign(secret, message);
  } finally {
    secret.fill(0);
  }
}

/** Extract the 32-byte public key from an SS58 address (verifies the checksum) */
export function ss58Decode(address: string): Uint8Array {
  const raw = base58.decode(address);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- raw.length is 35 on this line, so index 0 exists
  if (raw.length !== 35 || raw[0]! > 63) throw new Error('unsupported SS58 address');
  const body = raw.subarray(0, 33);
  const checksum = blake2b(concat(SS58PRE, body), { dkLen: 64 }).subarray(0, 2);
  if (checksum[0] !== raw[33] || checksum[1] !== raw[34]) throw new Error('bad SS58 checksum');
  return raw.slice(1, 33);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function ss58Encode(publicKey: Uint8Array, prefix = SS58_PREFIX): string {
  if (prefix < 0 || prefix > 63) throw new Error('only simple SS58 prefixes (0-63)');
  const body = concat(Uint8Array.of(prefix), publicKey);
  const checksum = blake2b(concat(SS58PRE, body), { dkLen: 64 }).subarray(0, 2);
  return base58.encode(concat(body, checksum));
}

export function didKey(publicKey: Uint8Array): string {
  return 'did:key:z' + base58.encode(concat(ED25519_MULTICODEC, publicKey));
}

export function seedToHex(seed: Uint8Array): string {
  return Array.from(seed, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Turn the 64-digit hex pasted by the user back into a seed. Returns null if the format is wrong */
export function seedFromHex(input: string): Uint8Array | null {
  const hex = input.trim().toLowerCase().replace(/^0x/, '');
  if (!SEED_HEX_RE.test(hex)) return null;
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- SEED_HEX_RE passed above, so the match is non-null (seed parsing: not rewritten in the refactor)
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
}

export function verify(
  sig: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  scheme: KeyScheme = 'ed25519',
): boolean {
  return scheme === 'sr25519' ? sr25519.verify(message, sig, publicKey) : ed25519.verify(sig, message, publicKey);
}

export const b64url = base64urlnopad;
