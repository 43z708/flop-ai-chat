// The faucet's current state (GET /limits), read while a funds step or the faucet button is on screen. FLOP changes the
// numbers and opens or closes the faucet at any time, so the screen reads them instead of naming them in text.
import { useEffect, useState } from 'react';
import { faucetLimits, type FaucetLimits } from '../../lib/flop/chain';

/** How often /limits is read again while shown (the faucet refreshes it about once a minute) */
export const LIMITS_POLL_MS = 60_000;

/** Read /limits now, every minute while the tab is visible, and when the tab comes back. Undefined while unreadable. */
export function useFaucetLimits(enabled: boolean): FaucetLimits | undefined {
  const [limits, setLimits] = useState<FaucetLimits>();
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      void faucetLimits(undefined, undefined, ac.signal).then((f) => {
        if (!ac.signal.aborted) setLimits(f);
      });
    };
    read();
    const id = setInterval(read, LIMITS_POLL_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      ac.abort();
      clearInterval(id);
      document.removeEventListener('visibilitychange', read);
    };
  }, [enabled]);
  return limits;
}
