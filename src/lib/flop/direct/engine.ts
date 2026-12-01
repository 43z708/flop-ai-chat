// A direct chat with one listed miner: one channel opened with `force_open` and acked by the miner (force.ts), many
// turns, signed by this site's login key. docs/architecture.md, "Direct sessions with a chosen miner".
// - Loaded with dynamic import only when a direct chat starts (the SDK is about 1 MB gzip).
// - Nothing is stored: the spend journal and the session keys are in memory (journal.ts).
// - Every transaction goes through channelSigner (isLive, devnet genesis, the chosen miner, the confirmed caps).
// - The answer is returned as soon as the turn is verified; close() settles in the background and can take minutes.
import type * as SdkModule from '@flop-labs/sdk/browser';
import { DECIMALS, GENESIS } from '../chain';
import type { MetadataDef } from '../extension/inject';
import { SS58_PREFIX } from '../identity';
import { NETWORK } from '../network';
import type { Session } from '../session';
import { isLive } from '../session';
import { directCaps, worstCaseTurnGn, type DirectCaps } from './cost';
import { ForceChannel, type DirectStep } from './force';
export type { DirectStep } from './force';

export type { DirectCaps } from './cost';
import { JournalError, MemorySpendJournal, type AccountLock } from './journal';
import type { ListedMiner, ModelIdentity, ServedModel } from './miners';
import type { ChannelCall } from './policy';
import { channelSigner, type PayloadCodec, type SignerPayload } from './signer';

export const RPC_WSS_URL = NETWORK.rpcWss;
/**
 * Requested channel window. A stopgap for the miner worker's slow close, not a permanent value: lower it once the
 * worker closes faster (docs/architecture.md, "Channel lifetime and the close").
 */
export const WINDOW_SECONDS = 1200;
/**
 * Longest one turn may take. This much of the window is also kept for the close: a channel with less left takes no
 * more turns (force.ts servable). 300 s is above the slowest close measured (225 s, docs/architecture.md) and leaves
 * 900 s of the 1200 s window usable; pool.ts closes a channel before that.
 */
export const TURN_TIMEOUT_SECONDS = 300;
/**
 * SLA turn limit of a force open (the chain caps it at `maxSettlementTurns`). Every channel is a force open: the
 * miner's signed offers stay for its other customers (Omakase's request, 2026-11-24; docs/flop/direct-session.md).
 */
export const MAX_TURNS = 1024;

/** A tool call the model asked for (OpenAI-compatible; arguments are JSON text). */
export interface DirectToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface DirectMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /** assistant: the tools it called */
  tool_calls?: DirectToolCall[];
  /** tool: which call this result answers */
  tool_call_id?: string;
}

export interface DirectTurnResult {
  text: string;
  /** The tools the model called, rendered from the bytes the receipt commits to (SDK renderDirectChat) */
  toolCalls?: DirectToolCall[];
  channelId: string;
  finishReason?: string;
  promptTokens?: number;
  completionTokens?: number;
}

export interface DirectCloseReport {
  /** Escrow locked over the chat's life (planck); none of it comes back (miner 85%, validators and audit the rest). */
  debited: bigint;
  /** Transactions whose outcome is still unknown. */
  unresolved: number;
  /** Channels left open, to be refunded after their window ends. */
  orphaned: number;
  /** Each channel the chat opened, as the SDK left it ('orphaned' may still be settled later: settledOnChain). */
  channels: Array<{ id: string; state: string; turns: number; endBlock?: string }>;
}

export interface DirectChat {
  readonly miner: ListedMiner;
  /** The model this channel was opened for (the SDK refuses answers from any other) */
  readonly model: ServedModel;
  /** The escrow limits, computed from the chain's tariff. Shown to the user before the first turn. */
  readonly caps: DirectCaps;
  /** Escrow locked so far (planck); none of it comes back at settlement. */
  /** Turns answered on this chat's channels. */
  turns(): number;
  debited(): bigint;
  turn(
    messages: readonly DirectMessage[],
    o: {
      maxTokens: number;
      onText?: (delta: string) => void;
      /** Where the turn is (force.ts DirectStep), for the screen */
      onStep?: (step: DirectStep) => void;
      /** Tool definitions (OpenAI function tools); the model decides whether to call one (tool_choice auto) */
      tools?: readonly unknown[];
    },
  ): Promise<DirectTurnResult>;
  /** Settle the open channel cooperatively. Can take several minutes; the chat stays readable meanwhile. */
  close(): Promise<DirectCloseReport>;
  /** `section.method` of every transaction signed so far. */
  readonly signed: readonly string[];
}

