// Signs the direct-session channel transactions as a polkadot `Signer` (`signPayload`): with the login key (this site's
// non-extractable Ed25519 key, or a pasted sr25519 key held in tab memory), or by handing the checked payload to the user's wallet. Rules (docs/architecture.md, "Direct
// sessions with a chosen miner", Keys):
// - only while the login is live, only on the devnet genesis, only for this login's address;
// - only the calls the SpendGuard allows (policy.ts), with no tip, and only a call that decodes exactly;
// - the bytes are the extrinsic signing payload, hashed with blake2b-256 when longer than 256 bytes (Substrate's rule),
//   and the result is `0x00` (MultiSignature::Ed25519) or `0x01` (Sr25519) followed by the 64-byte signature;
// - a wallet gets the same payload object that was checked, and its answer must be a sr25519/Ed25519 MultiSignature. A
//   wallet that returns a whole signed transaction (it changed something, e.g. the metadata-hash mode) is accepted only
//   when that transaction has the same signer, the same call and no tip;
// - the guard counts a call before it is signed; when the wallet refuses or fails, the amount is released so the user
//   can try again (a site key never refuses).
// The seed never reaches this module: it calls the login's signer.
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { GENESIS } from '../chain';
import type { TxSigner } from '../extension/account';
import { NETWORK } from '../network';
import { SpendGuard, type ChannelCall, type SignLimits } from './policy';

/** The fields of polkadot's SignerPayloadJSON that the signer reads. */
export interface SignerPayload {
  address: string;
  genesisHash: string;
  method: string;
  /** Hex or decimal; anything but zero is refused (the SDK sends none). */
  tip?: string | number;
  version: number;
}

/** Decoding done with the chain's type registry (supplied by the caller, so this module needs no polkadot import). */
export interface PayloadCodec {
  /** Throws unless `method` is exactly one call (no trailing bytes). */
  decodeCall(method: string): ChannelCall;
  /** The SCALE-encoded signing payload (`ExtrinsicPayload.toU8a({ method: true })`). */
  signingBytes(payload: SignerPayload): Uint8Array;
}

export interface ChannelSignerOptions {
  address: string;
  /** Lowercase 0x account id of `address` */
  accountId: string;
  tx: TxSigner;
  /** Run once before a wallet's first signature (offers the chain metadata). Not used with the site key. */
  prepare?: () => Promise<void>;
  /** False after logout, expiry or replacement (`isLive`). */
  live(): boolean;
  codec: PayloadCodec;
  limits: SignLimits;
}

export class SignRefusedError extends Error {
  constructor(reason: string) {
    super(`refused to sign: ${reason}`);
    this.name = 'SignRefusedError';
  }
}

/** Above this length Substrate signs the blake2b-256 digest of the payload instead of the payload itself. */
const MAX_UNHASHED_PAYLOAD_BYTES = 256;
/** MultiSignature variant index of Ed25519. */
const ED25519_VARIANT = 0;
/** MultiSignature variant index of Sr25519. */
const SR25519_VARIANT = 1;

function hexBytes(h: string): Uint8Array {
  const s = h.replace(/^0x/, '');
  if (!/^(?:[0-9a-f]{2})*$/i.test(s)) throw new SignRefusedError('the wallet returned something that is not hex');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}

export function signingMessage(payload: Uint8Array): Uint8Array {
  return payload.length > MAX_UNHASHED_PAYLOAD_BYTES ? blake2b(payload, { dkLen: 32 }) : payload;
}

export function channelSigner(o: ChannelSignerOptions) {
  /** `section.method` of every call signed, in order (shown to the user; never the payload). */
  const signed: string[] = [];
  const guard = new SpendGuard(o.limits);
  const signer = {
    async signPayload(payload: SignerPayload): Promise<{ id: number; signature: `0x${string}` }> {
      if (!o.live()) throw new SignRefusedError('the login has ended');
      if (payload.genesisHash.toLowerCase() !== GENESIS) throw new SignRefusedError(`not FLOP ${NETWORK.id}`);
      if (payload.address !== o.address) throw new SignRefusedError('another account');
      if (payload.tip !== undefined && BigInt(payload.tip) !== 0n) throw new SignRefusedError('a tip');
      const call = o.codec.decodeCall(payload.method);
      const reason = guard.refuse(call);
      if (reason) throw new SignRefusedError(reason);
      // Counted before signing, so two signatures in flight cannot both pass the caps.
      guard.record(call);
      let result: { signature: `0x${string}` };
      try {
        result = await signWith(o, payload);
      } catch (e) {
        // Nothing was signed (refused, closed, failed): the amount is free again
        guard.release(call);
        throw e;
      }
      if (!o.live()) throw new SignRefusedError('the login has ended');
      signed.push(`${call.section}.${call.method}`);
      return { id: signed.length, ...result };
    },
  };
  return { account: { address: o.address, signer }, signed: signed as readonly string[] };
}

async function signWith(o: ChannelSignerOptions, payload: SignerPayload): Promise<{ signature: `0x${string}` }> {
  const tx = o.tx;
  if (tx.mode === 'key') {
    const signature = await tx.sign(signingMessage(o.codec.signingBytes(payload)));
    const typed = new Uint8Array(1 + signature.length);
    typed[0] = tx.scheme === 'sr25519' ? SR25519_VARIANT : ED25519_VARIANT;
    typed.set(signature, 1);
    return { signature: `0x${bytesToHex(typed)}` };
  }
  // Before the first request: let the wallet decode this chain's calls (its own popup, only when it lacks them)
  await o.prepare?.();
  // The wallet sees exactly the object that was checked (a frozen copy, so nothing changes it on the way)
  const res = await tx.signPayload(Object.freeze({ ...payload }));
  const sig = hexBytes(res.signature);
  if (sig.length !== 65 || (sig[0] !== SR25519_VARIANT && sig[0] !== ED25519_VARIANT))
    throw new SignRefusedError('the wallet returned an unexpected signature');
  // A wallet that changed the transaction (its own extensions, a tip, another nonce) is refused: the SDK submits only
  // the payload it built (polkadot/api rejects a returned signedTransaction), so the change could never be sent anyway,
  // and refusing here frees the amount counted for this open
  if (res.signedTransaction !== undefined) throw new SignRefusedError('the wallet changed the transaction');
  return { signature: res.signature };
}
