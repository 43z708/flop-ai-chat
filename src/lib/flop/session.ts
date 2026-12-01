// Site-wide login state. Policy: docs/architecture.md, "Login and keys".
// - Nothing is sent to this site's server. The login state exists only in this browser's IndexedDB.
// - The seed (secret key) is not stored. Only non-extractable keys are.
// - After logout, expiry or login with a different key, the old Session is unusable (signing throws).
// - Tabs are synchronized with BroadcastChannel.
import { publicIdentity, type KeyScheme, type Signer } from './identity';
import { idb, type ExtensionSessionRecord, type SessionRecord, type WalletKeyRecord } from './db';
import { deriveAesKey, HISTORY_INFO, memorySigner, sessionKeysFromSeed, webCryptoSigner } from './keys';
import { walletParts, type TxSigner } from './extension/account';
import type { WalletAccount } from './extension/inject';

export type { TxSigner } from './extension/account';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_KEY = 'current';

export interface Session {
  /** 'site': a key made on this site (seed). 'extension': a browser-extension wallet's account */
  readonly kind: 'site' | 'extension';
  readonly address: string;
  /** The 32-byte account id (Ed25519 or sr25519 public key) */
  readonly publicKey: Uint8Array;
  /** For a key login: how the seed became the key (sr25519 logins are held only in this tab's memory). Absent for wallets */
  readonly scheme?: KeyScheme;
  /** Signs messages (the gateway enrollment) */
  readonly signer: Signer;
  /** Signs transactions (direct payment) */
  readonly tx: TxSigner;
  /** For a wallet: its injectedWeb3 id and the account's name in it (external text) */
  readonly wallet?: { readonly source: string; readonly accountName?: string };
  readonly historyKey: CryptoKey;
  readonly expiresAt: number;
  /** false: for example because the browser lacks Ed25519 support, so this is a login held only in this tab's memory */
  readonly persistent: boolean;
  /**
   * Whether chats and the credit key are saved (encrypted with the history key). Same as `persistent`, except for an
   * sr25519 login: the login itself is not stored, but its history is, as for the same seed's other logins.
   */
  readonly savesData: boolean;
  /**
   * true when a copy of the seed is held in this tab's memory (memorySigner): an sr25519 login, or a browser without
   * Ed25519 in WebCrypto.
   * false when the signing key is non-extractable, including a login that could not be stored (persistent false, IndexedDB failed).
   * A public flag only; the seed itself never leaves the closure.
   */
  readonly seedInMemory: boolean;
}

export class SessionEndedError extends Error {
  constructor() {
    super('session ended');
    this.name = 'SessionEndedError';
  }
}

type Listener = (s: Session | null) => void;

/** Internal state per Session (the ended marker, and the cleanup that wipes the memory-only seed) */
const internals = new WeakMap<Session, { ended: boolean; dispose?: () => void }>();

let current: Session | null | undefined;
let generation = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<Listener>();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('flop-ai-chat:session') : null;

channel?.addEventListener('message', () => {
  // Another tab logged in or out. Re-read the stored state
  void reload();
});

function notify(s: Session | null) {
  for (const l of listeners) l(s);
}

/** Whether this Session is still usable (false after logout, expiry or replacement) */
export function isLive(s: Session): boolean {
  const st = internals.get(s);
  return Boolean(st && !st.ended && s.expiresAt > Date.now() && current === s);
}

function end(s: Session | null | undefined) {
  if (!s) return;
  const st = internals.get(s);
  if (!st || st.ended) return;
  st.ended = true;
  st.dispose?.();
}

function guardedSigner(inner: Signer, getSession: () => Session): Signer {
  return {
    publicKey: inner.publicKey,
    address: inner.address,
    did: inner.did,
    sign: async (message) => {
      if (!isLive(getSession())) throw new SessionEndedError();
      return inner.sign(message);
    },
  };
}

function guardedTx(inner: TxSigner, getSession: () => Session): TxSigner {
  const live = () => {
    if (!isLive(getSession())) throw new SessionEndedError();
  };
  if (inner.mode === 'key')
    return {
      mode: 'key',
      scheme: inner.scheme,
      sign: async (m) => {
        live();
        return inner.sign(m);
      },
    };
  return {
    mode: 'wallet',
    source: inner.source,
    signPayload: async (p) => {
      live();
      return inner.signPayload(p);
    },
    ensureMetadata: async (v, def) => {
      live();
      return inner.ensureMetadata(v, def);
    },
  };
}