type Sdk = typeof SdkModule;
type Api = Awaited<ReturnType<Sdk['connectFlopApi']>>;
type Envelope = Parameters<Sdk['computeChannel']['encodeChatTurnEnvelope']>[0];

let sdkPromise: Promise<Sdk> | undefined;

/** The SDK bundle uses Node's Buffer when it loads, so the polyfill is installed first. */
export function loadSdk(): Promise<Sdk> {
  sdkPromise ??= (async () => {
    const { Buffer } = await import('buffer');
    (globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
    return import('@flop-labs/sdk/browser');
  })();
  return sdkPromise;
}

const hexToBytes = (hex: string): Uint8Array => {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^(?:[0-9a-f]{2})*$/i.test(h)) throw new Error('not hex');
  return Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
};

const bytesToHex0x = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

interface Codec {
  toString(): string;
  toHex(): string;
  toJSON(): unknown;
}

/**
 * Decode a call into what policy.ts checks, using the chain's type registry. `channelId(miner, nonce)` is the id an
 * open creates for this agent. A call with trailing bytes is refused (the policy must see everything that is signed).
 */
export function codecFor(api: Api, channelId: (minerHex: string, nonce: bigint) => string): PayloadCodec {
  const accountHex = (value: unknown) => api.registry.createType('AccountId', value).toHex().toLowerCase();
  const field = (o: unknown, key: string): unknown =>
    o && typeof o === 'object' && key in o ? (o as Record<string, unknown>)[key] : undefined;
  return {
    decodeCall(method: string): ChannelCall {
      const call = api.registry.createType('Call', method);
      if (call.toHex().toLowerCase() !== method.toLowerCase()) throw new Error('the call does not decode exactly');
      const named = new Map<string, Codec>();
      call.meta.args.forEach((a, i) => {
        const v = call.args[i];
        if (v) named.set(a.name.toString(), v);
      });
      const out: ChannelCall = { section: call.section, method: call.method };
      const offer = named.get('offer')?.toJSON();
      const miner = named.get('miner')?.toString() ?? field(offer, 'miner');
      const nonce = named.get('nonce')?.toString() ?? field(offer, 'nonce');
      if (miner !== undefined) out.miner = accountHex(miner);
      if (out.miner && (typeof nonce === 'string' || typeof nonce === 'number')) {
        out.channel = channelId(out.miner, BigInt(nonce));
      }
      const target = named.get('channelId');
      if (target) out.channel = target.toHex().toLowerCase();
      const escrow = named.get('escrow');
      if (escrow) out.escrow = BigInt(escrow.toString());
      const additional = named.get('additional');
      if (additional) out.additional = BigInt(additional.toString());
      return out;
    },
    signingBytes(payload: SignerPayload): Uint8Array {
      return api.registry.createType('ExtrinsicPayload', payload, { version: payload.version }).toU8a({ method: true });
    },
  };
}

/** What a wallet needs to show this chain's calls by name (as polkadot.js apps offers it), or undefined for a site key. */
function walletPrepare(session: Session, api: Api): (() => Promise<void>) | undefined {
  const tx = session.tx;
  if (tx.mode !== 'wallet') return undefined;
  let done: Promise<void> | undefined;
  return () => {
    done ??= tx.ensureMetadata(api.runtimeVersion.specVersion.toNumber(), () => Promise.resolve(metadataDef(api)));
    done.catch(() => (done = undefined));
    return done;
  };
}

export function metadataDef(api: Api): MetadataDef {
  const calls = api.runtimeMetadata.asCallsOnly.toU8a();
  let bin = '';
  for (const b of calls) bin += String.fromCharCode(b);
  return {
    chain: api.runtimeChain.toString(),
    chainType: 'substrate',
    genesisHash: GENESIS,
    icon: 'substrate',
    ss58Format: SS58_PREFIX,
    specVersion: api.runtimeVersion.specVersion.toNumber(),
    tokenDecimals: DECIMALS,
    tokenSymbol: 'FLOP',
    types: {},
    metaCalls: btoa(bin),
  };
}

/**
 * Fast tries first: the SDK's connectFlopApi gives each one 10 s. The chain's metadata (about 1 MB) took 4 to 8.5 s on
 * 2026-11-23, and 10 to 16 s on 2026-11-24 when the devnet RPC was slow at large responses (the small requests still
 * answered in 0.2 s), so the SDK's fixed limit failed every try. Then one slow try is given SLOW_CONNECT_MS.
 */
