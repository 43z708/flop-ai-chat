// The gateway's last channel opening, read from FLOP's public explorer. Used only to show an early warning; it never blocks
// anything and says nothing when it cannot be trusted (see brokerWarning).
import { NETWORK } from './network';
import { READ_TIMEOUT_MS, timeoutSignal } from './timeout';

/**
 * Whether the warning is shown at all. OFF as shipped: the real answer of the explorer has not been observed yet (it answered 503
 * every time it was tried), so the shape this code expects is a guess. While it is off, no request is sent.
 * Turn it on (true) only after checking the explorer's real answers by hand: the steps are in docs/flop/endpoints.md,
 * "Explorer: the gateway's last channel opening". Tests switch it on with `enabled` (see loadBrokerRecord) or, in the browser,
 * with `globalThis.__FLOP_BROKER_WARNING__ = true`.
 */
// (typed as boolean so that code checking it is not flagged as dead while it is false)
export const BROKER_WARNING_ENABLED = false as boolean;

/** Whether the warning is on: the constant above, or the test switch on `globalThis` */
export const brokerWarningEnabled = (): boolean =>
  BROKER_WARNING_ENABLED || (globalThis as { __FLOP_BROKER_WARNING__?: unknown }).__FLOP_BROKER_WARNING__ === true;

/** FLOP's public explorer for the network this site uses. Change it together with the other endpoints when the network changes. */
export const EXPLORER_URL = NETWORK.explorer;

/**
 * The gateway's broker address: the `agent` of the on-chain compute channels that the gateway opens for its credits.
 * UNOFFICIAL value: it comes from an observation in FLOP's public issue tracker (https://github.com/flop-labs/network/issues/133,
 * 2026-11-11: this agent holds 97.3% of all channels), not from FLOP's documentation. When the network changes (devnet to
 * testnet) check it again against the new chain before relying on it (docs/flop/endpoints.md,
 * "Explorer: the gateway's last channel opening"). If the gateway starts using another address, the check against the latest
 * channels of every agent (see readBrokerLastOpened) keeps the warning silent.
 */
export const BROKER_ADDRESS = '5GsXb3TmNGixuEsbtixqHnqWr9UQJ2M8bkqBQWteNekgF98S';

/**
 * How long without a channel opening counts as "old" enough to warn about: 6 hours. Not measured well: the only sample is the
 * busy period of 2026-11-17 and 18 (about one opening per 77 s on average), and the longest quiet gap is not known, so the value
 * is set long on purpose. A wrong warning is worse than a late one (docs/flop/endpoints.md).
 */
export const BROKER_STALE_MS = 6 * 60 * 60 * 1000;

/** How many channels to ask for. The order of the list is not assumed: the newest `openedAt` of these is taken. */
const LIST_LIMIT = 20;

/** A cached good read is reused for this long, so the three places that show the warning cost one pair of requests */
const CACHE_MS = 60_000;

/**
 * What was read. `serverNow` is the explorer's own clock (the `Date` header) when the browser can see it, else this device's
 * clock; every age is measured with it, so a wrong device clock does not cause a wrong warning. `readAt` is this device's time.
 */
export type BrokerRecord =
  { openedAt: number; serverNow: number; readAt: number; othersRecent: boolean; seenInRecent: boolean } | 'unknown';

/** A date text without a time zone ("2026-11-22T12:00:00") is read in the device's zone by Date.parse, so it is not trusted */
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** Turn the `openedAt` field into epoch milliseconds, or undefined if it is not a plausible time. */
function toEpochMs(v: unknown, now: number): number | undefined {
  let ms: number | undefined;
  // A number (or numeric string) is epoch seconds or milliseconds; any other string is a date text such as ISO 8601 with a zone
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n === 'number' && Number.isFinite(n)) ms = n < 1e12 ? n * 1000 : n;
  else if (typeof v === 'string' && HAS_ZONE.test(v.trim())) ms = Date.parse(v);
  // Reject anything before 2024 or later than five minutes from now: it is not a channel opening time
  if (ms === undefined || Number.isNaN(ms) || ms < Date.UTC(2024, 0, 1) || ms > now + 5 * 60_000) return undefined;
  return ms;
}

/** The list inside an explorer answer, whatever the name of the field (the exact shape is not documented). */
function listOf(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return body as unknown[];
  if (typeof body !== 'object' || body === null) return undefined;
  for (const key of ['channels', 'data', 'items', 'results']) {
    const list = (body as Record<string, unknown>)[key];
    if (Array.isArray(list)) return list as unknown[];
  }
  return undefined;
}

interface Channel {
  openedAt: number;
  agent?: string;
}

/** The channels of an answer that have a readable time. undefined when the answer is not a list at all. */
function channelsOf(body: unknown, now: number): Channel[] | undefined {
  const list = listOf(body);
  if (!list) return undefined;
  const out: Channel[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const openedAt = toEpochMs(r.openedAt, now);
    if (openedAt !== undefined) out.push({ openedAt, agent: typeof r.agent === 'string' ? r.agent : undefined });
  }
  return out;
}

