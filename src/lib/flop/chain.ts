// The active FLOP network's chain (balance reads) and faucet (network.ts). Spec: docs/flop/endpoints.md.
// The balance is read from System.Account at the finalized block (@polkadot/api is not used), over HTTP JSON-RPC or,
// where the HTTP endpoint has no CORS (testnet), over the WebSocket (network.ts chainReads; ws-rpc.ts).
import { blake2b } from '@noble/hashes/blake2.js';
import { abortable, abortableSleep } from './abort';
import { ss58Decode } from './identity';
import { NETWORK } from './network';
import { createWsRpc, type SocketFactory } from './ws-rpc';
import { isTimeoutError, READ_TIMEOUT_MS, timeoutSignal, WRITE_TIMEOUT_MS } from './timeout';

export const RPC_HTTP_URL = NETWORK.rpcHttp;
export const FAUCET_URL = NETWORK.faucet;
export const DECIMALS = 18;
export const ONE_FLOP = 10n ** BigInt(DECIMALS);
/** Genesis hash of the active network (faucet /chain and gateway /health; network.ts) */
export const GENESIS = NETWORK.genesis;

// twox128("System") ++ twox128("Account")
const SYSTEM_ACCOUNT_PREFIX = '26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9';

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Storage key of System.Account (Blake2_128Concat) */
export function accountStorageKey(publicKey: Uint8Array): string {
  return '0x' + SYSTEM_ACCOUNT_PREFIX + toHex(blake2b(publicKey, { dkLen: 16 })) + toHex(publicKey);
}

/** The free field of AccountInfo { nonce, consumers, providers, sufficients: u32, data: { free: u128, ... } } */
export function decodeFreeBalance(storageHex: string | null): bigint {
  if (!storageHex) return 0n;
  const hex = storageHex.replace(/^0x/, '');
  if (hex.length < 64) throw new Error('short AccountInfo');
  let free = 0n;
  for (let i = 15; i >= 0; i--) free = (free << 8n) | BigInt(parseInt(hex.slice(32 + i * 2, 34 + i * 2), 16));
  return free;
}

export function formatFlop(planck: bigint, fractionDigits = 2): string {
  const whole = planck / ONE_FLOP;
  const frac = ((planck % ONE_FLOP) * 10n ** BigInt(fractionDigits)) / ONE_FLOP;
  return fractionDigits === 0 ? whole.toString() : `${whole}.${frac.toString().padStart(fractionDigits, '0')}`;
}