export const CONNECT_TRIES = 2;
/** The slow try (the same connection as the SDK's, built here so it can be stopped) gets this limit. */
export const SLOW_CONNECT_MS = 50_000;

/** A connection on its way, and how to stop its provider (which otherwise keeps retrying on its own). */
export interface PendingConnection {
  ready: Promise<Api>;
  stop: () => Promise<void>;
}

/**
 * Wait up to `ms` for a connection. On the limit or a failure the provider is stopped, so nothing keeps retrying in
 * the background; a connection that arrives after the limit is closed at once.
 */
export async function connectSlow(open: () => PendingConnection, ms: number): Promise<Api> {
  let expired = false;
  const { ready, stop } = open();
  void ready.then(
    (api) => {
      if (expired) void api.disconnect().catch(() => undefined);
    },
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`RPC unreachable: no connection within ${String(ms / 1000)} s`));
        }, ms);
      }),
    ]);
  } catch (e) {
    expired = true;
    await stop().catch(() => undefined);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The SDK's connection (a WebSocket provider and ApiPromise, as in its connectFlopApi) without its fixed 10 s. */
async function openDevnet(): Promise<PendingConnection> {
  const { ApiPromise, WsProvider } = await import('@polkadot/api');
  const provider = new WsProvider(RPC_WSS_URL);
  return {
    ready: ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true }),
    stop: () => provider.disconnect(),
  };
}

/** Whether a WebSocket to `url` opens within `ms` (it sends nothing and is closed at once). */
export function socketOpens(url: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      resolve(false);
      return;
    }
    const done = (ok: boolean) => {
      clearTimeout(timer);
      ws.onopen = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Already closed
      }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    ws.onopen = () => done(true);
    ws.onerror = () => done(false);
    ws.onclose = () => done(false);
  });
}

/** How long the check before the slow try waits for the socket to open. */
const SOCKET_CHECK_MS = 5_000;

async function connectWithRetry(sdk: Sdk, onSlow?: () => void): Promise<Api> {
  let slow = false;
  let last: unknown;
  for (let i = 0; i < CONNECT_TRIES; i++) {
    try {
      return await sdk.connectFlopApi(RPC_WSS_URL);
    } catch (e) {
      last = e;
      if (e instanceof Error && e.message.includes('timed out')) slow = true;
    }
  }
  // A refused socket can also end in the SDK's time-out: wait longer only when a socket opens (the RPC is up but slow)
  if (!slow || !(await socketOpens(RPC_WSS_URL, SOCKET_CHECK_MS))) throw last;
  onSlow?.();
  const pending = await openDevnet();
  return connectSlow(() => pending, SLOW_CONNECT_MS);
}

/** What the chain's model registry says about a model (the tariff per token and its size). */
async function registryEntry(api: Api, modelHash: string): Promise<{ gflopsPerToken: bigint; paramsBillion: number }> {
  const query = api.query.modelRegistry?.models;
  if (!query) throw new Error('modelRegistry.models is missing');
  const entry = (await query(modelHash)).toJSON();
  if (!entry || typeof entry !== 'object') throw new Error('the model is not in the registry');
  const value = 'gflopsPerToken' in entry ? entry.gflopsPerToken : undefined;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('model has no gflopsPerToken');
  const size = 'paramsBillion' in entry ? Number(entry.paramsBillion) : 0;
  return { gflopsPerToken: BigInt(value), paramsBillion: Number.isFinite(size) && size > 0 ? size : 0 };
}

const hex64 = /^[0-9a-f]{64}$/;

/** The identity in a proof as sent (`model_identity`), with 0x hashes; undefined if any field is malformed. */
export function identityFromWire(value: unknown): ModelIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const w = value as Record<string, unknown>;
  const hash = (v: unknown) => (typeof v === 'string' && hex64.test(v) ? `0x${v}` : undefined);
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : undefined);
  const modelHash = hash(w.model_hash);
  const decodePolicyHash = hash(w.decode_policy_hash);
  const measuredRoot = hash(w.measured_root);
  const requestedSlug = str(w.requested_slug);
  const registryModel = str(w.registry_model);
  const registryVersion = str(w.registry_version);
  const backendModelName = str(w.backend_model_name);
  const precision = w.precision;
  if (
    !modelHash ||
    !decodePolicyHash ||
    !measuredRoot ||
    !requestedSlug ||
    !registryModel ||
    !registryVersion ||
    !backendModelName ||
    typeof precision !== 'number' ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 255
  )
    return undefined;
  return {
    requestedSlug,
    registryModel,
    registryVersion,
    modelHash,
    precision,
    decodePolicyHash,
    measuredRoot,
    backendModelName,
  };
}