function makeSession(
  base: Omit<Session, 'signer' | 'tx' | 'kind'> & { kind?: Session['kind'] },
  inner: Signer,
  dispose?: () => void,
  tx: TxSigner = { mode: 'key', scheme: base.scheme, sign: (m) => inner.sign(m) },
): Session {
  const session: Session = {
    ...base,
    kind: base.kind ?? 'site',
    signer: guardedSigner(inner, () => session),
    tx: guardedTx(tx, () => session),
  };
  internals.set(session, { ended: false, dispose });
  return session;
}

function fromExtensionRecord(r: ExtensionSessionRecord): Session {
  const parts = walletParts(r.source, r.address, r.publicKey);
  return makeSession(
    {
      kind: 'extension',
      address: r.address,
      publicKey: r.publicKey,
      historyKey: r.historyKey,
      // A wallet login does not expire: the wallet decides every signature, and history stays until deleted
      expiresAt: Number.POSITIVE_INFINITY,
      persistent: true,
      savesData: true,
      seedInMemory: false,
      wallet: { source: r.source, accountName: r.name },
    },
    parts.signer,
    undefined,
    parts.tx,
  );
}

function fromRecord(r: SessionRecord | ExtensionSessionRecord): Session | null {
  if (r.kind === 'extension') return fromExtensionRecord(r);
  if (!r.signKey) return null;
  return makeSession(
    {
      address: r.address,
      publicKey: r.publicKey,
      historyKey: r.historyKey,
      expiresAt: r.expiresAt,
      persistent: true,
      savesData: true,
      seedInMemory: false,
      scheme: 'ed25519',
    },
    webCryptoSigner({ ...r, signKey: r.signKey }),
  );
}

function setCurrent(s: Session | null) {
  if (current && current !== s) end(current);
  current = s;
  generation++;
  clearTimeout(expiryTimer);
  if (s && Number.isFinite(s.expiresAt)) {
    // When it expires, log out even in a tab left open (shorter than the setTimeout maximum of about 24.8 days)
    expiryTimer = setTimeout(() => void logout(), Math.max(0, s.expiresAt - Date.now()));
  }
  notify(s);
}

async function readStored(): Promise<Session | null> {
  try {
    const r = await idb.get<SessionRecord | ExtensionSessionRecord>('session', SESSION_KEY);
    if (!r) return null;
    if (r.kind !== 'extension' && r.expiresAt <= Date.now()) {
      await idb.delete('session', SESSION_KEY);
      return null;
    }
    return fromRecord(r);
  } catch {
    // Treat a session that cannot be read or opened as not logged in
    return null;
  }
}

async function reload(): Promise<Session | null> {
  const gen = generation;
  const s = await readStored();
  // If another login or logout happened while reading, discard the stale result
  if (gen !== generation) return current ?? null;
  if (
    current &&
    s &&
    current.persistent &&
    s.kind === current.kind &&
    s.address === current.address &&
    s.expiresAt === current.expiresAt &&
    s.wallet?.source === current.wallet?.source
  )
    return current;
  // A memory-only login is not replaced by the state of other tabs (only logout is followed)
  if (current && !current.persistent && s) return current;
  setCurrent(s);
  return s;
}

let loading: Promise<Session | null> | undefined;

/** Read the stored login. If expired, delete it and return null */
export function loadSession(): Promise<Session | null> {
  if (current !== undefined) {
    if (current && !isLive(current)) {
      void logout();
      return Promise.resolve(null);
    }
    return Promise.resolve(current);
  }
  loading ??= reload().finally(() => (loading = undefined));
  return loading;
}

/**
 * Log in with the seed. The seed is not stored (the caller does fill(0) once done with it).
 * An sr25519 key, or Ed25519 in a browser whose WebCrypto lacks it, becomes a login held only in this tab's memory:
 * WebCrypto cannot hold an sr25519 key as non-extractable, and the seed itself is never stored (Critical rule 1).
 */