export function createChain(
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  rpcUrl = RPC_HTTP_URL,
  // The WebSocket for chain reads (network.ts chainReads); null reads over HTTP (unit tests with a fetch mock)
  ws: { url: string; open?: SocketFactory } | null = NETWORK.chainReads === 'ws' ? { url: NETWORK.rpcWss } : null,
) {
  let id = 0;
  const wsRpc = ws ? createWsRpc(ws.url, ws.open) : undefined;
  async function rpc<T>(method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
    if (wsRpc) return wsRpc.call<T>(method, params, timeoutSignal(READ_TIMEOUT_MS, signal));
    const res = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      // A JSON-RPC read, so the same limit as the other reads. The RPC sometimes answers 503 or not at all; callers retry or show an error.
      signal: timeoutSignal(READ_TIMEOUT_MS, signal),
    });
    if (!res.ok) throw new Error(`rpc HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { message?: string } };
    if (body.error) throw new Error(`rpc ${method}: ${body.error.message ?? 'error'}`);
    return body.result as T;
  }

  let networkChecked: Promise<void> | undefined;
  /** Whether the endpoint is the active network (verified by genesis. AGENTS.md Critical rule 6) */
  function ensureNetwork(): Promise<void> {
    networkChecked ??= rpc<string>('chain_getBlockHash', [0]).then((g) => {
      if (g !== GENESIS) throw new Error(`not FLOP ${NETWORK.id}`);
    });
    networkChecked.catch(() => (networkChecked = undefined));
    return networkChecked;
  }

  /** Free balance at the finalized block (planck) */
  async function freeBalance(address: string, signal?: AbortSignal): Promise<bigint> {
    // The network check is shared by every caller, so the check itself has only the time limit (TimeoutError). Each caller's wait
    // for it ends with its own signal's reason (AbortError by default), and the shared check keeps running for the others.
    await abortable(ensureNetwork(), signal);
    const head = await rpc<string>('chain_getFinalizedHead', [], signal);
    const value = await rpc<string | null>('state_getStorage', [accountStorageKey(ss58Decode(address)), head], signal);
    return decodeFreeBalance(value);
  }

  return { freeBalance };
}

let faucetChecked: Promise<boolean> | undefined;
/** Whether the faucet's GET /chain names the active network and its genesis. Remembered once true */
export function faucetIsOurNetwork(fetchImpl: typeof fetch = fetch.bind(globalThis)): Promise<boolean> {
  // The result is cached and shared, so this call has only the time limit (READ_TIMEOUT_MS). A timeout is a failure (false), not cached.
  faucetChecked ??= fetchImpl(`${FAUCET_URL}/chain`, { signal: timeoutSignal(READ_TIMEOUT_MS) })
    .then((r): Promise<{ network?: string; genesisHash?: string }> => (r.ok ? r.json() : Promise.resolve({})))
    .then((c) => c.network === NETWORK.id && c.genesisHash === GENESIS)
    .catch(() => false);
  void faucetChecked.then((ok) => {
    if (!ok) faucetChecked = undefined;
  });
  return faucetChecked;
}

/**
 * The faucet's refusal response (flop.network/llms.txt, "Limits and back-off").
 * - reason: a stable code. action: retry_later (wait, then repeat the request) / fix_request (fix the request) / report_to_operator (a problem on the FLOP side).
 * - message is a human-readable sentence written by the faucet (external data; render with textContent).
 * Limit values (daily count, wait time, amount) change with FLOP's settings. Do not hard-code them in code or UI text (docs/flop/endpoints.md)
 */
export type FaucetResult =
  { ok: true } | { ok: false; reason: string; message: string; action?: string; retryAfterSeconds?: number };

/** Signs the claim text with the receiving account's key (Session.signer.sign: the site key, or the wallet's signRaw) */
export type ClaimSigner = (message: Uint8Array) => Promise<Uint8Array>;

/** The testnet faucet's agent-claim route (flop.network/llms.txt, "Get Testnet FLOP", checked 2026-11-26) */
export const AGENT_CLAIM_PATH = '/v1/testnet/agent-claims';

/**
 * The exact UTF-8 text the receiving account signs for a testnet agent claim: `flop-faucet-agent/v1|<genesis>|<address>|<nonce>`
 * (llms.txt, "Get Testnet FLOP"; SDK 0.12.0 `d10AgentClaimMessage`). The genesis pins the network, the address the
 * account, and the nonce (a canonical decimal of up to 19 digits) makes a repeat of the same claim pay once.
 */
export function agentClaimMessage(address: string, nonce: string, genesis: string = GENESIS): string {
  if (!/^(0|[1-9][0-9]{0,18})$/.test(nonce)) throw new Error('nonce must be a canonical decimal of 1-19 digits');
  return ['flop-faucet-agent/v1', genesis, address, nonce].join('|');
}

/** The faucet request: `POST /fund` with the address (devnet), or a signed agent claim (testnet; network.ts faucetClaim) */
async function faucetRequest(
  address: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
  sign: ClaimSigner | undefined,
): Promise<Response | FaucetResult> {
  const post = (path: string, body: unknown) =>
    fetchImpl(`${FAUCET_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // Do not wait forever when no response comes (whether it arrived is checked afterwards by reading the balance)
      signal: timeoutSignal(WRITE_TIMEOUT_MS, signal),
    });
  if (NETWORK.faucetClaim === 'fund') return post('/fund', { address });
  if (!sign) return { ok: false, reason: 'sign_required', message: '' };
  // A new claim per press. The faucet pays one claim per account in its window, so a fresh nonce cannot pay twice
  const nonce = String(Date.now());
  let signature: Uint8Array;
  try {
    signature = await sign(new TextEncoder().encode(agentClaimMessage(address, nonce)));
  } catch {
    // Declined in the wallet, or the login ended: nothing was sent
    return { ok: false, reason: 'sign_declined', message: '' };
  }
  return post(AGENT_CLAIM_PATH, { address, nonce, signature: '0x' + toHex(signature) });
}