const identityBytes = (m: ModelIdentity) => ({
  ...m,
  modelHash: hexToBytes(m.modelHash),
  decodePolicyHash: hexToBytes(m.decodePolicyHash),
  measuredRoot: hexToBytes(m.measuredRoot),
});

/** Longest wait for a miner's info proof (the SDK allows 25 s for the same request). */
export const INFO_PROOF_TIMEOUT_MS = 25_000;

/** Largest info proof read (the SDK caps the same response). */
export const MAX_INFO_PROOF_BYTES = 64 * 1024;

/**
 * The model `miner` serves now and the enclave key its channels are bound to: ask the listed endpoint for a fresh proof
 * (`POST /session/info-proof` with a random challenge; signs and pays nothing), check that it is intact and answers
 * this challenge for this chain and account, and read the model's registry entry.
 * Before it pays, force.ts checks the identity against the chain's registry and a fresh proof under this key naming
 * this miner. The channel's enclave key is then bound by the miner itself on chain (`force_ack`), and a fresh proof
 * under that key is checked before the first turn; the payee on chain is the listed miner's account, and every
 * answer's receipt is checked. A model or tariff that would raise the caps is refused beyond the ones on screen (pool.ts).
 */
export async function readServedModel(
  link: ChainLink,
  miner: ListedMiner,
  fetchImpl: typeof fetch = fetch.bind(globalThis),
): Promise<ServedModel> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const challengeHex = bytesToHex0x(challenge).slice(2);
  const res = await fetchImpl(`${miner.endpoint}/session/info-proof`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ challenge: challengeHex }),
    signal: AbortSignal.timeout(INFO_PROOF_TIMEOUT_MS),
  });
  if (res.status !== 200) throw new Error(`info proof: HTTP ${String(res.status)}`);
  const text = await res.text();
  if (text.length > MAX_INFO_PROOF_BYTES) throw new Error('info proof: too large');
  const proof: unknown = JSON.parse(text);
  const p = proof && typeof proof === 'object' ? (proof as Record<string, unknown>) : {};
  const identity = identityFromWire(p.model_identity);
  const enclave = typeof p.enclave_key === 'string' && hex64.test(p.enclave_key) ? p.enclave_key : undefined;
  if (!identity || !enclave) throw new Error('the miner sent no model identity');
  // The sr25519 verifier is WASM
  await link.sdk.computeChannel.ready();
  const verified = link.sdk.computeChannel.verifySessionInfoEvidence(
    { challenge: challengeHex, proof },
    {
      genesisHash: hexToBytes(GENESIS),
      account: hexToBytes(miner.publicKey),
      enclaveKey: hexToBytes(enclave),
      modelIdentity: identityBytes(identity),
    },
  );
  if (!verified) throw new Error("the miner's info proof does not verify");
  const enclaveKey = `0x${enclave.replace(/^0x/i, '').toLowerCase()}`;
  const [entry, pricePerGn] = await Promise.all([
    registryEntry(link.api, identity.modelHash),
    // The price a channel opened now would pin; force.ts checks the pinned one again after the ack
    link.sdk.computeChannel.readModelPricePerGn(link.api, hexToBytes(identity.modelHash)),
  ]);
  return { identity, enclaveKey, pricePerGn, ...entry };
}

/** The chain connection the page's direct chats share (pool.ts). Checked to be FLOP devnet. */
export interface ChainLink {
  sdk: Sdk;
  api: Api;
}

/** Free balance of `address` (planck), read from the chain. */
export async function freeBalanceOf(link: ChainLink, address: string): Promise<bigint> {
  const raw = (await link.api.query.system?.account?.(address)) as
    { data?: { free?: { toString(): string } } } | undefined;
  const free = raw?.data?.free;
  if (free === undefined) throw new Error('the balance could not be read');
  return BigInt(free.toString());
}

/**
 * Load the SDK and connect to devnet (signs nothing). The caller disconnects with `link.api.disconnect()`. `onSlow` is
 * called when the RPC is slow and the longer wait begins (the screen says so).
 */
export async function connectChain(onSlow?: () => void): Promise<ChainLink> {
  const sdk = await loadSdk();
  const api = await connectWithRetry(sdk, onSlow);
  if (api.genesisHash.toHex().toLowerCase() !== GENESIS) {
    await api.disconnect();
    throw new Error(`not FLOP ${NETWORK.id}`);
  }
  return { sdk, api };
}

