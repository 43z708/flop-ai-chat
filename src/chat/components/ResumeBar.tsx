import { useState, type ReactNode } from 'react';
import { useLocale, useT } from '../hooks/contexts';
import { formatFlopNumber, type PaymentRail, type PaymentSource, type Step } from '../payment';
import { MinerRoute } from './MinerRoute';
import { Spinner } from './Loading';

/**
 * In place of the input, for a chat opened from the history while the payment method needs something only the user can
 * do (get $FLOP, try connecting again). It looks like the usual input area: for direct payment the same "Send to" line,
 * then one line saying what is left and one button that does it. Steps that run by themselves never show here (toasts). The
 * method itself is changed from the bar at the top, as usual. Only getting credits needs a choice (the chat type), so
 * only that opens its step.
 */
export function ResumeBar({ rail, source, steps }: { rail: PaymentRail; source: PaymentSource; steps: ReactNode }) {
  const t = useT();
  const locale = useLocale();
  const [stepsOpen, setStepsOpen] = useState(false);
  const { state } = rail;
  if (state.status !== 'setup') return null;

  const { funds } = state;
  const last: Step | undefined = source === 'wallet' ? state.direct : state.claim;
  const next = funds.status !== 'done' ? 'funds' : 'last';
  const step = next === 'funds' ? funds : last;

  let line: string | undefined;
  let action: ReactNode = null;
  const button = (label: string, run: () => void) => (
    <button className="btn btn--small" type="button" onClick={run}>
      {label}
    </button>
  );
  if (step?.status === 'busy') line = t(step.busyKey ?? 'chat.step.busy');
  else if (step?.status === 'error') {
    line = t(step.errorKey ?? 'chat.errReply');
    action =
      next === 'funds'
        ? button(t('chat.funds.button'), () => void rail.fund())
        : source === 'wallet'
          ? button(t('chat.direct.retry'), () => void rail.claim('simple'))
          : null;
  } else if (next === 'funds') {
    line =
      funds.balanceFlop !== undefined
        ? t('chat.funds.short', {
            b: formatFlopNumber(funds.balanceFlop, locale),
            min: formatFlopNumber(funds.minFlop, locale),
          })
        : undefined;
    action = button(t('chat.funds.button'), () => void rail.fund());
  } else if (source === 'allowance') {
    line = t('chat.resume.claim');
    action = stepsOpen ? null : button(t('chat.claim.button'), () => setStepsOpen(true));
  }

  return (
    <div className="resume" data-el="resume" data-step={next === 'funds' ? 'funds' : source}>
      {stepsOpen ? <div className="resume__steps">{steps}</div> : null}
      {source === 'wallet' && rail.route ? <MinerRoute route={rail.route} /> : null}
      <div className="resume__next" role="status" aria-live="polite">
        {line ? (
          <p className={step?.status === 'error' ? 'resume__line resume__line--error' : 'resume__line'}>
            {step?.status === 'busy' ? <Spinner /> : null} {line}
          </p>
        ) : null}
        {action ? <div className="row">{action}</div> : null}
      </div>
    </div>
  );
}