/**
 * Ask the faucet for funds (call only when the user presses the button). On testnet the claim is signed by the receiving
 * account (`sign`); on devnet `sign` is not used.
 */
export async function requestFaucet(
  address: string,
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  signal?: AbortSignal,
  sign?: ClaimSigner,
): Promise<FaucetResult> {
  // The faucet's hostname is not proof of its network. Before asking, check that the faucet itself names the active network (AGENTS.md Critical rule 6)
  if (!(await faucetIsOurNetwork(fetchImpl))) return { ok: false, reason: 'chain_mismatch', message: '' };
  const res = await faucetRequest(address, fetchImpl, signal, sign);
  if (!(res instanceof Response)) return res;
  if (res.ok) return { ok: true };
  const body = (await res.json().catch(() => ({}))) as {
    error?: unknown;
    reason?: unknown;
    action?: unknown;
    retryAfterSeconds?: unknown;
  };
  const header = Number(res.headers.get('retry-after'));
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const ra =
    typeof body.retryAfterSeconds === 'number' && body.retryAfterSeconds > 0 ? body.retryAfterSeconds : undefined;
  return {
    ok: false,
    reason: str(body.reason, 80) ?? `http_${res.status}`,
    message: str(body.error, 300) ?? '',
    action: str(body.action, 40),
    retryAfterSeconds: ra ?? (Number.isFinite(header) && header > 0 ? header : undefined),
  };
}

/**
 * Result of fundAndWait.
 * wait: cannot receive now because of a limit (retry_later). refused: the request must be fixed (fix_request).
 * operator: a problem on the FLOP side (report_to_operator). failed: no response, or the shape is unknown
 */
export type FundOutcome =
  /** The claim's signature was declined in the wallet (or the login ended): nothing was sent */
  | 'declined'
  | 'arrived'
  | 'enough'
  | 'wait'
  | 'refused'
  | 'operator'
  | 'failed'
  | 'slow'
  | 'cancelled'
  /** The first balance read failed, so the faucet was not asked. This is not a faucet failure */
  | 'unreadable'
  /** The faucet did not answer in time and no balance change was seen while waiting. It may still have sent the funds */
  | 'noanswer';

/** Classify a refusal response into a result. For the old shape without action, decide by the wait time or reason */
export function refusalOutcome(
  r: Extract<FaucetResult, { ok: false }>,
): 'wait' | 'refused' | 'operator' | 'failed' | 'declined' {
  if (r.reason === 'sign_declined') return 'declined';
  if (r.action === 'retry_later') return 'wait';
  if (r.action === 'fix_request') return 'refused';
  if (r.action === 'report_to_operator') return 'operator';
  if (r.retryAfterSeconds || /cooldown|limit|cap|rate/i.test(r.reason)) return 'wait';
  return 'failed';
}

/** The faucet's current settings (GET /limits). FLOP changes the values, so the UI reads them from here */
export interface FaucetLimits {
  /** Expected to accept requests when open */
  status?: string;
  /** Amount (FLOP) one request gives (devnet: the anonymous grant; testnet: the agent grant) */
  grantFlop?: number;
  /** Testnet: the next grant needs a finalized spend of the last one (`faucet.agent.rolloverRequiresSpend`) */
  needsSpend?: boolean;
  /** Whether the value is stale (updates on the FLOP side have stopped) */
  stale?: boolean;
  at: number;
}

