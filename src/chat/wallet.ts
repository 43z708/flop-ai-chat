// Payment source 2: 'wallet' = a direct session with a listed miner, paid from the $FLOP in the user's account
// (docs/architecture.md, "Direct sessions with a chosen miner"; the engine is src/lib/flop/direct/). Constants and pure
// checks; the hook is hooks/useWalletRail.ts.
// - The miner is picked per channel: automatically (route.ts) or by the user. The escrow caps are shown before anything
//   is signed. Every listed miner shows its operator, and the author's involvement where there is one.
// - No escrow comes back at settlement (the miner gets 85%, validators and audit the rest; docs/flop/direct-session.md),
//   so the caps follow the tariff and the chain's floor for a force open (cost.ts); the floor is what a channel costs.
// - Each transaction also pays a network fee from the balance, so the balance must cover a few of them.

import { isChainSlow } from '../lib/flop/direct/chain-slow';

/**
 * Least balance to start paying a miner directly: every channel is a force open, which locks at least the chain's
 * MinForceOpenEscrowForFailedAck (0.05 $FLOP on 2026-11-24), plus network fees (about 0.01 a transaction). The exact
 * floor is read at run time (engine.ts tariffFor) and shown as the caps; this leaves room for a few channels.
 */
export const WALLET_MIN_BALANCE = 3n * 10n ** 17n;
/** Output tokens per message. The miner's context is 8192 tokens (miners.ts); the rest is the input limit. */
export const DIRECT_MAX_TOKENS = 1024;
/**
 * Settle after this long without a message: the miner's seat is held until the channel settles, and the next message
 * opens a new channel without waiting (pool.ts), so a short idle time frees seats without slowing anyone down.
 * IDLE_ASK_MS in, the page asks whether to settle now (only while it is visible; a hidden tab just settles at
 * IDLE_CLOSE_MS). A tab closed before the settlement cannot settle, and the miner is not paid.
 */
export const IDLE_ASK_MS = 60_000;
export const IDLE_CLOSE_MS = 2 * 60_000;

/**
 * The steps of opening a channel, in order (force.ts DirectStep), then 'test': when the user starts from the miner
 * dialog, one short test message goes on the new channel, so no channel is ever left without an answer (a channel
 * with none can only end by the timeout refund, which records the miner as not delivering).
 */
export const OPEN_STEPS = ['verify', 'deposit', 'ack', 'connect', 'test'] as const;
export type OpenStep = (typeof OPEN_STEPS)[number];
export const isOpenStep = (s: string): s is OpenStep => s !== 'test' && (OPEN_STEPS as readonly string[]).includes(s);

/** The test message sent right after a deposit (never shown in the chat), and its output tokens. */
export const PROBE_MESSAGES = [{ role: 'user' as const, content: 'Reply with the single word OK.' }];
export const PROBE_MAX_TOKENS = 1;

/** The i18n key shown above the input while a turn waits on something other than text (force.ts DirectStep). */
export const TURN_STEP_NOTE: Readonly<Record<string, string>> = {
  answer: 'chat.direct.stepAnswer',
  check: 'chat.direct.stepCheck',
  record: 'chat.direct.stepRecord',
};

/** The deposit with a miner, for the floating button (DepositFab) and the opening overlay (DepositOverlay). */
export interface DepositView {
  /** opening: the deposit is being made; open: answers can be sent; idle: asking whether to settle; settling */
  phase: 'opening' | 'open' | 'idle' | 'settling';
  minerId?: string;
  /** The deposit (planck): the open channel's, or the one settling */
  planck: bigint;
  /** While opening: the step, when it began, when the open began, and whether a wallet window asks for a signature */
  opening?: { step: OpenStep; stepAt: number; since: number; walletSigns: boolean };
  /** While idle: when the settlement starts by itself */
  idleUntil?: number;
  /** Settle now (the deposit goes to the miner; the next message deposits again) */
  settle(): void;
  /** Keep the chat open (resets the idle time) */
  keep(): void;
}

/** State of the settlement shown in the bar. */
export type Settlement =
  | { status: 'none' }
  /** A channel is open; `lockedPlanck` is the escrow so far. */
  | { status: 'open'; lockedPlanck: bigint }
  | { status: 'settling'; lockedPlanck: bigint }
  | { status: 'settled'; paidPlanck: bigint; at: number }
  /** The close did not finish: the escrow stays in the channel until its window ends and someone calls the timeout. */
  | { status: 'unsettled'; lockedPlanck: bigint; at: number };

/** Turn a close report into the settlement state. */
export function settlementOf(
  report: { debited: bigint; unresolved: number; orphaned: number },
  at: number,
): Settlement {
  if (report.debited === 0n) return { status: 'none' };
  if (report.unresolved > 0 || report.orphaned > 0) return { status: 'unsettled', lockedPlanck: report.debited, at };
  return { status: 'settled', paidPlanck: report.debited, at };
}

const has = (e: unknown, key: string): e is Record<string, unknown> => !!e && typeof e === 'object' && key in e;
const codeOf = (e: unknown) => (has(e, 'code') && typeof e.code === 'string' ? e.code : undefined);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : '');

/**
 * The i18n key for a failed direct turn, and whether the chat should be closed and reopened for the next one.
 * Pure, so it is tested alone; the error shapes come from the SDK 0.10.0 and the engine (journal.ts, signer.ts).
 */
export function directFailureOf(e: unknown): { key: string; reopen: boolean; funds?: boolean; caps?: boolean } {
  const code = codeOf(e);
  const message = messageOf(e);
  if (code === 'JOURNAL_LOCKED') return { key: 'chat.direct.errLocked', reopen: true };
  if (code === 'CAPS_CHANGED') return { key: 'chat.direct.errCapsChanged', reopen: false, caps: true };
  if (code === 'MINERS_BUSY')
    return {
      key: has(e, 'which') && e.which === 'picked' ? 'chat.direct.errBusyPicked' : 'chat.direct.errBusy',
      reopen: false,
    };
  if (
    code === 'BUDGET_EXCEEDED' ||
    message.includes("would pass the chat's budget") ||
    message.includes('would pass the lifetime budget')
  )
    return { key: 'chat.direct.errBudget', reopen: true };
  if (code === 'SPENDING_FROZEN') return { key: 'chat.direct.errFrozen', reopen: true };
  if (code === 'TURN_TOO_LARGE') return { key: 'chat.direct.errTooLarge', reopen: false };
  if (code === 'MINER_NO_ACK') return { key: 'chat.direct.errNoAck', reopen: false };
  if (/Inability to pay some fees|InsufficientBalance|FundsUnavailable|balance too low/i.test(message))
    return { key: 'chat.direct.errFunds', reopen: false, funds: true };
  if (has(e, 'name') && e.name === 'SignRefusedError') return { key: 'chat.direct.errRefused', reopen: true };
  if (isChainSlow(e)) return { key: 'chat.direct.errChainSlow', reopen: true };
  if (message.includes('login has ended')) return { key: 'chat.errReply', reopen: false };
  if (/fetch|network|Failed to fetch|NetworkError|ECONN|timed? ?out|disconnected/i.test(message))
    return { key: 'chat.direct.errMiner', reopen: true };
  return { key: 'chat.direct.errTurn', reopen: true };
}

/** Planck as FLOP text with two significant digits. */
export function formatPlanck(planck: bigint, locale: string): string {
  if (planck === 0n) return '0';
  const flop = Number(planck) / 1e18;
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 2, maximumFractionDigits: 20 }).format(flop);
}
