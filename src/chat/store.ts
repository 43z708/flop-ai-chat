// Storage of chat history and the bearer. Both are encrypted with the login's history key (non-extractable) and kept in IndexedDB.
// They stay encrypted after logout and become usable again when the user logs in with the same secret key (a bearer can be received only once per address).
// Ciphertext is bound to the address and record ID as AAD. Without IndexedDB it works in memory only.
import { idb, openDb, type BearerRecord, type ThreadRecord } from '../lib/flop/db';
import { openJSON, sealJSON } from '../lib/flop/keys';
import { isLive, type Session } from '../lib/flop/session';
import type { ToolTrace } from './tools';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  /** The miner that processed it, as reported by the gateway */
  miner?: string;
  /** Cost and token count of that turn (reported by the gateway) */
  costFlop?: number;
  costSource?: 'reported' | 'quota-diff' | 'settled';
  promptTokens?: number;
  completionTokens?: number;
  /** Reason for failure or interruption (i18n key) */
  error?: string;
  /** Tools used with tools (search terms and result titles and URLs) */
  tools?: ToolTrace[];
  /** When this answer was requested: the number of older messages not sent as-is because of the input limit, and how many of those were sent as a summary */
  context?: { dropped: number; summarized: number };
}

/** Summary of older exchanges beyond the input limit (context.ts). Stored encrypted together with the conversation */
export interface ThreadSummary {
  text: string;
  /** ID of the last message included in the summary */
  through: string;
}

export interface ThreadData {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  summary?: ThreadSummary;
}

export interface StoredBearer {
  key: string;
  model: string;
  expiresAt: number;
  /** Credits at the time of receiving (FLOP) */
  initialQuota?: number;
  /** Chat kind chosen when receiving. If absent (received before this field existed), it is search (back then it was always received as hermes-tools-v1) */
  mode?: 'simple' | 'tools';
}

const threadAad = (address: string, id: string) => `${address}|thread|${id}`;
const bearerAad = (address: string) => `${address}|bearer`;

export async function listThreads(session: Session): Promise<ThreadData[]> {
  let records: ThreadRecord[] = [];
  try {
    records = await idb.byAddress<ThreadRecord>('threads', session.address);
  } catch {
    // If IndexedDB is unavailable or unreadable, continue without history (the chat itself still works)
    return [];
  }
  const out: ThreadData[] = [];
  for (const r of records) {
    try {
      out.push(await openJSON<ThreadData>(session.historyKey, r.sealed, threadAad(session.address, r.id)));
    } catch {
      // Skip records that cannot be opened (corrupted or from another key)
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Saves a chat. Returns false only when saving was needed and failed (storage full or blocked, encryption error): the user
 * must be told, because the chat will be missing from the history. Returns true when it was saved, and also when saving
 * is not wanted (the session cannot persist, or it ended): that is not a failure. A failed save never stops the chat.
 */
export async function saveThread(session: Session, thread: ThreadData): Promise<boolean> {
  // After logout, do not write with the key of a finished session
  if (!session.savesData || !isLive(session)) return true;
  try {
    const sealed = await sealJSON(session.historyKey, thread, threadAad(session.address, thread.id));
    const record: ThreadRecord = { id: thread.id, address: session.address, updatedAt: thread.updatedAt, sealed };
    await idb.put('threads', record);
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete one chat. True when it is gone: deleted now, not in storage, or storage cannot be opened at all. False when the record
 * could not be read, or exists and could not be deleted, so the caller keeps it in the list and says so.
 */
export async function deleteThread(session: Session, id: string): Promise<boolean> {
  // Storage that cannot be opened holds nothing we could show or delete: not a failure. This does not depend on
  // session.savesData: a session that saves nothing writes nothing, but listThreads still shows what an earlier login of the
  // same address saved, so a delete must try the storage whenever it can be opened.
  try {
    await openDb();
  } catch {
    return true;
  }
  try {
    const r = await idb.get<ThreadRecord>('threads', id);
    // Nothing stored under this id (or it belongs to another address): there is nothing to delete
    if (r?.address !== session.address) return true;
    await idb.delete('threads', id);
    return true;
  } catch {
    // The record exists, or could not be read, and is still there, encrypted. The caller keeps it in the list and tells the user
    return false;
  }
}

export async function loadBearer(session: Session): Promise<StoredBearer | null> {
  try {
    const r = await idb.get<BearerRecord>('bearer', session.address);
    if (!r) return null;
    const b = await openJSON<StoredBearer>(session.historyKey, r.sealed, bearerAad(session.address));
    if (b.expiresAt <= Date.now() + 60_000) {
      await clearBearer(session);
      return null;
    }
    return b;
  } catch {
    // A bearer that cannot be read or opened (corrupted or from another key) is treated as absent. It can be received again
    return null;
  }
}

export async function saveBearer(session: Session, bearer: StoredBearer): Promise<void> {
  if (!session.savesData || !isLive(session)) return;
  const sealed = await sealJSON(session.historyKey, bearer, bearerAad(session.address));
  // Ignored on purpose: the credits keep working in this tab. If the bearer was not saved, the next visit has to enroll again.
  // The OpenAPI text says a second enroll inside the expiry only swaps the bearer and keeps the quota, so the credits should
  // come back (documented, never measured; if it does not hold, the credits of this address would be lost)
  await idb.put('bearer', { address: session.address, sealed } satisfies BearerRecord).catch(() => {});
}

export async function clearBearer(session: Session): Promise<void> {
  // A bearer that could not be deleted stays encrypted (it cannot be opened without the history key)
  await idb.delete('bearer', session.address).catch(() => {});
}
