import { useEffect, useState } from 'react';
import { useT } from '../hooks/contexts';
import { recheckWait } from '../upstream';

/**
 * "Check again". During the wait that prevents repeated reads, show how many seconds remain until it can be pressed.
 * The per-second redraw happens only inside this button (the whole chat is not redrawn). The seconds are not announced
 */
export function RecheckButton({ onClick, lastAt }: { onClick?: () => void; lastAt?: number }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  const wait = recheckWait(lastAt, now);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-read the clock when lastAt changes, so the countdown starts from now
    setNow(Date.now());
    if (recheckWait(lastAt, Date.now()) === 0) return;
    const iv = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (recheckWait(lastAt, n) === 0) clearInterval(iv);
    }, 1_000);
    return () => clearInterval(iv);
  }, [lastAt]);
  return (
    <span className="recheck">
      <button
        className="btn btn--quiet btn--small"
        type="button"
        onClick={onClick}
        disabled={wait > 0}
        aria-describedby={wait > 0 ? 'recheck-why' : undefined}
      >
        {t('chat.up.recheck')}
      </button>
      {wait > 0 ? (
        <span className="hint" data-el="recheck-in" id="recheck-why" aria-live="off">
          {t('chat.up.recheckIn', { s: String(wait) })}
        </span>
      ) : null}
    </span>
  );
}
