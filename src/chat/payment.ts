// The payment source (payment rail) for inference. The chat UI draws itself from only the types in this file.
// - Now (devnet): 'allowance' = FLOP gateway credits (src/chat/allowance.ts).
//   Free credits received by enroll; the wallet balance is not spent. The on-chain payer is the gateway (docs/flop/payment-paths.md).
// - 'wallet' = a direct session with a listed miner, paid from the $FLOP in the user's account (src/chat/wallet.ts).
//   The UI always shows both and renders an unusable one as not pressable (PAYMENT_METHODS in src/chat/rails.ts).
import type { ChatMessage } from './store';
import type { ToolTrace } from './tools';
import type { ChatTurn } from '../lib/flop/gateway';
import type { DepositView, Settlement } from './wallet';
import type { MinerChoice, MinerLoad } from '../lib/flop/direct/route';

export type PaymentSource = 'allowance' | 'wallet';

export interface Budget {
  source: PaymentSource;
  /** Model used for inference. Unknown before receiving */
  model?: string;
  /**
   * Remaining usable amount (FLOP). allowance: the remaining credits. wallet: the wallet balance.
   * A number for display (may be rounded). Not used for payment calculations. For wallet payment, the raw value (planck bigint) is kept separately
   */
  remainingFlop?: number;
  /** When remainingFlop was last read successfully (epoch ms); undefined when the last read failed */
  remainingAt?: number;
  /** Amount at the time of receiving (FLOP). Only when known */
  initialFlop?: number;
  /** Deadline (epoch ms). undefined for a payment source with no deadline */
  expiresAt?: number;
  /** Send limit (absent for some payment sources) */
  rate?: { max: number; windowMs: number };
  /** Upper limit paid per inference (FLOP). For wallet payment, shown before signing (OpenAPI max_cost_flop) */
  perRequestCapFlop?: number;
  /** Whether the model is in the latest /v1/models. If false, no miner is currently running that model */
  listed?: boolean;
  /** Received with tools, but the list shows the model does not support tools, so tools are not sent */
  toolsDropped?: boolean;
  /** wallet: the miner paid directly and the state of the settlement */
  direct?: { minerId?: string; settlement: Settlement };
}

/**
 * State of one preparation step. The UI shows the state, button and error per step.
 * todo: not yet (show the button). busy: checking or in progress (busyKey is the message). done: finished. error: failed (errorKey is the message).
 */
export interface Step {
  status: 'todo' | 'busy' | 'done' | 'error';
  busyKey?: string;
  errorKey?: string;
  /** If false, pressing again now would not go through */
  retryable?: boolean;
  /** Time of the last attempt (epoch ms). Shows when it was tried after a failure caused by the FLOP side */
  at?: number;
  /** Extra text added to the failure message (wait time, text written by the faucet, etc.; an i18n key and the values to insert) */
  details?: Array<{ key: string; vars?: Record<string, string> }>;
}

/**
 * Payment preparation. Shown per step (to distinguish "the faucet works but credits cannot be received").
 * - funds: the address balance (allowance: the condition for receiving, not spent. wallet: used for payment)
 * - claim: receive the credits (allowance only; absent for wallet)
 */
export interface Setup {
  funds: Step & {
    balanceFlop?: number;
    minFlop: number;
  };
  claim?: Step & {
    /**
     * Set after an enroll whose outcome is unknown (time-out, dropped connection): the next attempt must use this chat type,
     * because the first one may already have been applied. Memory only; a reload clears it.
     */
    lockedMode?: ChatMode;
  };
  /**
   * wallet only: connect to the chosen miner (checks its identity, reads the tariff; signs nothing), then the user
   * confirms the caps with claim(). caps is set once connected
   */
  direct?: Step & {
    minerId: string;
    caps?: { maxChannelPlanck: bigint; budgetPlanck: bigint };
  };
}

/** Result of one inference. A report from the gateway (or a future session) */
export interface Spend {
  costFlop?: number;
  /** reported: the amount the gateway reported in the response. quota-diff: the difference in remaining credits (a guide). settled: the amount settled on chain (used for wallet payment) */
  costSource?: 'reported' | 'quota-diff' | 'settled';
  /** ID for matching against the receipt record */
  requestId?: string;
  promptTokens?: number;
  completionTokens?: number;
  miner?: string;
}

/** Read state of the wallet balance. Even on error, the previously read flop is kept */
export interface WalletBalance {
  flop?: number;
  status: 'loading' | 'ok' | 'error';
  /** Time of the last successful read (epoch ms) */
  at?: number;
}

export type RailState =
  | { status: 'loading' }
  | ({ status: 'setup' } & Setup)
  | { status: 'ready' }
  /**
   * This key can no longer use it (devnet credits are once per address and are not renewed).
   * Insufficient wallet balance is not "ended"; it is expressed as the setup funds step (recoverable by the faucet or a deposit)
   */
  | { status: 'ended'; reason: 'expired' | 'exhausted' | 'revoked' };

/**
 * How one message is sent. simple: no tools. tools: the tool definitions go with it and the model decides whether to call
 * one (tools/). The user's switch under the input picks it per message (chat/prefs.ts).
 */
export type ChatMode = 'simple' | 'tools';

export interface SendResult {
  text: string;
  finishReason?: string;
  spend: Spend;
  /** Record of the tools used, when with tools */
  tools?: ToolTrace[];
}

