// Send-rate slots (the gateway allows 2 per minute). Counts send times and redraws the wait time and remaining count every second.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Budget } from '../payment';

export function useRequestRate(ready: boolean) {
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const sentAt = useRef<number[]>([]);

  // Redraw the remaining sends, the wait time and the remaining credit time every second
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ready]);
  const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));

  /** Count one send toward the 2-per-minute slots. When the limit is reached, show the time it frees up above the input */
  const countRequest = useCallback((rate: Budget['rate']) => {
    const at = Date.now();
    sentAt.current.push(at);
    if (rate) {
      sentAt.current = sentAt.current.filter((x) => at - x < rate.windowMs);
      if (sentAt.current.length >= rate.max) setCooldownUntil((sentAt.current[0] ?? at) + rate.windowMs);
    }
    setNow(at);
  }, []);

  return { sentAt, now, setNow, setCooldownUntil, cooldownLeft, countRequest };
}