const constOf = (link: ChainLink, pallet: string, name: string): bigint => {
  const v = (link.api.consts as Record<string, Record<string, { toString(): string } | undefined> | undefined>)[
    pallet
  ]?.[name];
  if (v === undefined) throw new Error(`the chain has no ${pallet}.${name}`);
  return BigInt(v.toString());
};

/**
 * The tariff of one turn on `miner` serving `model`, and the escrow caps that follow from it and from the chain's
 * floor for a force open (cost.ts).
 */
export function tariffFor(link: ChainLink, miner: ListedMiner, model: ServedModel, maxTokens: number) {
  const basePerTurn = constOf(link, 'computeChannel', 'basePerTurn');
  const perToken = model.gflopsPerToken;
  const caps = directCaps({
    basePerTurn,
    pricePerGn: model.pricePerGn,
    gflopsPerToken: perToken,
    contextTokens: miner.contextTokens,
    maxTokens,
    forceFloorPlanck: constOf(link, 'computeChannel', 'minForceOpenEscrowForFailedAck'),
  });
  return { basePerTurn, perToken, caps };
}

/** Free capacity of each miner (SDK readMinerCapacity). A miner that cannot be read is left out. */
export async function readCapacities(link: ChainLink, miners: readonly ListedMiner[]) {
  const out = new Map<string, { cap: bigint; rate: bigint; free: bigint; fits: boolean; reason?: string }>();
  await Promise.all(
    miners.map(async (m) => {
      try {
        const c = await link.sdk.computeChannel.readMinerCapacity(link.api, m.address);
        if (c)
          out.set(m.id, {
            cap: c.cap,
            rate: c.rate,
            free: c.free,
            fits: c.fits,
            ...(c.reason ? { reason: c.reason } : {}),
          });
      } catch {
        // Unreadable: routing treats the miner as unreachable
      }
    }),
  );
  return out;
}

/**
 * Whether a channel the SDK gave up on was settled after all (true), is still settling (false) or will not settle
 * cooperatively (undefined): the SDK stops waiting after `turnTimeoutSeconds`, but
 * the miner's settlement can land later (Settled right after the SDK reported "unknown").
 * A channel closed before its last block can only have been settled (a timeout refund needs the window to pass).
 */
export async function settledOnChain(
  link: ChainLink,
  channelId: string,
  endBlock?: string,
): Promise<boolean | undefined> {
  const raw = (await link.api.query.computeChannel?.channels?.(channelId)) as
    { isSome: boolean; unwrap(): { state: { type: string } } } | undefined;
  if (!raw?.isSome || endBlock === undefined) return undefined;
  const head = (await link.api.rpc.chain.getHeader()).number.toBigInt();
  const state = raw.unwrap().state.type;
  // Past its last block an open channel can only end by the timeout refund: stop waiting
  if (state === 'Open' || state === 'Settling') return head <= BigInt(endBlock) ? false : undefined;
  return state === 'Closed' && head <= BigInt(endBlock) ? true : undefined;
}