export interface SendFailure {
  /** i18n key of the message shown on screen */
  key: string;
  retryAfterSeconds?: number;
  /** On the FLOP side, no miner can respond for this model (credits were not spent) */
  modelDown?: boolean;
  /** The failure came from FLOP's side (the gateway refused, no miner answered, or it timed out): shown as "recent" in the bar */
  fromFlop?: boolean;
  /** The gateway's refusal: a plain reason for known kinds, and its own code and message (external text) for the details */
  refusal?: { reasonKey?: string; status: number; code: string; message: string };
  /** The per-minute send limit (429), not a failure */
  rateLimited?: boolean;
}

export interface PaymentRail {
  state: RailState;
  /** Always present once loading finishes (remaining is 0 before receiving and after ending). The UI draws the meter from this */
  budget?: Budget;
  /** Wallet balance. For allowance, it is the condition for receiving credits and is not spent by inference. Re-read periodically */
  wallet?: WalletBalance & { refresh: () => void };
  /** Output limit and input limit (tokens; per_request_limits in /v1/models) */
  limits?: {
    maxTokens: number;
    promptTokens: number;
    /**
     * Whether a message can be sent with tools (the user's switch decides per message; the model decides whether to
     * call one). 'model': the model does not support tools. 'key': these credits were received without tools
     */
    tools: { available: true } | { available: false; reason: 'model' | 'key' };
  };
  /** wallet: nothing can be sent now although the method is ready (no deposit is held: the miner dialog first) */
  locked?: boolean;
  /** wallet: the deposit with a miner while one is being made, open or settling (the floating button) */
  deposit?: DepositView;
  /** wallet: which miner the next channel goes to ('auto' or a listed miner), and every listed miner's seats */
  route?: {
    choice: MinerChoice;
    choose(c: MinerChoice): void;
    loads: ReadonlyMap<string, MinerLoad>;
    /** The miner of the open channel */
    activeMinerId?: string;
    /** The model each listed miner serves, as last read from its signed proof (absent: not read yet or unreachable) */
    models: Readonly<Record<string, string>>;
    /** Once connected: the most one channel and this page may lock (planck), shown above the input */
    caps?: { channelPlanck: bigint; budgetPlanck: bigint };
    /** Deposit with this miner and send the test message (the miner dialog) */
    begin(c: MinerChoice): void;
    /** Whether the miner dialog is on screen: ready, and nothing deposited or being deposited */
    asking: boolean;
  };
  /** Step funds: receive from the faucet. Call only when the user presses the button */
  fund(): Promise<void>;
  /** Step claim: sign and receive the credits. Call only when the user presses the button */
  claim(mode?: ChatMode): Promise<void>;
  send(opts: {
    messages: ChatTurn[];
    /** 'tools' only when the user's tools switch is on and limits.tools is available */
    mode: ChatMode;
    signal: AbortSignal;
    locale: 'en' | 'ja';
    onText: (full: string) => void;
    /** With tools: every time the tool records change */
    onTools?: (tools: ToolTrace[]) => void;
    /** With tools: every time a step starts (from 1). Used for the UI's "what is happening" */
    onStep?: (step: number) => void;
    /**
     * With tools: call before the second and later sends to the gateway. Waits until the 2-per-minute slot frees up and counts the send in "this minute".
     * FLOP's gateway does not expose Retry-After to the browser (CORS), so leave a gap on our side before hitting 429
     */
    takeSlot?: (signal?: AbortSignal) => Promise<void>;
    /** With tools: seconds spent waiting because of the 2-per-minute limit (0 when finished waiting) */
    onWait?: (seconds: number) => void;
    /** A note on what is happening (an i18n key; '' clears it). wallet: opening a channel takes about 15 s */
    onNote?: (key: string) => void;
  }): Promise<SendResult>;
  /** Summarize older exchanges beyond the input limit (context.ts). One send to the gateway */
  summarize(opts: { previous?: string; messages: ChatMessage[]; signal: AbortSignal }): Promise<string>;
  /** Turn a send failure into a message. elapsedMs is the time from sending to the failure (used for the timeout decision). When it becomes unusable, also set state to 'ended' */
  fail(e: unknown, elapsedMs?: number): Promise<SendFailure>;
  /** Re-read the remaining credits and the balance. Resolves to the remaining credits that were read, or undefined if they could not be read */
  refresh(): Promise<number | undefined>;
}

/** Time remaining until the deadline. 0 if past */
export function timeLeft(expiresAt: number, now: number): { h: number; m: number } {
  const min = Math.max(0, Math.floor((expiresAt - now) / 60_000));
  return { h: Math.floor(min / 60), m: min % 60 };
}

/** From the number of sends in the recent window, how many more can be sent */
export function sendsLeft(sentAt: number[], rate: NonNullable<Budget['rate']>, now: number): number {
  return Math.max(0, rate.max - sentAt.filter((x) => now - x < rate.windowMs).length);
}

/** Turn planck (10^-18 FLOP) into a number for display (up to 4 decimal places) */
export function planckToFlop(planck: bigint): number {
  return Number(planck / 10n ** 14n) / 1e4;
}

/** Ratio of the remainder to the amount received (0 to 1). 0 if unknown */
export function meterRatio(remaining: number | undefined, initial: number | undefined): number {
  if (!remaining || !initial || initial <= 0) return 0;
  return Math.min(1, Math.max(0, remaining / initial));
}

/** FLOP display. Small values get more digits */
export function formatFlopNumber(n: number, locale: string): string {
  const digits = n !== 0 && Math.abs(n) < 1 ? 3 : 2;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(n);
}
