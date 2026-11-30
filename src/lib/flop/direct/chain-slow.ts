/**
 * The SDK refuses to sign a spend when the finalized block is too old or finality lags (flop-submitter.js
 * `assertFinalizedHeadFresh` and `signMortal`, 0.13.1): nothing was signed, so nothing was paid. The first check cannot
 * tell a slow chain from a wrong clock on this device. Pure; the text is the SDK's, so tests keep it as a fixture.
 */
export const isChainSlow = (e: unknown): boolean =>
  e instanceof Error && /finalized head is [-\d.]+ s old|finality lags too far/.test(e.message);
