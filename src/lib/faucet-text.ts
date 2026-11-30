import type { FaucetLimits, FaucetResult, FundOutcome } from './flop/chain';

/** Map the result of fundAndWait to i18n keys (step 2 in chat, and the faucet in the account menu) */
export function fundOutcomeKey(outcome: Exclude<FundOutcome, 'cancelled'>): string {
  switch (outcome) {
    case 'arrived':
      return 'faucet.arrived';
    case 'enough':
      return 'faucet.enough';
    case 'wait':
      return 'faucet.wait';
    case 'refused':
      return 'faucet.refused';
    case 'operator':
      return 'faucet.operator';
    case 'slow':
      return 'faucet.slow';
    case 'noanswer':
      return 'faucet.noAnswer';
    case 'unreadable':
      return 'acct.balanceError';
    case 'declined':
      return 'faucet.declined';
    default:
      return 'faucet.failed';
  }
}

/** Format a wait time (seconds) like "about 2 h 5 min" or "about 3 min" (localized). It is a rough guide, not a promise of recovery */
export function waitText(seconds: number, locale: string): string {
  const min = Math.max(1, Math.ceil(seconds / 60));
  const h = Math.floor(min / 60);
  const m = min % 60;
  const fmt = (n: number, unit: 'hour' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
  return h > 0 ? (m > 0 ? `${fmt(h, 'hour')} ${fmt(m, 'minute')}` : fmt(h, 'hour')) : fmt(m, 'minute');
}

/**
 * The sentence added when the faucet refuses (a key and the values to fill in).
 * - If there is a wait time, "in about N".
 * - If the limit reads as per IP (same connection), add that someone else on the same network may have received funds.
 * - For fix_request / report_to_operator, show the text the faucet wrote (external data; render with textContent)
 */
export function refusalDetails(
  r: Extract<FaucetResult, { ok: false }> | undefined,
  locale: string,
): Array<{ key: string; vars?: Record<string, string> }> {
  if (!r) return [];
  const out: Array<{ key: string; vars?: Record<string, string> }> = [];
  if (r.retryAfterSeconds) out.push({ key: 'faucet.waitFor', vars: { d: waitText(r.retryAfterSeconds, locale) } });
  if (/(^|_)(ip|client|network|range|prefix)(_|$)/i.test(r.reason)) out.push({ key: 'faucet.sharedNetwork' });
  // Testnet: the next grant needs a finalized spend of the last one (llms.txt, "Limits and back-off")
  if (r.reason === 'agent_spend_missing') out.push({ key: 'faucet.needsSpend' });
  else if (r.message && (r.action === 'fix_request' || r.action === 'report_to_operator'))
    out.push({ key: 'faucet.said', vars: { m: r.message } });
  return out;
}

/**
 * Whether the faucet says it is closed now (GET /limits), and the sentence that says why. Undefined while it is open, or
 * when /limits is unreadable or stale (then the button stays usable: the faucet itself decides).
 */
export function faucetClosedKey(f: FaucetLimits | undefined): string | undefined {
  if (!f?.status || f.stale || f.status === 'open') return undefined;
  return f.status === 'daily_cap_reached' ? 'faucet.closedCap' : 'faucet.closed';
}
