// saveThread tells the caller whether the history was saved. A failed save must be visible (false); skipping a save that is
// not wanted (the session cannot persist, or it ended) must not look like a failure (true).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../src/lib/flop/session';
import type { ThreadData } from '../src/chat/store';

const put = vi.fn<(name: string, value: unknown) => Promise<void>>();
let live = true;
const get = vi.fn<(name: string, key: string) => Promise<unknown>>();
const open = vi.fn<() => Promise<unknown>>();
const del = vi.fn<(name: string, key: string) => Promise<void>>();
vi.mock('../src/lib/flop/db', () => ({
  openDb: () => open(),
  idb: {
    put: (n: string, v: unknown) => put(n, v),
    get: (n: string, k: string) => get(n, k),
    delete: (n: string, k: string) => del(n, k),
  },
}));
vi.mock('../src/lib/flop/session', () => ({ isLive: () => live }));

const thread: ThreadData = { id: 't1', title: 'hi', createdAt: 1, updatedAt: 2, messages: [] };
const session = async (persistent = true): Promise<Session> =>
  ({
    address: '5Test',
    persistent,
    savesData: persistent,
    historyKey: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  }) as unknown as Session;

beforeEach(() => {
  put.mockReset();
  get.mockReset();
  del.mockReset();
  open.mockReset();
  open.mockResolvedValue({});
  live = true;
});

describe('saveThread', () => {
  it('returns true and writes one encrypted record on success', async () => {
    put.mockResolvedValue();
    const { saveThread } = await import('../src/chat/store');
    expect(await saveThread(await session(), thread)).toBe(true);
    expect(put).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(put.mock.calls[0]![1])).not.toContain('hi');
  });

  it('returns false when the write fails (storage full or blocked), without throwing', async () => {
    put.mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    const { saveThread } = await import('../src/chat/store');
    expect(await saveThread(await session(), thread)).toBe(false);
  });

  it('returns false when encryption fails', async () => {
    const { saveThread } = await import('../src/chat/store');
    const broken = { ...(await session()), historyKey: {} as CryptoKey } as Session;
    expect(await saveThread(broken, thread)).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it('returns true without writing when the session cannot persist or has ended (not a failure)', async () => {
    const { saveThread } = await import('../src/chat/store');
    expect(await saveThread(await session(false), thread)).toBe(true);
    live = false;
    expect(await saveThread(await session(), thread)).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });
});

describe('deleteThread', () => {
  it('deletes the record and returns true', async () => {
    get.mockResolvedValue({ id: 't1', address: '5Test' });
    del.mockResolvedValue();
    const { deleteThread } = await import('../src/chat/store');
    expect(await deleteThread(await session(), 't1')).toBe(true);
    expect(del).toHaveBeenCalledWith('threads', 't1');
  });

  it('returns true without deleting when the record is already gone', async () => {
    get.mockResolvedValue(undefined);
    const { deleteThread } = await import('../src/chat/store');
    expect(await deleteThread(await session(), 't1')).toBe(true);
    expect(del).not.toHaveBeenCalled();
  });

  it('returns false when the delete fails, so the caller keeps the chat in the list', async () => {
    get.mockResolvedValue({ id: 't1', address: '5Test' });
    del.mockRejectedValue(new DOMException('blocked', 'InvalidStateError'));
    const { deleteThread } = await import('../src/chat/store');
    expect(await deleteThread(await session(), 't1')).toBe(false);
  });

  it('returns false when the record cannot be read', async () => {
    get.mockRejectedValue(new DOMException('blocked', 'InvalidStateError'));
    const { deleteThread } = await import('../src/chat/store');
    expect(await deleteThread(await session(), 't1')).toBe(false);
    expect(del).not.toHaveBeenCalled();
  });

  // The same four outcomes for both kinds of session: a memory-only login still sees (and must really delete) the
  // history that an earlier login of the same address saved.
  for (const persistent of [true, false]) {
    const label = persistent ? 'persistent' : 'memory-only';
    it(`${label}: storage that cannot be opened has nothing to delete, so it is true`, async () => {
      open.mockRejectedValue(new DOMException('blocked', 'InvalidStateError'));
      const { deleteThread } = await import('../src/chat/store');
      expect(await deleteThread(await session(persistent), 't1')).toBe(true);
      expect(get).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
    });

    it(`${label}: storage that opens but has no such chat is true, without a delete`, async () => {
      get.mockResolvedValue(undefined);
      const { deleteThread } = await import('../src/chat/store');
      expect(await deleteThread(await session(persistent), 't1')).toBe(true);
      expect(del).not.toHaveBeenCalled();
    });

    it(`${label}: a stored chat that is deleted is true, and the delete really ran`, async () => {
      get.mockResolvedValue({ id: 't1', address: '5Test' });
      del.mockResolvedValue();
      const { deleteThread } = await import('../src/chat/store');
      expect(await deleteThread(await session(persistent), 't1')).toBe(true);
      expect(del).toHaveBeenCalledWith('threads', 't1');
    });

    it(`${label}: a stored chat that cannot be deleted is false (never reported as deleted)`, async () => {
      get.mockResolvedValue({ id: 't1', address: '5Test' });
      del.mockRejectedValue(new DOMException('blocked', 'InvalidStateError'));
      const { deleteThread } = await import('../src/chat/store');
      expect(await deleteThread(await session(persistent), 't1')).toBe(false);
    });
  }

  it('a chat whose save failed (not in storage) counts as deleted', async () => {
    get.mockResolvedValue(undefined);
    const { deleteThread } = await import('../src/chat/store');
    expect(await deleteThread(await session(), 'never-saved')).toBe(true);
  });
});