/** The explorer's own clock from the `Date` header, if the browser is allowed to see it and it is a plausible time */
function serverClock(res: Response, fallback: number): number {
  const ms = Date.parse(res.headers.get('date') ?? '');
  return Number.isNaN(ms) || Math.abs(ms - fallback) > 30 * 24 * 3_600_000 ? fallback : ms;
}

/**
 * The time of the gateway's most recent channel opening, with what is needed to trust it. Two requests, read together:
 *   GET /api/compute-channels?agent=<broker>&limit=20   the broker's own channels; the newest `openedAt` is taken (no order assumed)
 *   GET /api/compute-channels?limit=20                   the newest channels of every agent
 * The warning is held back (`othersRecent`, `seenInRecent`) when another address opened a channel recently or when the broker is
 * not among the newest channels at all: then the gateway may be using another address, and the old time proves nothing.
 * Unreadable (network, HTTP error, not JSON, no channel, a different shape, an implausible time) is 'unknown'.
 */
export async function readBrokerLastOpened(
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  signal?: AbortSignal,
  now: number = Date.now(),
): Promise<BrokerRecord> {
  try {
    const base = `${EXPLORER_URL}/api/compute-channels?`;
    const get = (params: Record<string, string>) =>
      fetchImpl(`${base}${new URLSearchParams({ ...params, limit: String(LIST_LIMIT) })}`, {
        cache: 'no-store',
        signal: timeoutSignal(READ_TIMEOUT_MS, signal),
      });
    const [own, latest] = await Promise.all([get({ agent: BROKER_ADDRESS }), get({})]);
    if (!own.ok || !latest.ok) return 'unknown';
    const serverNow = serverClock(own, now);
    const ownList = channelsOf(await own.json(), serverNow);
    const latestList = channelsOf(await latest.json(), serverNow);
    if (!ownList?.length || !latestList?.length) return 'unknown';
    // Only items that say which agent they belong to can be told apart: without it the check cannot be made, so say nothing
    if (latestList.some((c) => c.agent === undefined)) return 'unknown';
    const brokerTimes = [
      ...ownList.map((c) => c.openedAt),
      ...latestList.filter((c) => c.agent === BROKER_ADDRESS).map((c) => c.openedAt),
    ];
    const openedAt = Math.max(...brokerTimes);
    const newestOther = Math.max(0, ...latestList.filter((c) => c.agent !== BROKER_ADDRESS).map((c) => c.openedAt));
    return {
      openedAt,
      serverNow,
      readAt: now,
      othersRecent: serverNow - newestOther < BROKER_STALE_MS,
      seenInRecent: latestList.some((c) => c.agent === BROKER_ADDRESS),
    };
  } catch {
    return 'unknown';
  }
}

/** What to show: the last opening, how long ago (by the explorer's clock) and when it was read (this device's time). */
export interface BrokerWarning {
  openedAt: number;
  /** When the record was read (this device's time, for display) */
  readAt: number;
  /** How old the last opening was when it was read (milliseconds) */
  ageMs: number;
}

/**
 * Whether to warn. Only a readable record older than the threshold warns, and only when nothing contradicts it: another address
 * opening channels recently, the broker missing from the newest channels, or an answer seen in this browser after the opening.
 * Everything else (unreadable, no channel, a different shape, a recent opening) says nothing: not "fine", not "unknown".
 */
export function brokerWarning(
  record: BrokerRecord | undefined,
  answeredAt: number | null,
  thresholdMs: number = BROKER_STALE_MS,
): BrokerWarning | undefined {
  if (!record || record === 'unknown') return undefined;
  const ageMs = record.serverNow - record.openedAt;
  if (ageMs < thresholdMs) return undefined;
  if (record.othersRecent || !record.seenInRecent) return undefined;
  // The answer's time is this device's; move it onto the explorer's clock before comparing with the opening
  if (answeredAt !== null && answeredAt + (record.serverNow - record.readAt) > record.openedAt) return undefined;
  return { openedAt: record.openedAt, readAt: record.readAt, ageMs };
}

let cached: BrokerRecord | undefined;
let cachedAt = 0;
let inflight: Promise<BrokerRecord> | undefined;

/**
 * Read once and share: a good read is reused for a minute, and simultaneous callers share one pair of requests.
 * Sends nothing while the warning is off (BROKER_WARNING_ENABLED); `enabled` overrides that for tests.
 */
export function loadBrokerRecord(
  opts: { fetchImpl?: typeof fetch; now?: () => number; enabled?: boolean } = {},
): Promise<BrokerRecord> {
  if (!(opts.enabled ?? brokerWarningEnabled())) return Promise.resolve('unknown');
  const now = opts.now ?? Date.now;
  if (cached && cached !== 'unknown' && now() - cachedAt < CACHE_MS) return Promise.resolve(cached);
  inflight ??= readBrokerLastOpened(opts.fetchImpl, undefined, now())
    .then((record) => {
      cached = record;
      cachedAt = now();
      return record;
    })
    .finally(() => {
      inflight = undefined;
    });
  return inflight;
}

/** Forget what was read (tests) */
export function resetBrokerCache(): void {
  cached = undefined;
  cachedAt = 0;
  inflight = undefined;
}
