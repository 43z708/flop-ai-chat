// The deposit with a miner while it is being made, open or settling (docs/architecture.md, "Channel lifetime and the
// close"): a floating button above the input, so the user can always see that their $FLOP is held and settle it.
// The button opens a small panel (who, how much, Settle). When the chat goes quiet the panel opens by itself and asks
// whether to settle; the opening steps have their own overlay (DepositOverlay).
import { useEffect, useState } from 'react';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';
import { useT } from '../hooks/contexts';
import { formatPlanck, type DepositView } from '../wallet';
import { Spinner } from './Loading';

/** The time now, read once a second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function DepositFab({
  deposit,
  locale,
  onShowOpening,
}: {
  deposit: DepositView;
  locale: string;
  /** While opening, the button brings the steps back (DepositOverlay) */
  onShowOpening: () => void;
}) {
  const t = useT();
  // Open from the start: a dot alone would not say what it is. The × closes it; the button opens it again
  const [open, setOpen] = useState(true);
  const idle = deposit.phase === 'idle';
  const now = useNow(idle);
  const left = deposit.idleUntil === undefined ? 0 : Math.max(0, Math.ceil((deposit.idleUntil - now) / 1000));
  const miner = LISTED_MINERS.find((m) => m.id === deposit.minerId);
  const amount = formatPlanck(deposit.planck, locale);
  const shown = (open || idle) && deposit.phase !== 'opening';
  const busy = deposit.phase === 'opening' || deposit.phase === 'settling';
  const title =
    deposit.phase === 'opening'
      ? t('chat.deposit.opening')
      : deposit.phase === 'settling'
        ? t('chat.deposit.settling')
        : t('chat.deposit.with', { op: miner?.operator ?? '' });
  const sub = idle
    ? t('chat.deposit.idle', { s: String(left) })
    : deposit.phase === 'settling'
      ? t('chat.deposit.paying', { p: amount })
      : t('chat.deposit.held', { p: amount });
  return (
    <div className="deposit-fab" data-phase={deposit.phase}>
      {shown ? (
        <div
          className="deposit-fab__panel"
          id="deposit-panel"
          role={idle ? 'alertdialog' : 'dialog'}
          aria-label={title}
          data-el="deposit-panel"
        >
          <div className="deposit-fab__head">
            <strong>{title}</strong>
            {idle ? null : (
              <button
                type="button"
                className="deposit-fab__x"
                data-el="deposit-close"
                aria-label={t('chat.deposit.close')}
                onClick={() => setOpen(false)}
              >
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                  <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
          <span className="deposit-fab__sub" aria-live={idle ? 'polite' : undefined}>
            {sub}
          </span>
          {deposit.phase === 'open' || idle ? (
            <div className="deposit-fab__actions">
              <button
                type="button"
                className="btn"
                data-el="deposit-settle"
                onClick={() => {
                  setOpen(false);
                  deposit.settle();
                }}
              >
                {t('chat.deposit.settle')}
              </button>
              {idle ? (
                <button
                  type="button"
                  className="btn btn--quiet"
                  data-el="deposit-keep"
                  onClick={() => {
                    setOpen(false);
                    deposit.keep();
                  }}
                >
                  {t('chat.deposit.keep')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        className="deposit-fab__button"
        data-el="deposit-fab"
        aria-label={`${title}. ${sub}`}
        aria-expanded={deposit.phase === 'opening' ? undefined : shown}
        aria-controls={shown ? 'deposit-panel' : undefined}
        onClick={() => (deposit.phase === 'opening' ? onShowOpening() : setOpen((o) => !o))}
      >
        {busy ? <Spinner tone="ink" /> : <span className="deposit-fab__dot" aria-hidden="true" />}
        <span className="deposit-fab__label" aria-hidden="true">
          {t(
            deposit.phase === 'opening'
              ? 'chat.deposit.opening'
              : deposit.phase === 'settling'
                ? 'chat.deposit.settling'
                : 'chat.deposit.connected',
          )}
        </span>
      </button>
    </div>
  );
}
