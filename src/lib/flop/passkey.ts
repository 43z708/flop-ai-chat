// Passkey login (WebAuthn PRF extension). No server is used.
// An AES-GCM key is derived with HKDF from the PRF output (32 bytes the authenticator returns only after biometrics or similar),
// and the seed is encrypted with it and placed in the IndexedDB vault. The PRF output and the seed are never stored.
import { sha256 } from '@noble/hashes/sha2.js';
import { b64url, publicIdentity, type KeyScheme } from './identity';
import { idb, type VaultRecord } from './db';
import { deriveAesKey, open, PASSKEY_INFO, seal } from './keys';

const PRF_SALT = sha256(new TextEncoder().encode('flop-ai-chat/passkey-prf/v1'));

export class PasskeyError extends Error {
  constructor(readonly code: 'unsupported' | 'prf-unsupported' | 'cancelled' | 'unknown-credential' | 'corrupt') {
    super(`passkey: ${code}`);
    this.name = 'PasskeyError';
  }
}

const aadFor = (credentialId: string, address: string) => `vault|${credentialId}|${address}`;

function ab(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

type PrfResults = { enabled?: boolean; results?: { first?: BufferSource } };
const prfOf = (cred: PublicKeyCredential) => (cred.getClientExtensionResults() as { prf?: PrfResults }).prf;
const prfInput: AuthenticationExtensionsClientInputs = { prf: { eval: { first: ab(PRF_SALT) } } };

function toBytes(src: BufferSource): Uint8Array {
  return src instanceof ArrayBuffer ? new Uint8Array(src) : new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
}

/** Whether this browser seems to support passkeys (with PRF). Not certain, so failures are handled as PasskeyError */
export async function passkeyMaybeSupported(): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- feature detection: lib.dom types say it exists, but insecure contexts and old browsers lack it
  if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials) return false;
  const caps = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
    .getClientCapabilities;
  if (caps) {
    try {
      const c = await caps.call(PublicKeyCredential);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion -- `c` comes from a browser API typed loosely; keep the coercion (passkey code: not rewritten in the refactor)
      if ('extension:prf' in c) return Boolean(c['extension:prf']);
    } catch {
      // If it cannot be determined, try it
    }
  }
  return true;
}

export async function storedPasskeys(): Promise<VaultRecord[]> {
  try {
    return await idb.all<VaultRecord>('vault');
  } catch {
    // If it cannot be read, treat it as no registered passkey
    return [];
  }
}

export async function removePasskey(credentialId: string): Promise<void> {
  await idb.delete('vault', credentialId);
}

async function sealSeedForCredential(
  prf: Uint8Array,
  credentialId: string,
  seed: Uint8Array,
  scheme: KeyScheme,
): Promise<VaultRecord> {
  const key = await deriveAesKey(prf, PASSKEY_INFO);
  const { address } = publicIdentity(seed, scheme);
  return {
    credentialId,
    address,
    sealedSeed: await seal(key, seed, aadFor(credentialId, address)),
    createdAt: Date.now(),
    ...(scheme === 'sr25519' ? { scheme } : {}),
  };
}

async function getAssertion(allow: Uint8Array[]): Promise<PublicKeyCredential> {
  try {
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        userVerification: 'required',
        allowCredentials: allow.map((id) => ({ type: 'public-key', id: ab(id) })),
        extensions: prfInput,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new PasskeyError('cancelled');
    return cred;
  } catch (e) {
    if (e instanceof PasskeyError) throw e;
    throw new PasskeyError('cancelled');
  }
}

/** Encrypt the logged-in seed with a passkey and store it. The caller wipes the seed */
export async function registerPasskey(
  seed: Uint8Array,
  label: string,
  scheme: KeyScheme = 'ed25519',
): Promise<VaultRecord> {
  if (typeof PublicKeyCredential === 'undefined') throw new PasskeyError('unsupported');
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: 'FLOP AI Chat (unofficial)' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: label },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -8 },
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: prfInput,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw new PasskeyError('cancelled');
  }
  if (!cred) throw new PasskeyError('cancelled');
  const ext = prfOf(cred);
  if (!ext?.enabled) throw new PasskeyError('prf-unsupported');
  const rawId = new Uint8Array(cred.rawId);
  // For authenticators that do not return the PRF result at creation, authenticate once more to get it
  let first = ext.results?.first;
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- falsy (empty) results must be retried too
  if (!first) first = prfOf(await getAssertion([rawId]))?.results?.first;
  if (!first) throw new PasskeyError('prf-unsupported');
  const prf = toBytes(first).slice();
  toBytes(first).fill(0);
  try {
    const record = await sealSeedForCredential(prf, b64url.encode(rawId), seed, scheme);
    await idb.put('vault', record);
    return record;
  } finally {
    prf.fill(0);
  }
}

/** Retrieve the seed (and its key type) with the passkey. The caller must fill(0) it right after using it to log in */
export async function unlockWithPasskey(): Promise<{ seed: Uint8Array; scheme: KeyScheme }> {
  const records = await storedPasskeys();
  if (records.length === 0) throw new PasskeyError('unknown-credential');
  const cred = await getAssertion(records.map((r) => b64url.decode(r.credentialId)));
  const id = b64url.encode(new Uint8Array(cred.rawId));
  const record = records.find((r) => r.credentialId === id);
  if (!record) throw new PasskeyError('unknown-credential');
  const first = prfOf(cred)?.results?.first;
  if (!first) throw new PasskeyError('prf-unsupported');
  const prf = toBytes(first).slice();
  toBytes(first).fill(0);
  try {
    const key = await deriveAesKey(prf, PASSKEY_INFO);
    const seed = await open(key, record.sealedSeed, aadFor(record.credentialId, record.address));
    const scheme: KeyScheme = record.scheme ?? 'ed25519';
    if (seed.length !== 32 || publicIdentity(seed, scheme).address !== record.address) {
      seed.fill(0);
      throw new PasskeyError('corrupt');
    }
    return { seed, scheme };
  } catch (e) {
    if (e instanceof PasskeyError) throw e;
    throw new PasskeyError('corrupt');
  } finally {
    prf.fill(0);
  }
}
