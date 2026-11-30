// The SpendJournal (the SDK's interface) that force.ts keeps its spends and channel records in, held only in this tab's memory
// (Critical rule 1: the per-channel session seeds in the records die with the tab; nothing is written to storage).
// It keeps FileSpendJournal's rules: one unresolved spend freezes the next, the lifetime budget, one result per
// request, at most MAX_DONE_REQUESTS kept results. Its lock is per (genesis, account): one spender per account in this
// tab, and across tabs through the Web Locks API where the browser has it (two spenders would race for the nonce).
// Journals given the same AccountLock share it: the page opens a new channel while an earlier one settles (the
// settling channel signs nothing more; its close is submitted by the miner), and other tabs stay locked out.
import type { computeChannel } from '@flop-labs/sdk/browser';

type ChannelRecord = computeChannel.ChannelRecord;
type SpendEntry = computeChannel.SpendEntry;
type SpendJournal = computeChannel.SpendJournal;
type SpendJournalState = computeChannel.SpendJournalState;
type SpendResolution = computeChannel.SpendResolution;

/** As in the SDK's FileSpendJournal. */
const MAX_DONE_REQUESTS = 1024;
const LOCK_PREFIX = 'flop-ai-chat:spend:';

/** Errors carry the SDK's codes, so callers can tell them apart. */
export class JournalError extends Error {
  constructor(
    readonly code: 'JOURNAL_LOCKED' | 'SPENDING_FROZEN' | 'BUDGET_EXCEEDED' | 'JOURNAL',
    message: string,
  ) {
    super(message);
    this.name = 'JournalError';
  }
}

const pendingOrAmbiguous = (e: SpendEntry) => e.status === 'pending' || e.status === 'ambiguous';

/** Lock names held by this tab. */
const heldHere = new Set<string>();