export async function loginWithSeed(seed: Uint8Array, scheme: KeyScheme = 'ed25519'): Promise<Session> {
  if (scheme === 'sr25519') {
    // The history key comes from the seed as for Ed25519, so the history opens again after logging in with the same key
    const { address } = publicIdentity(seed, 'sr25519');
    // The account's history on this browser is sealed with a wallet's key: this login could not open it, and would mix
    // two keys in one account's history. Use the wallet, as a wallet account with a key's history is refused the other way
    let storage = true;
    let stored: unknown;
    try {
      if (await idb.get<WalletKeyRecord>('keys', address)) throw new SeedAccountTakenError();
      stored = await idb.get<unknown>('session', SESSION_KEY);
    } catch (e) {
      if (e instanceof SeedAccountTakenError) throw e;
      // Without IndexedDB nothing is stored, and nothing can be saved
      storage = false;
    }
    // A login stored earlier (another account) must not come back on reload or in other tabs. If it cannot be removed,
    // do not log in: it would return on the next reload
    if (stored) await idb.delete('session', SESSION_KEY);
    const historyKey = await deriveAesKey(seed, HISTORY_INFO);
    const signer = memorySigner(seed, 'sr25519');
    const session = makeSession(
      {
        address: signer.address,
        publicKey: signer.publicKey,
        historyKey,
        expiresAt: Date.now() + SESSION_TTL_MS,
        persistent: false,
        savesData: storage,
        seedInMemory: true,
        scheme,
      },
      signer,
      signer.dispose,
    );
    setCurrent(session);
    // Other tabs follow only when a stored login was replaced (they log out). Another tab's sr25519 login is held in its
    // own memory and stays
    if (stored) channel?.postMessage('changed');
    return session;
  }
  const keys = await sessionKeysFromSeed(seed);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  let session: Session;
  if (keys.signKey) {
    const record: SessionRecord = { ...keys, createdAt: now, expiresAt };
    let persistent = true;
    try {
      await idb.put('session', record, SESSION_KEY);
    } catch {
      // Even without IndexedDB, login works with this tab's memory only (persistent = false)
      persistent = false;
    }
    session = makeSession(
      {
        address: keys.address,
        publicKey: keys.publicKey,
        historyKey: keys.historyKey,
        expiresAt,
        persistent,
        savesData: persistent,
        seedInMemory: false,
        scheme,
      },
      webCryptoSigner({ ...keys, signKey: keys.signKey }),
    );
  } else {
    const signer = memorySigner(seed);
    session = makeSession(
      {
        address: keys.address,
        publicKey: keys.publicKey,
        historyKey: keys.historyKey,
        expiresAt,
        persistent: false,
        savesData: false,
        seedInMemory: true,
        scheme,
      },
      signer,
      signer.dispose,
    );
  }
  setCurrent(session);
  if (session.persistent) channel?.postMessage('changed');
  return session;
}

export class SeedAccountTakenError extends Error {
  constructor() {
    super('this account already has history sealed by a wallet on this browser');
    this.name = 'SeedAccountTakenError';
  }
}

export class WalletAccountTakenError extends Error {
  constructor() {
    super('this account already has history sealed by a key made on this site');
    this.name = 'WalletAccountTakenError';
  }
}

/**
 * Log in with a wallet account (after the user picked it; `enableWallet` already ran). Stores only public facts and the
 * account's history key, which is made once per account and kept after disconnecting (history stays readable until
 * the user deletes it). An address whose history was sealed with a site-made key (the same key imported into a wallet)
 * is refused: the wallet cannot open that history, and the user should log in with the key instead.
 */
export async function loginWithWallet(source: string, account: WalletAccount): Promise<Session> {
  const { address, publicKey } = account;
  let keyRecord = await idb.get<WalletKeyRecord>('keys', address);
  if (!keyRecord) {
    const [threads, bearer] = await Promise.all([
      idb.byAddress<unknown>('threads', address),
      idb.get<unknown>('bearer', address),
    ]);
    if (threads.length > 0 || bearer) throw new WalletAccountTakenError();
    const historyKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    keyRecord = { address, source, historyKey, createdAt: Date.now(), usedAt: Date.now() };
    await idb.put('keys', keyRecord);
  } else {
    keyRecord = { ...keyRecord, source, usedAt: Date.now() };
    await idb.put('keys', keyRecord);
  }
  const historyKey = keyRecord.historyKey;
  const record: ExtensionSessionRecord = {
    kind: 'extension',
    address,
    publicKey,
    source,
    name: account.name,
    historyKey,
    createdAt: Date.now(),
  };
  await idb.put('session', record, SESSION_KEY);
  const session = fromExtensionRecord(record);
  setCurrent(session);
  channel?.postMessage('changed');
  return session;
}

/** The wallet last used on this browser (to offer "Continue with …" first). Public facts only. */
export async function lastWallet(): Promise<{ source: string; address: string } | null> {
  try {
    const all = await idb.all<WalletKeyRecord>('keys');
    const last = all.sort((a, b) => (b.usedAt ?? b.createdAt) - (a.usedAt ?? a.createdAt))[0];
    return last ? { source: last.source, address: last.address } : null;
  } catch {
    return null;
  }
}

/**
 * Log out. Deletes the keys held while logged in.
 * The encrypted chat history, bearer and passkey records remain (they work again after logging in with the same secret key).
 */
export async function logout(): Promise<void> {
  try {
    await idb.delete('session', SESSION_KEY);
  } catch {
    // In environments without IndexedDB, there is nothing to delete
  }
  setCurrent(null);
  channel?.postMessage('changed');
}

export function onSessionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
