import { afterEach, describe, expect, it } from 'vitest';
import { NETWORK } from '../src/lib/flop/network';
import {
  BROKER_ADDRESS,
  BROKER_STALE_MS,
  BROKER_WARNING_ENABLED,
  brokerWarning,
  loadBrokerRecord,
  readBrokerLastOpened,
  resetBrokerCache,
  type BrokerRecord,
} from '../src/lib/flop/broker';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const OTHER = '5Other11111111111111111111111111111111111111111';

const res = (body: unknown, init: { status?: number; date?: number } = {}) =>
  new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.date ? { date: new Date(init.date).toUTCString() } : {}) },
  });

interface Item {
  openedAt: unknown;
  agent?: string;
}
/** A fake explorer: the broker's own list, and the newest channels of everyone */
function explorer(own: Item[], latest: Item[], opts: { status?: number; date?: number } = {}): typeof fetch {
  return (input) => {
    const url = String(input);
    const scoped = url.includes('agent=');
    return Promise.resolve(res({ channels: scoped ? own : latest }, opts));
  };
}
const iso = (ms: number) => new Date(ms).toISOString();
const own = (ms: number): Item => ({ openedAt: iso(ms), agent: BROKER_ADDRESS });
const other = (ms: number): Item => ({ openedAt: iso(ms), agent: OTHER });

describe('reading the broker’s last channel opening', () => {
  const read = (f: typeof fetch) => readBrokerLastOpened(f, undefined, NOW);

  it('is off as shipped, and sends nothing while it is off', async () => {
    expect(BROKER_WARNING_ENABLED).toBe(false);
    let calls = 0;
    const f: typeof fetch = () => {
      calls++;
      return Promise.resolve(res({}));
    };
    expect(await loadBrokerRecord({ fetchImpl: f })).toBe('unknown');
    expect(calls).toBe(0);
  });

  it('asks for 20 of the broker’s channels and 20 of everyone’s, each with a signal', async () => {
    const seen: Array<{ url: string; signal: unknown }> = [];
    const f: typeof fetch = (input, init) => {
      seen.push({ url: String(input), signal: init?.signal });
      return Promise.resolve(res({ channels: [own(NOW - 7 * HOUR)] }));
    };
    await read(f);
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.url.startsWith(`${NETWORK.explorer}/api/compute-channels?`)).toBe(true);
      expect(s.url).toContain('limit=20');
      expect(s.signal).toBeDefined();
    }
    expect(seen.filter((s) => s.url.includes(`agent=${BROKER_ADDRESS}`))).toHaveLength(1);
  });

  it('takes the newest openedAt whatever the order of the list', async () => {
    const t1 = NOW - 9 * HOUR;
    const t2 = NOW - 7 * HOUR;
    const r = await read(explorer([own(t1), own(t2), own(t1 - HOUR)], [own(t2)]));
    expect(r).toMatchObject({ openedAt: t2 });
    const r2 = await read(explorer([own(t2), own(t1)], [own(t2)]));
    expect(r2).toMatchObject({ openedAt: t2 });
  });

  it('reads epoch seconds, epoch milliseconds and zoned date texts', async () => {
    const at = NOW - 10 * HOUR;
    for (const v of [iso(at), Math.floor(at / 1000), at, new Date(at).toISOString().replace('Z', '+00:00')]) {
      const item = { openedAt: v, agent: BROKER_ADDRESS };
      const r = await read(explorer([item], [item]));
      expect(r).toMatchObject({ openedAt: Math.floor(at / 1000) * 1000 === at ? at : Math.floor(at / 1000) * 1000 });
    }
  });

  it('a date text without a time zone is unreadable (it would be read in the device’s zone)', async () => {
    const item = { openedAt: '2026-11-22T01:00:00', agent: BROKER_ADDRESS };
    expect(await read(explorer([item], [item]))).toBe('unknown');
    const dateOnly = { openedAt: '2026-11-22 01:00:00', agent: BROKER_ADDRESS };
    expect(await read(explorer([dateOnly], [dateOnly]))).toBe('unknown');
  });

  it('is unknown for: HTTP error, no channel, wrong shape, implausible time, items without an agent, not JSON, network failure', async () => {
    expect(await read(explorer([own(NOW - 9 * HOUR)], [own(NOW - 9 * HOUR)], { status: 503 }))).toBe('unknown');
    expect(await read(explorer([], []))).toBe('unknown');
    expect(await read(explorer([{ openedAt: undefined, agent: BROKER_ADDRESS }], [own(NOW - 9 * HOUR)]))).toBe(
      'unknown',
    );
    expect(await read(explorer([own(NOW + 10 * HOUR)], [own(NOW + 10 * HOUR)]))).toBe('unknown');
    expect(await read(explorer([{ openedAt: 12345, agent: BROKER_ADDRESS }], [own(NOW - HOUR)]))).toBe('unknown');
    const noAgent = { openedAt: iso(NOW - 9 * HOUR) };
    expect(await read(explorer([noAgent], [noAgent]))).toBe('unknown');
    expect(await read(() => Promise.resolve(new Response('<html>')))).toBe('unknown');
    expect(await read(() => Promise.reject(new TypeError('network')))).toBe('unknown');
  });

  it('measures with the explorer’s clock when the Date header is visible, not the device’s', async () => {
    // The device clock is a day fast; the explorer says it is NOW. An opening 1 h before NOW is recent, not 25 h old.
    const deviceNow = NOW + 24 * HOUR;
    const r = await readBrokerLastOpened(
      explorer([own(NOW - HOUR)], [own(NOW - HOUR)], { date: NOW }),
      undefined,
      deviceNow,
    );
    expect(r).toMatchObject({ serverNow: NOW, readAt: deviceNow });
    expect(brokerWarning(r, null)).toBeUndefined();
    // Without the header the device clock is all there is
    const r2 = await readBrokerLastOpened(explorer([own(NOW - HOUR)], [own(NOW - HOUR)]), undefined, deviceNow);
    expect(r2).toMatchObject({ serverNow: deviceNow });
    expect(brokerWarning(r2, null)).toBeDefined();
  });
});

