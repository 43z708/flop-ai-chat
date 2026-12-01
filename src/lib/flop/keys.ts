// Keys held while logged in (WebCrypto). Policy: docs/architecture.md, "Login and keys".
// - The signing key and the history key are created with extractable: false. Scripts cannot read their contents.
// - The caller wipes the seed (secret key) with fill(0) once done with it. This module does not retain the seed.
import { ed25519 } from '@noble/curves/ed25519.js';
import { didKey, publicIdentity, sr25519Sign, type KeyScheme, type Signer } from './identity';

const enc = new TextEncoder();
// Ed25519 PrivateKeyInfo (pkcs8) per RFC 8410. The 32-byte seed follows at the end
const PKCS8_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
const HKDF_SALT = enc.encode('flop-ai-chat');
export const HISTORY_INFO = 'flop-ai-chat/history/v1';
export const PASSKEY_INFO = 'flop-ai-chat/passkey-seed/v1';

/** The BufferSource type in TS 6 requires an ArrayBuffer backing, so pass a copy */
function buf(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

/** Create a non-extractable Ed25519 signing key from the seed. Returns null if WebCrypto does not support Ed25519 */
export async function importSigningKey(seed: Uint8Array): Promise<CryptoKey | null> {
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
  pkcs8.set(PKCS8_ED25519_PREFIX);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  try {
    return await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
  } catch {
    // Browsers without Ed25519 support get null (the caller switches to a memory-only login)
    return null;
  } finally {
    pkcs8.fill(0);
  }
}

/** Derive a non-extractable AES-GCM key from key material with HKDF */
export async function deriveAesKey(material: Uint8Array, info: string): Promise<CryptoKey> {
  const copy = buf(material);
  let base: CryptoKey;
  try {
    base = await crypto.subtle.importKey('raw', copy, 'HKDF', false, ['deriveKey']);
  } finally {
    copy.fill(0);
  }
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: enc.encode(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface Sealed {
  iv: Uint8Array;
  data: Uint8Array;
}

export async function seal(key: CryptoKey, plain: Uint8Array, aad: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const copy = buf(plain);
  try {
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, copy);
    return { iv, data: new Uint8Array(data) };
  } finally {
    copy.fill(0);
  }
}

export async function open(key: CryptoKey, sealed: Sealed, aad: string): Promise<Uint8Array> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: buf(sealed.iv), additionalData: enc.encode(aad) },
    key,
    buf(sealed.data),
  );
  return new Uint8Array(plain);
}

export async function sealJSON(key: CryptoKey, value: unknown, aad: string): Promise<Sealed> {
  return seal(key, enc.encode(JSON.stringify(value)), aad);
}

export async function openJSON<T>(key: CryptoKey, sealed: Sealed, aad: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await open(key, sealed, aad))) as T;
}

/** The set of keys held while logged in. Can be stored in IndexedDB as is (CryptoKey is structured-cloneable) */
export interface SessionKeys {
  publicKey: Uint8Array;
  address: string;
  did: string;
  /** When null, WebCrypto does not support Ed25519. Sign with memorySeed instead (never stored) */
  signKey: CryptoKey | null;
  historyKey: CryptoKey;
}

export async function sessionKeysFromSeed(seed: Uint8Array): Promise<SessionKeys> {
  const { publicKey, address } = publicIdentity(seed);
  const pub = { publicKey, address, did: didKey(publicKey) };
  const [signKey, historyKey] = await Promise.all([importSigningKey(seed), deriveAesKey(seed, HISTORY_INFO)]);
  return { ...pub, signKey, historyKey };
}

/** A Signer that signs with a WebCrypto key */
export function webCryptoSigner(keys: SessionKeys & { signKey: CryptoKey }): Signer {
  return {
    publicKey: keys.publicKey,
    address: keys.address,
    did: keys.did,
    sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, keys.signKey, buf(message))),
  };
}

/**
 * For sr25519 keys (WebCrypto has no sr25519) and browsers without Ed25519 support. The seed copy stays only in this
 * closure (tab memory) and is wiped by dispose() (called by session.ts on logout).
 */
export function memorySigner(seed: Uint8Array, scheme: KeyScheme = 'ed25519'): Signer & { dispose: () => void } {
  const s = seed.slice();
  const pub = publicIdentity(s, scheme);
  let disposed = false;
  return {
    ...pub,
    // eslint-disable-next-line @typescript-eslint/require-await -- Signer.sign is Promise-returning by contract; the in-memory signer is synchronous
    sign: async (message) => {
      if (disposed) throw new Error('signer disposed');
      return scheme === 'sr25519' ? sr25519Sign(s, message) : ed25519.sign(message, s);
    },
    dispose: () => {
      disposed = true;
      s.fill(0);
    },
  };
}
