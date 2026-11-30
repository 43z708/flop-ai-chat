// FLOP test identity (Ed25519 keys made on this site; wallet accounts are in extension/).
// From one 32-byte seed, derives the FLOP SS58 address and the did:key.
// The seed lives only in memory; it is never sent or stored.
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { base58, base64urlnopad } from '@scure/base';

/** SS58 prefix of FLOP devnet (ss58Format of the faucet /chain) */
export const SS58_PREFIX = 42;

const ED25519_MULTICODEC = Uint8Array.of(0xed, 0x01);
const SS58PRE = new TextEncoder().encode('SS58PRE');
const SEED_HEX_RE = /^[0-9a-f]{64}$/;

/** An entity that can sign. Some implementations hold no seed (WebCrypto non-extractable keys) */
export interface Signer {
  readonly publicKey: Uint8Array;
  readonly address: string;
  /** did:key (Ed25519 keys made on this site only) */
  readonly did?: string;
  /** Returns the 64-byte signature (Ed25519 here; sr25519 or Ed25519 from a wallet) */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** Derive public information only from the seed (the seed is not retained) */
export function publicIdentity(seed: Uint8Array): { publicKey: Uint8Array; address: string; did: string } {
  const publicKey = ed25519.getPublicKey(seed);
  return { publicKey, address: ss58Encode(publicKey), did: didKey(publicKey) };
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

export function verify(sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  return ed25519.verify(sig, message, publicKey);
}

export const b64url = base64urlnopad;
