// A wallet account's signing, for session.ts. The wallet is enabled only when something must be signed (a known site
// is answered without a popup), so restoring a login on page load never waits for or opens the wallet.
import { GENESIS } from '../chain';
import type { KeyScheme, Signer } from '../identity';
import {
  enableWallet,
  ExtensionError,
  signMessage,
  sortAccounts,
  type InjectedExtension,
  type MetadataDef,
  type SignerResult,
} from './inject';

/** Signs transactions: with a pasted or site-made key (Ed25519 or sr25519), or by handing the checked payload to the wallet. */
export type TxSigner =
  | {
      readonly mode: 'key';
      /** The key's type (sets the MultiSignature variant). Absent: Ed25519 */
      readonly scheme?: KeyScheme;
      /** Signs the signing payload's bytes; returns the 64-byte signature */
      sign(message: Uint8Array): Promise<Uint8Array>;
    }
  | {
      readonly mode: 'wallet';
      readonly source: string;
      /** The wallet signs the payload it is given; the result carries the MultiSignature type byte */
      signPayload(payload: Readonly<Record<string, unknown>>): Promise<SignerResult>;
      /** Offers the chain's metadata to the wallet when it lacks this spec version (that opens a wallet popup) */
      ensureMetadata(specVersion: number, def: () => Promise<MetadataDef>): Promise<void>;
    };

export interface WalletParts {
  signer: Signer;
  tx: TxSigner;
}

/** polkadot{.js} accepts one signing request per site every 3 s; keep requests at least that far apart. */
const SIGN_GAP_MS = 3_100;

export function walletParts(source: string, address: string, publicKey: Uint8Array): WalletParts {
  let ext: Promise<InjectedExtension> | undefined;
  let lastSign = 0;
  const extension = () => {
    ext ??= (async () => {
      const e = await enableWallet(source);
      const { usable } = sortAccounts(await e.accounts.get());
      if (!usable.some((a) => a.address === address))
        throw new ExtensionError('no-accounts', 'the wallet no longer shares this account with the site');
      return e;
    })();
    ext.catch(() => (ext = undefined));
    return ext;
  };
  const spaced = async <T>(run: () => Promise<T>): Promise<T> => {
    const wait = lastSign + SIGN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await run();
    } finally {
      lastSign = Date.now();
    }
  };
  // The wallet's own account format (its SS58 prefix) may differ; it accepts any valid encoding of the same key.
  return {
    signer: {
      publicKey,
      address,
      sign: async (message) => {
        const e = await extension();
        return spaced(() => signMessage(e, address, message));
      },
    },
    tx: {
      mode: 'wallet',
      source,
      signPayload: async (payload) => {
        const e = await extension();
        const { signer } = e;
        const sign = signer.signPayload?.bind(signer);
        if (!sign) throw new ExtensionError('unsupported', 'the wallet cannot sign transactions');
        // Bound to the wallet's signer: wallets' signers use `this`
        return spaced(() => sign(payload));
      },
      ensureMetadata: async (specVersion, def) => {
        const e = await extension();
        if (!e.metadata) return;
        const known = await e.metadata.get().catch(() => []);
        if (known.some((m) => m.genesisHash.toLowerCase() === GENESIS && m.specVersion >= specVersion)) return;
        await e.metadata.provide(await def());
      },
    },
  };
}
