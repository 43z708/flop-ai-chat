// Payment source 'allowance' (devnet): inference on FLOP gateway credits (the hook is hooks/useAllowanceRail.ts).
// - Condition to receive: the address has a finalized balance of at least 1 FLOP (get it from the faucet). The balance is not spent.
// - Credits are granted once per address. They expire after 24 hours at most and are not renewed (docs/flop/payment-paths.md, docs/flop/endpoints.md).
// - Signing happens only once, when receiving the credits, and only when the user presses the button.
import { ONE_FLOP } from '../lib/flop/chain';
import { EnrollUncertainError, GatewayError } from '../lib/flop/gateway';
import type { UiKey } from '../i18n/ui';
import type { ChatMode, RailState, Spend } from './payment';

export const MIN_BALANCE = ONE_FLOP;
/** Interval for re-reading the balance. Two RPC reads (finalized block, balance) */
export const BALANCE_POLL_MS = 30_000;
export const RETRY_MS = 1_500;
/** After this long without an answer to the enroll POST, the screen says it is taking longer than usual (the limit itself is 90 s) */
export const ENROLL_SLOW_HINT_MS = 20_000;
export const initialSetup = (): RailState => ({
  status: 'setup',
  funds: { status: 'busy', busyKey: 'chat.funds.checking', minFlop: Number(MIN_BALANCE / ONE_FLOP) },
  claim: { status: 'todo' },
});
/** Gateway send limit (2 per minute) */
export const RATE = { max: 2, windowMs: 60_000 };

export type EndReason = 'expired' | 'exhausted' | 'revoked';

/**
 * Failures of enroll and keys/me after which this key can no longer receive credits.
 * OpenAPI: enroll returns 402 devnet_allowance_exhausted, or 403 wallet_unfunded or revoked/expired.
 */
export function endedReason(e: unknown): EndReason | undefined {
  if (!(e instanceof GatewayError)) return undefined;
  // The code comes from an untrusted body: a non-string must not throw
  const code = typeof e.code === 'string' ? e.code : '';
  if (code.includes('exhausted')) return 'exhausted';
  if (code.includes('expired')) return 'expired';
  if (e.status === 403 && code !== 'wallet_unfunded') return 'revoked';
  return undefined;
}

/**
 * Cost and token count of one answer. Uses cost_flop if the gateway reports it, otherwise the difference in remaining credits before and after sending
 * (the OpenAPI does not promise cost_flop in the stream usage. With 2 sends per minute, other sends rarely overlap)
 */
export function spendOf(
  r: { promptTokens?: number; completionTokens?: number; miner?: string; costFlop?: number },
  before: number | undefined,
  after: number | undefined,
): Spend {
  const spend: Spend = { promptTokens: r.promptTokens, completionTokens: r.completionTokens, miner: r.miner };
  if (r.costFlop !== undefined) {
    spend.costFlop = r.costFlop;
    spend.costSource = 'reported';
  } else if (before !== undefined && after !== undefined && before > after) {
    spend.costFlop = before - after;
    spend.costSource = 'quota-diff';
  }
  return spend;
}

/** Message when credits could not be received (FLOP OpenAPI 429 and 503; docs/flop/endpoints.md) */
export function setupErrorOf(e: unknown): { key: UiKey; retryable: boolean } {
  if (e instanceof GatewayError) {
    // The limit is shared by everyone and is a rolling 24-hour window from issue (official FAQ, 2026-11-14; there is no reset at midnight)
    if (e.code.includes('cap_reached')) return { key: 'chat.errCap', retryable: true };
    // 503 wallet_enrollment_unavailable: an outage on the FLOP side, not the limit (official FAQ 2026-11-14, issues #123 and #294)
    if (e.code === 'wallet_enrollment_unavailable' || e.status === 503)
      return { key: 'chat.errUnavailable', retryable: true };
    if (e.status === 429) return { key: 'chat.errRate', retryable: true };
  }
  // The enroll POST got no answer (it may or may not have been applied). The OpenAPI text says a second enroll inside the expiry
  // only swaps the bearer, so the screen says trying again is safe. The caller also keeps the chat type for the next attempt.
  if (e instanceof EnrollUncertainError)
    return { key: e.timedOut ? 'chat.errSetupTimeout' : 'chat.errSetupUnknown', retryable: true };
  return { key: 'chat.errSetup', retryable: true };
}

/** The chat type a stored bearer was received for. A bearer stored before the type was recorded is search credits. */
export const chosenModeOf = (bearer: { mode?: ChatMode }): ChatMode => bearer.mode ?? 'tools';

/** The text key of the login step's summary: the memory-only login has no non-extractable key, so "can't be exported" would be false. */
export const welcomeKeyTextKey = (session: {
  seedInMemory: boolean;
  kind?: 'site' | 'extension';
  scheme?: 'ed25519' | 'sr25519';
}): UiKey =>
  session.kind === 'extension'
    ? 'chat.keyStep.doneWallet'
    : session.scheme === 'sr25519'
      ? 'chat.keyStep.doneKeyMemory'
      : session.seedInMemory
        ? 'chat.keyStep.doneMemory'
        : 'chat.keyStep.done';

/** Step 1's heading: "Wallet" for a wallet account, "Secret key" otherwise */
export const keyStepTitleKey = (textKey: UiKey): UiKey =>
  textKey === 'chat.keyStep.doneWallet' ? 'chat.keyStep.titleWallet' : 'chat.keyStep.title';
