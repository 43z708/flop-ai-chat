import type { ReactNode } from 'react';
import { useLocale, useT } from '../hooks/contexts';
import type { Step } from '../payment';
import { Spinner } from './Loading';

export function SetupStep({
  n,
  name,
  step,
  title,
  body,
  summary,
  action,
  extra,
  sideNote,
  choice,
  more,
  current,
}: {
  /** The step to work on now (the first incomplete step). Its marker is emphasized */
  current?: boolean;
  choice?: ReactNode;
  /** Supplementary text opened to read (how the step works, etc.) */
  more?: ReactNode;
  n: number;
  name: string;
  step: Step;
  title: string;
  body: string;
  summary?: string;
  action: ReactNode;
  extra?: ReactNode;
  sideNote?: string;
}) {
  const t = useT();
  const locale = useLocale();
  const time = step.at ? new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(step.at) : undefined;
  return (
    <li className="setup-step" data-step={name} data-status={step.status} data-now={current ? 'true' : undefined}>
      <div className="setup-step__head">
        <span className="setup-step__n" aria-hidden="true">
          {step.status === 'done' ? '✓' : step.status === 'error' ? '!' : n}
        </span>
        <h2 className="setup-step__title">{title}</h2>
        <span className="setup-step__state">
          {t(
            step.status === 'error' && step.errorKey === 'faucet.wait' ? 'chat.step.wait' : `chat.step.${step.status}`,
          )}
        </span>
      </div>
      <div className="setup-step__content">
        <p className="setup-step__body">{body}</p>
        {summary ? (
          <p className="setup-step__summary" aria-live="polite">
            {step.status === 'busy' ? <Spinner /> : null} {summary}
          </p>
        ) : null}
        {step.status === 'error' && step.errorKey ? (
          <div className="setup-step__error" role="alert">
            <p>{t(step.errorKey)}</p>
            {step.details?.map((d) => (
              <p key={d.key} className="hint" data-el={`detail-${d.key}`}>
                {t(d.key, d.vars)}
              </p>
            ))}
            {sideNote ? <p className="hint">{sideNote}</p> : null}
            {time ? <p className="hint">{t('chat.step.triedAt', { t: time })}</p> : null}
          </div>
        ) : null}
        {choice}
        {action || extra ? (
          <div className="row">
            {action}
            {extra}
          </div>
        ) : null}
        {more}
      </div>
    </li>
  );
}