describe('when to warn', () => {
  const rec = (patch: Partial<Exclude<BrokerRecord, 'unknown'>> = {}): BrokerRecord => ({
    openedAt: NOW - 7 * HOUR,
    serverNow: NOW,
    readAt: NOW,
    othersRecent: false,
    seenInRecent: true,
    ...patch,
  });
  it('the threshold is long (6 hours) because the evidence is thin', () => {
    expect(BROKER_STALE_MS).toBe(6 * HOUR);
  });
  it('warns for a readable old record with nothing against it', () => {
    expect(brokerWarning(rec(), null)).toEqual({ openedAt: NOW - 7 * HOUR, readAt: NOW, ageMs: 7 * HOUR });
    // An answer that came before the opening does not count
    expect(brokerWarning(rec(), NOW - 8 * HOUR)).toBeDefined();
  });
  it('says nothing: unreadable, a recent opening, or an answer seen after the opening', () => {
    expect(brokerWarning('unknown', null)).toBeUndefined();
    expect(brokerWarning(undefined, null)).toBeUndefined();
    expect(brokerWarning(rec({ openedAt: NOW - 5 * HOUR }), null)).toBeUndefined();
    expect(brokerWarning(rec(), NOW - HOUR)).toBeUndefined();
  });
  it('says nothing when another address opened a channel recently, or the broker is not among the newest channels', () => {
    expect(brokerWarning(rec({ othersRecent: true }), null)).toBeUndefined();
    expect(brokerWarning(rec({ seenInRecent: false }), null)).toBeUndefined();
  });
  it('derives those two from the lists', async () => {
    const old = NOW - 9 * HOUR;
    const quiet = await readBrokerLastOpened(explorer([own(old)], [own(old), other(old - HOUR)]), undefined, NOW);
    expect(brokerWarning(quiet, null)).toBeDefined();
    const busyElsewhere = await readBrokerLastOpened(
      explorer([own(old)], [other(NOW - HOUR), own(old)]),
      undefined,
      NOW,
    );
    expect(brokerWarning(busyElsewhere, null)).toBeUndefined();
    const absent = await readBrokerLastOpened(explorer([own(old)], [other(old)]), undefined, NOW);
    expect(brokerWarning(absent, null)).toBeUndefined();
  });
  it('the boundary: exactly at the threshold warns, just under it does not', () => {
    expect(brokerWarning(rec({ openedAt: NOW - BROKER_STALE_MS }), null)).toBeDefined();
    expect(brokerWarning(rec({ openedAt: NOW - BROKER_STALE_MS + 1 }), null)).toBeUndefined();
  });
  it('an answer is compared on the explorer’s clock when the device clock is off', () => {
    // Device 2 h fast: an answer at device time NOW+1h is at explorer time NOW-1h, which is after an opening at NOW-7h
    const r = rec({ readAt: NOW + 2 * HOUR });
    expect(brokerWarning(r, NOW + HOUR)).toBeUndefined();
    // An answer at device time NOW-6h is at explorer time NOW-8h: before the opening, so it does not silence the warning
    expect(brokerWarning(r, NOW - 6 * HOUR)).toBeDefined();
  });
});

describe('sharing one read', () => {
  afterEach(() => {
    resetBrokerCache();
  });
  it('simultaneous callers share one pair of requests, and a good read is reused for a minute', async () => {
    let calls = 0;
    const f: typeof fetch = (input) => {
      calls++;
      return explorer([own(NOW - 9 * HOUR)], [own(NOW - 9 * HOUR)])(input);
    };
    let clock = NOW;
    const opts = { fetchImpl: f, now: () => clock, enabled: true };
    await Promise.all([loadBrokerRecord(opts), loadBrokerRecord(opts), loadBrokerRecord(opts)]);
    expect(calls).toBe(2);
    clock += 30_000;
    await loadBrokerRecord(opts);
    expect(calls).toBe(2);
    clock += 31_000;
    await loadBrokerRecord(opts);
    expect(calls).toBe(4);
  });
});
