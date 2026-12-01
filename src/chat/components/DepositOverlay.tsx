// The steps of making a deposit with a miner (opening a channel), over the chat while the first message waits for it.
// It usually takes about a minute: each step says what is awaited and how long it has taken. "Wait in the background"
// hides it; the floating button (DepositFab) brings it back.
import { useT } from '../hooks/contexts';
import { formatPlanck, OPEN_STEPS, type DepositView } from '../wallet';
import { Spinner } from './Loading';
import { useNow } from './DepositFab';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function DepositOverlay({
  opening,
  planck,
  locale,
  onHide,
}: {
  opening: NonNullable<DepositView['opening']>;
  planck: bigint;
  locale: string;
  onHide: () => void;
}) {
  const t = useT();
  const now = useNow(true);
  const elapsed = Math.max(0, Math.floor((now - opening.stepAt) / 1000));
  const total = Math.max(0, Math.floor((now - opening.since) / 1000));
  const at = OPEN_STEPS.indexOf(opening.step);
  return (
    <div className="deposit-overlay" data-el="deposit-overlay">
      <div className="deposit-overlay__sheet" role="dialog" aria-modal="false" aria-labelledby="deposit-overlay-title">
        <h2 id="deposit-overlay-title">{t('chat.deposit.openingTitle', { p: formatPlanck(planck, locale) })}</h2>
        <div className="deposit-overlay__track" aria-hidden="true">
          {OPEN_STEPS.map((s, i) => (
            <span key={s} data-done={i < at ? '' : undefined} data-now={i === at ? '' : undefined} />
          ))}
        </div>
        <ol className="deposit-overlay__steps">
          {OPEN_STEPS.map((s, i) => (
            <li
              key={s}
              data-state={i < at ? 'done' : i === at ? 'now' : 'todo'}
              aria-current={i === at ? 'step' : undefined}
            >
              <span className="deposit-overlay__mark" aria-hidden="true">
                {i === at ? <Spinner /> : null}
              </span>
              <span>
                {t(`chat.deposit.step.${s}`)}
                {i === at && s === 'deposit' && opening.walletSigns ? (
                  <small>{t('chat.deposit.step.walletSigns')}</small>
                ) : null}
              </span>
              <span className="deposit-overlay__time">{i === at ? clock(elapsed) : ''}</span>
            </li>
          ))}
        </ol>
        <p className="deposit-overlay__note" aria-live="polite">
          {t('chat.deposit.openingNote', { t: clock(total) })}
        </p>
        <button type="button" className="btn btn--quiet" data-el="deposit-overlay-hide" onClick={onHide}>
          {t('chat.deposit.hide')}
        </button>
      </div>
    </div>
  );
}
