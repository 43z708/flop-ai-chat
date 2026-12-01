// IndexedDB. What may be stored follows Critical rule 1 in AGENTS.md:
//   session  non-extractable signing and history keys, plus public info (only while logged in)
//   vault    the seed, encrypted with a key derived from the passkey PRF
//   threads  chat history, encrypted with the history key
//   bearer   the inference API bearer, encrypted with the history key (kept after logout, because it can be received only once per address)
//   keys     per wallet account: the non-extractable history key and the wallet's id (kept after disconnecting, so the
//            history stays readable; "Delete all history" deletes only the chats). Site-made keys derive theirs from the seed.
// No store holds the seed in plaintext.
import type { Sealed, SessionKeys } from './keys';

const DB_NAME = 'flop-ai-chat';
const DB_VERSION = 2;

/** A login with a key made on this site (the seed is not stored; only the non-extractable keys). */
export interface SessionRecord extends SessionKeys {
  kind?: 'site';
  createdAt: number;
  expiresAt: number;
}

/** A login with a browser-extension wallet: only public facts and the non-extractable history key. */
export interface ExtensionSessionRecord {
  kind: 'extension';
  address: string;
  publicKey: Uint8Array;
  /** injectedWeb3 id of the wallet */
  source: string;
  /** The account's name in the wallet (external text) */
  name?: string;
  historyKey: CryptoKey;
  createdAt: number;
}

export interface WalletKeyRecord {
  address: string;
  source: string;
  historyKey: CryptoKey;
  createdAt: number;
  usedAt?: number;
}

export interface VaultRecord {
  /** base64url credential ID */
  credentialId: string;
  address: string;
  sealedSeed: Sealed;
  createdAt: number;
  /** How the seed becomes the key. Absent: Ed25519 (records made before sr25519 keys could log in) */
  scheme?: 'sr25519';
}

export interface ThreadRecord {
  id: string;
  address: string;
  updatedAt: number;
  /** { title, messages, ... } encrypted with the history key */
  sealed: Sealed;
}

export interface BearerRecord {
  address: string;
  sealed: Sealed;
}

let dbPromise: Promise<IDBDatabase> | undefined;

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (ev.oldVersion < 1) {
        db.createObjectStore('session');
        db.createObjectStore('vault', { keyPath: 'credentialId' });
        const threads = db.createObjectStore('threads', { keyPath: 'id' });
        threads.createIndex('address', 'address');
        db.createObjectStore('bearer', { keyPath: 'address' });
      }
      if (ev.oldVersion < 2) db.createObjectStore('keys', { keyPath: 'address' });
    };
    let blocked: ReturnType<typeof setTimeout> | undefined;
    req.onsuccess = () => {
      clearTimeout(blocked);
      const db = req.result;
      // A newer version of the site opened in another tab: let it upgrade (this tab reopens on its next access)
      db.onversionchange = () => {
        db.close();
        dbPromise = undefined;
      };
      resolve(db);
    };
    req.onerror = () => {
      clearTimeout(blocked);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- IDBRequest.error is a DOMException, which is an Error
      reject(req.error);
    };
    // An older tab still holds the database open: wait a little for it to close, then give up
    req.onblocked = () => {
      blocked = setTimeout(() => reject(new Error('indexedDB blocked by another tab')), 5_000);
    };
  });
  dbPromise.catch(() => (dbPromise = undefined));
  return dbPromise;
}

type StoreName = 'session' | 'vault' | 'threads' | 'bearer' | 'keys';

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- IDBRequest.error is a DOMException, which is an Error
    req.onerror = () => reject(req.error);
  });
}

async function store(name: StoreName, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await openDb()).transaction(name, mode).objectStore(name);
}

/**
 * Runs one write and resolves only when the transaction has committed (`complete`). A request's `onsuccess` is not enough:
 * the transaction can still abort afterwards (quota, a failed commit), and then nothing was saved. `abort` and `error` reject.
 */
async function write(name: StoreName, run: (s: IDBObjectStore) => IDBRequest): Promise<void> {
  const tx = (await openDb()).transaction(name, 'readwrite');
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('transaction aborted', 'AbortError'));
    // A failed request reaches the transaction's error handler by bubbling. At that point tx.error is still null (the
    // transaction has not aborted yet), so the real reason is on the request that failed. The promise settles once: if the
    // abort that follows reports another error, it is ignored.
    tx.onerror = (ev) =>
      reject(
        (ev.target as IDBRequest | null)?.error ?? tx.error ?? new DOMException('transaction failed', 'UnknownError'),
      );
    run(tx.objectStore(name));
  });
}

export const idb = {
  async get<T>(name: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return done((await store(name, 'readonly')).get(key)) as Promise<T | undefined>;
  },
  async put(name: StoreName, value: unknown, key?: IDBValidKey): Promise<void> {
    await write(name, (s) => s.put(value, key));
  },
  async delete(name: StoreName, key: IDBValidKey): Promise<void> {
    await write(name, (s) => s.delete(key));
  },
  async all<T>(name: StoreName): Promise<T[]> {
    return done((await store(name, 'readonly')).getAll()) as Promise<T[]>;
  },
  async byAddress<T>(name: 'threads', address: string): Promise<T[]> {
    return done((await store(name, 'readonly')).index('address').getAll(address)) as Promise<T[]>;
  },
  /** Delete every record of one address in a store indexed by address (one transaction) */
  async deleteByAddress(name: 'threads', address: string): Promise<void> {
    const keys = await done((await store(name, 'readonly')).index('address').getAllKeys(address));
    if (keys.length === 0) return;
    const tx = (await openDb()).transaction(name, 'readwrite');
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new DOMException('transaction aborted', 'AbortError'));
      const s = tx.objectStore(name);
      for (const k of keys) s.delete(k);
    });
  },
};

/** Event sent on window after the history of the current account was deleted (the chat screen reloads its list) */
export const HISTORY_CLEARED_EVENT = 'flop:history-cleared';