/** Check the miner and the model, and get ready on the shared connection. Buys nothing until the first turn. */
export async function openDirectChat(o: {
  link: ChainLink;
  session: Session;
  miner: ListedMiner;
  /** The model the miner serves now (readServedModel, read just before) */
  model: ServedModel;
  /** Output tokens per turn; the caps are computed for it. */
  maxTokens: number;
  /** Escrow already locked by earlier channels on this page; the page budget is shared (caps.budgetPlanck). */
  spentBefore?: bigint;
  /** The page's hold on the account's spend lock, shared by its channels (journal.ts). */
  lock?: AccountLock;
}): Promise<DirectChat> {
  const { session, miner, link } = o;
  if (!isLive(session)) throw new Error('log in first');
  const { sdk, api } = link;
  const cc = sdk.computeChannel;
  {
    const genesis = hexToBytes(GENESIS);
    const { perToken, caps } = tariffFor(link, miner, o.model, o.maxTokens);
    const left = caps.budgetPlanck - (o.spentBefore ?? 0n);
    if (left < caps.maxChannelPlanck)
      throw new JournalError('BUDGET_EXCEEDED', "this page's direct-payment budget is used up");
    const { account, signed } = channelSigner({
      address: session.address,
      accountId: bytesToHex0x(session.publicKey).toLowerCase(),
      tx: session.tx,
      prepare: walletPrepare(session, api),
      live: () => isLive(session),
      codec: codecFor(api, (minerHex, nonce) =>
        bytesToHex0x(cc.channelIdV1(genesis, session.publicKey, hexToBytes(minerHex), nonce)),
      ),
      limits: {
        miner: miner.publicKey,
        maxChannel: caps.maxChannelPlanck,
        budget: left,
      },
    });
    const m = o.model.identity;
    const identity = identityBytes(m);
    const journal = new MemorySpendJournal(GENESIS, session.address, o.lock);
    let debited = 0n;
    let answered = 0;
    const cost = (envelope: Envelope) =>
      worstCaseTurnGn({
        gflopsPerToken: perToken,
        contextTokens: miner.contextTokens,
        envelopeBytes: cc.encodeChatTurnEnvelope(envelope).length,
        maxTokens: envelope.max_tokens ?? 0,
      });
    const long = await ForceChannel.open({
      sdk,
      api,
      submitter: new cc.FlopChainSubmitter(api, account, true),
      journal,
      miner: miner.address,
      minerKey: hexToBytes(miner.publicKey),
      payerKey: session.publicKey,
      endpoint: miner.endpoint,
      modelIdentity: identity,
      // Before paying, the miner must prove this key (the one in the proof just read) names it
      enclaveKey: hexToBytes(o.model.enclaveKey),
      escrow: caps.maxChannelPlanck,
      maxTurns: MAX_TURNS,
      windowSeconds: WINDOW_SECONDS,
      turnTimeoutSeconds: TURN_TIMEOUT_SECONDS,
      pricePerGn: o.model.pricePerGn,
      worstCaseTurnGn: cost,
    });
    let closing: Promise<DirectCloseReport> | undefined;
    return {
      miner,
      model: o.model,
      caps,
      signed,
      debited() {
        try {
          debited = BigInt(journal.state().debited);
        } catch {
          // Released after the close: the last value read stands
        }
        return debited;
      },
      turns: () => answered,
      async turn(messages, t) {
        if (closing) throw new Error('this direct chat is closing');
        // The turn is signed with the channel's session key, not the login key, so the login is checked here too.
        if (!isLive(session)) throw new Error('the login has ended');
        const envelope: Envelope = {
          // v2: the miner renders the messages with the model's chat template (the CLI's direct lane does the same).
          // With v1 the model continued raw text and repeated itself (docs/flop/direct-session.md).
          version: cc.STRUCTURED_CHAT_TURN_VERSION,
          model: m.requestedSlug,
          messages: messages.map((x) => ({
            role: x.role,
            content: x.content,
            ...(x.tool_calls?.length ? { tool_calls: x.tool_calls } : {}),
            ...(x.tool_call_id ? { tool_call_id: x.tool_call_id } : {}),
          })),
          max_tokens: t.maxTokens,
          ...(t.tools?.length ? { tools: [...t.tools], tool_choice: 'auto' } : {}),
        };
        const r = await long.turn(envelope, {
          requestId: crypto.randomUUID(),
          ...(t.onText ? { onText: t.onText } : {}),
          ...(t.onStep ? { onStep: t.onStep } : {}),
        });
        answered += 1;
        const receipt = r.receipt;
        const rendered = cc.renderDirectChat(receipt, envelope);
        return {
          text: rendered.content,
          ...(rendered.tool_calls.length > 0 ? { toolCalls: rendered.tool_calls } : {}),
          channelId: r.channelId,
          ...(receipt.finishReason !== undefined ? { finishReason: receipt.finishReason } : {}),
          ...(receipt.promptTokens !== undefined ? { promptTokens: Number(receipt.promptTokens) } : {}),
          ...(receipt.completionTokens !== undefined ? { completionTokens: Number(receipt.completionTokens) } : {}),
        };
      },
      close() {
        closing ??= (async () => {
          try {
            const report = await long.close();
            return {
              debited: report.debited,
              unresolved: report.unresolved.length,
              orphaned: report.channels.filter((c) => c.state === 'orphaned').length,
              channels: report.channels.map((c) => ({
                id: c.channel,
                state: c.state,
                turns: c.turns,
                ...(c.endBlock !== undefined ? { endBlock: c.endBlock } : {}),
              })),
            };
          } finally {
            // The last spend, read while the journal is still held (the page budget adds it)
            try {
              debited = BigInt(journal.state().debited);
            } catch {
              // Never acquired: nothing was spent
            }
            await journal.release();
          }
        })();
        return closing;
      },
    };
  }
}