interface LockManagerLike {
  request(name: string, options: { ifAvailable: true }, callback: (lock: unknown) => Promise<void>): Promise<void>;
}
const lockManager = (): LockManagerLike | undefined =>
  (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;

/** Acquire `name` for this tab: refused when this tab or (through Web Locks) another tab holds it. Returns the release. */
async function acquireName(name: string): Promise<() => void> {
  if (heldHere.has(name)) throw new JournalError('JOURNAL_LOCKED', 'another chat is spending from this account');
  heldHere.add(name);
  try {
    let unlock: (() => void) | undefined;
    const locks = lockManager();
    if (locks) {
      // The callback's promise holds the lock until release(); `lock` is null when another tab holds it.
      const got = await new Promise<boolean>((resolve, reject) => {
        locks
          .request(name, { ifAvailable: true }, (lock) => {
            if (!lock) {
              resolve(false);
              return Promise.resolve();
            }
            resolve(true);
            return new Promise<void>((done) => (unlock = done));
          })
          .catch(reject);
      });
      if (!got) throw new JournalError('JOURNAL_LOCKED', 'another tab is spending from this account');
    }
    return () => {
      heldHere.delete(name);
      unlock?.();
    };
  } catch (e) {
    heldHere.delete(name);
    throw e;
  }
}

/**
 * One page's hold on an account's spend lock, shared by the journals of its channels (counted; released with the
 * last one). The page's pool makes sure only one of them signs at a time.
 */
export class AccountLock {
  private static readonly shared = new Map<string, AccountLock>();

  /** The page's lock for this account: one instance per account, so an engine made later shares it with channels still settling. */
  static for(genesis: string, owner: string): AccountLock {
    const name = `${LOCK_PREFIX}${genesis}:${owner}`;
    let l = AccountLock.shared.get(name);
    if (!l) {
      l = new AccountLock(genesis, owner);
      AccountLock.shared.set(name, l);
    }
    return l;
  }

  private count = 0;
  private pending: Promise<void> | undefined;
  private unlock: (() => void) | undefined;
  readonly name: string;

  constructor(genesis: string, owner: string) {
    this.name = `${LOCK_PREFIX}${genesis}:${owner}`;
  }

  async retain(): Promise<void> {
    if (this.count === 0) {
      this.pending ??= acquireName(this.name).then((u) => {
        this.unlock = u;
      });
      try {
        await this.pending;
      } finally {
        this.pending = undefined;
      }
    }
    this.count += 1;
  }

  release(): void {
    if (this.count === 0) return;
    this.count -= 1;
    if (this.count === 0) {
      this.unlock?.();
      this.unlock = undefined;
    }
  }
}

export class MemorySpendJournal implements SpendJournal {
  private current: SpendJournalState;
  private held = false;
  private unlock: (() => void) | undefined;
  private readonly lockName: string;

  constructor(
    readonly genesis: string,
    readonly owner: string,
    /** Shared with the page's other journals for this account (AccountLock); without it the journal locks alone. */
    private readonly shared?: AccountLock,
  ) {
    if (!/^0x[0-9a-f]{64}$/.test(genesis))
      throw new JournalError('JOURNAL', 'journal genesis must be a lowercase 0x hash');
    if (!owner) throw new JournalError('JOURNAL', 'journal owner is required');
    this.lockName = `${LOCK_PREFIX}${genesis}:${owner}`;
    if (shared && shared.name !== this.lockName)
      throw new JournalError('JOURNAL', 'the shared lock is for another account');
    this.current = { version: 1, genesis, owner, debited: '0', entries: [], channels: [], requests: {} };
  }

  private state_(): SpendJournalState {
    if (!this.held) throw new JournalError('JOURNAL', 'spend journal is not acquired');
    return this.current;
  }

  async acquire(): Promise<void> {
    if (this.held) return;
    if (this.shared) await this.shared.retain();
    else this.unlock = await acquireName(this.lockName);
    this.held = true;
  }

  release(): Promise<void> {
    if (this.held) {
      this.held = false;
      if (this.shared) this.shared.release();
      else this.unlock?.();
      this.unlock = undefined;
    }
    return Promise.resolve();
  }

  state(): SpendJournalState {
    return structuredClone(this.state_());
  }

  reserve(entry: Omit<SpendEntry, 'status' | 'reason'>, budget: bigint): Promise<void> {
    const s = this.state_();
    const open = s.entries.filter(pendingOrAmbiguous);
    if (open.length > 0) {
      return Promise.reject(
        new JournalError('SPENDING_FROZEN', `spending frozen: ${open.map((e) => e.txHash).join(', ')}`),
      );
    }
    if (entry.genesis !== s.genesis || entry.owner !== s.owner)
      return Promise.reject(new JournalError('JOURNAL', 'spend entry is for another genesis or owner'));
    const amount = BigInt(entry.amount);
    if (amount <= 0n) return Promise.reject(new JournalError('JOURNAL', 'spend amount must be positive'));
    if (s.entries.some((e) => e.txHash === entry.txHash))
      return Promise.reject(new JournalError('JOURNAL', `transaction ${entry.txHash} is already journaled`));
    const debited = BigInt(s.debited);
    if (debited + amount > budget) return Promise.reject(new JournalError('BUDGET_EXCEEDED', 'budget exceeded'));
    s.debited = (debited + amount).toString();
    s.entries.push({ ...entry, status: 'pending' });
    return Promise.resolve();
  }

  resolve(txHash: string, outcome: SpendResolution | 'ambiguous', reason?: string): Promise<void> {
    const entry = this.state_().entries.find((e) => e.txHash === txHash);
    if (!entry) return Promise.reject(new JournalError('JOURNAL', `transaction ${txHash} is not journaled`));
    if (!pendingOrAmbiguous(entry)) {
      return entry.status === outcome
        ? Promise.resolve()
        : Promise.reject(new JournalError('JOURNAL', `transaction ${txHash} is already ${entry.status}`));
    }
    // An ambiguous entry's reason is the original send error, a dead spend's root cause: keep it (as the SDK does).
    if (reason !== undefined) {
      entry.reason =
        entry.status === 'ambiguous' && entry.reason !== undefined && entry.reason !== reason
          ? `${reason} (send error: ${entry.reason})`
          : reason;
    }
    entry.status = outcome;
    return Promise.resolve();
  }

  putChannel(record: ChannelRecord): Promise<void> {
    const s = this.state_();
    s.channels = [...s.channels.filter((c) => c.channel !== record.channel), structuredClone(record)];
    return Promise.resolve();
  }

  beginRequest(requestId: string, channel: string): Promise<void> {
    const s = this.state_();
    if (s.requests[requestId]?.status === 'done')
      return Promise.reject(new JournalError('JOURNAL', `request ${requestId} is already done`));
    s.requests[requestId] = { status: 'pending', channel };
    return Promise.resolve();
  }

  dropRequest(requestId: string): Promise<void> {
    const s = this.state_();
    if (s.requests[requestId]?.status === 'pending')
      s.requests = Object.fromEntries(Object.entries(s.requests).filter(([id]) => id !== requestId));
    return Promise.resolve();
  }

  commitTurn(channel: ChannelRecord, requestId: string, result: unknown): Promise<void> {
    const s = this.state_();
    s.channels = [...s.channels.filter((c) => c.channel !== channel.channel), structuredClone(channel)];
    s.requests[requestId] = { status: 'done', channel: channel.channel, result: structuredClone(result) };
    const done = Object.keys(s.requests).filter((id) => s.requests[id]?.status === 'done');
    const drop = new Set(done.slice(0, Math.max(0, done.length - MAX_DONE_REQUESTS)));
    if (drop.size > 0) s.requests = Object.fromEntries(Object.entries(s.requests).filter(([id]) => !drop.has(id)));
    return Promise.resolve();
  }

  clearTerminal(): Promise<void> {
    const s = this.state_();
    s.entries = s.entries.filter(pendingOrAmbiguous);
    s.channels = s.channels.filter((c) => c.state !== 'closed');
    return Promise.resolve();
  }
}