/** Read the faucet's settings. undefined if unreadable (does not block pressing the button) */
export async function faucetLimits(
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  timeoutMs = READ_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<FaucetLimits | undefined> {
  try {
    const res = await fetchImpl(`${FAUCET_URL}/limits`, {
      cache: 'no-store',
      signal: timeoutSignal(timeoutMs, signal),
    });
    if (!res.ok) return undefined;
    const b = (await res.json()) as {
      network?: unknown;
      stale?: unknown;
      faucet?: {
        status?: unknown;
        anonymous?: { grantFlop?: unknown };
        agent?: { grantFlop?: unknown; rolloverRequiresSpend?: unknown };
      };
    };
    if (b.network !== NETWORK.id) return undefined;
    // The lane this site uses: signed agent claims on testnet, the anonymous /fund on devnet
    const lane = NETWORK.faucetClaim === 'agent-claim' ? b.faucet?.agent : b.faucet?.anonymous;
    const g = Number(lane?.grantFlop);
    return {
      status: typeof b.faucet?.status === 'string' ? b.faucet.status.slice(0, 40) : undefined,
      grantFlop: Number.isFinite(g) && g > 0 ? g : undefined,
      needsSpend: NETWORK.faucetClaim === 'agent-claim' && b.faucet?.agent?.rolloverRequiresSpend === true,
      stale: b.stale === true,
      at: Date.now(),
    };
  } catch {
    // If /limits is unreadable or has a different shape, show neither the amount nor the state (the faucet itself can still be pressed)
    return undefined;
  }
}

/**
 * Ask the faucet and wait until the balance increases at a finalized block. Call only when the user presses the button (AGENTS.md Critical rule 4).
 * Shared by the top page, the account menu and the chat.
 */
export async function fundAndWait(
  chain: { freeBalance: (address: string, signal?: AbortSignal) => Promise<bigint> },
  address: string,
  opts: {
    /** Do not call the faucet if the balance is at least this (if omitted, always call) */
    skipIfAtLeast?: bigint;
    onPhase?: (phase: 'requesting' | 'waiting') => void;
    onBalance?: (balance: bigint) => void;
    /** Stop waiting when this returns false (on logout or when leaving the screen) */
    live?: () => boolean;
    /** Stops the waiting at once (the screen went away). The result is 'cancelled'. */
    signal?: AbortSignal;
    tries?: number;
    intervalMs?: number;
    faucet?: (
      address: string,
      fetchImpl?: typeof fetch,
      signal?: AbortSignal,
      sign?: ClaimSigner,
    ) => Promise<FaucetResult>;
    /** Signs the testnet claim with the receiving account's key (Session.signer.sign) */
    sign?: ClaimSigner;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ outcome: FundOutcome; balance?: bigint; refusal?: Extract<FaucetResult, { ok: false }> }> {
  const live = opts.live ?? (() => true);
  const { signal } = opts;
  const sleep = opts.sleep ?? ((ms: number) => abortableSleep(ms, signal));
  try {
    opts.onPhase?.('requesting');
    let before: bigint;
    try {
      before = await chain.freeBalance(address, signal);
    } catch {
      // The RPC failed before the faucet was asked: say the balance is unreadable, not that the faucet failed
      return { outcome: signal?.aborted ? 'cancelled' : 'unreadable' };
    }
    opts.onBalance?.(before);
    if (opts.skipIfAtLeast !== undefined && before >= opts.skipIfAtLeast) return { outcome: 'enough', balance: before };
    if (!live()) return { outcome: 'cancelled' };
    // A faucet that does not answer in time may still have sent the funds, so a timeout goes on to the waiting loop below
    // (the balance decides) instead of ending as a failure
    let noAnswer = false;
    try {
      const r = await (opts.faucet ?? requestFaucet)(address, undefined, signal, opts.sign);
      if (!r.ok) return { outcome: refusalOutcome(r), balance: before, refusal: r };
    } catch (e) {
      if (!isTimeoutError(e)) throw e;
      noAnswer = true;
    }
    // 'waiting' says the request was accepted, which is not known after a timeout
    if (!noAnswer) opts.onPhase?.('waiting');
    const target = opts.skipIfAtLeast;
    for (let i = 0; i < (opts.tries ?? 24); i++) {
      await sleep(opts.intervalMs ?? 5000);
      if (!live()) return { outcome: 'cancelled' };
      // A failed read is retried on the next round (the RPC sometimes returns 503 transiently)
      const now = await chain.freeBalance(address, signal).catch(() => undefined);
      if (now === undefined) continue;
      opts.onBalance?.(now);
      if (target !== undefined ? now >= target : now > before) return { outcome: 'arrived', balance: now };
    }
    return { outcome: noAnswer ? 'noanswer' : 'slow' };
  } catch {
    // A stop from the caller is not a failure. Any other error becomes 'failed' without a reason (the screen shows a fixed text)
    return { outcome: signal?.aborted ? 'cancelled' : 'failed' };
  }
}
