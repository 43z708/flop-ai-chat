import { ComposerPrimitive, useAuiState } from '@assistant-ui/react';
import { useLocale, useT } from '../hooks/contexts';
import type { FailureView } from '../failure';
import { formatFlopNumber, timeLeft } from '../payment';
import { shortTime } from '../../lib/format';
import { BrokerNote } from './BrokerNote';

/** A reduction below this (FLOP) is shown as "slightly", never as "0 FLOP" */
const TINY_FLOP = 0.0005;

/**
 * Beside the input, after a send failed: what happened (from the answer, not a guess), what the credits did (measured), and
 * that the time limit keeps running. The gateway's own words are external text: plain text only, inside a closed <details>.
 * Only the main sentence is a live region: the time left changes every minute and the button must not be read out each time.
 */
export function FailureNotice({
  view,
  expiresAt,
  now,
  sendsLeftNow,
  cooldownLeft,
  answeredAt,
}: {
  view: FailureView;
  expiresAt?: number;
  now: number;
  /** Sends left in this minute (undefined when the payment source has no limit) */
  sendsLeftNow?: number;
  /** Seconds until sending is allowed again (a rate limit or the per-minute slots) */
  cooldownLeft: number;
  answeredAt: number | null;
}) {
  const t = useT();
  const locale = useLocale();
  const typed = useAuiState((s) => s.composer.text);
  const { failure, credits } = view;
  // The wallet rail re-reads the balance, not credits
  const of = view.measured;
  const at = shortTime(locale, credits.at);
  const left = expiresAt !== undefined ? timeLeft(expiresAt, now) : undefined;
  const refusal = failure.refusal;
  // The button sends what is in the input, so it is offered only while that is the text that failed
  const sameText = typed === view.text;
  return (
    <div className="failure" data-el="failure" data-kind={failure.rateLimited ? 'limit' : 'error'}>
      <div className="failure__body">
        <p className="failure__main" role="alert">
          {t(failure.key)}
        </p>
        {failure.fromFlop ? <p className="failure__line">{t('chat.fail.notYou')}</p> : null}
        {view.restored && sameText ? (
          <p className="failure__line" data-el="failure-restored">
            {t('chat.fail.restored')}
          </p>
        ) : null}
        {refusal?.reasonKey ? (
          <p className="failure__line" data-el="failure-reason">
            {t(refusal.reasonKey)}
          </p>
        ) : null}
        <p className="failure__line" data-el="failure-credits" data-kind={credits.kind}>
          {credits.kind === 'same'
            ? t(`chat.fail.${of}Same`, { t: at })
            : credits.kind === 'less'
              ? credits.spent < TINY_FLOP
                ? t(`chat.fail.${of}LessTiny`, { t: at })
                : t(`chat.fail.${of}Less`, { n: formatFlopNumber(credits.spent, locale), t: at })
              : t(`chat.fail.${of}Unknown`)}
        </p>
        {left ? (
          <p className="failure__line" data-el="failure-expiry">
            {t('chat.fail.expiry', {
              left:
                left.h > 0
                  ? t('chat.hm', { h: String(left.h), m: String(left.m) })
                  : t('chat.m', { m: String(left.m) }),
            })}
          </p>
        ) : null}
        {refusal ? (
          <details className="failure__details" data-el="failure-details">
            <summary>{t('chat.fail.details')}</summary>
            {/* External text: rendered as text only */}
            <pre>{`${String(refusal.status)} ${refusal.code}${refusal.message ? `\n${refusal.message}` : ''}`}</pre>
          </details>
        ) : null}
        {failure.fromFlop ? <BrokerNote answeredAt={answeredAt} /> : null}
      </div>
      {sameText ? (
        <ComposerPrimitive.Send className="btn failure__retry" data-el="failure-retry" disabled={cooldownLeft > 0}>
          {cooldownLeft > 0
            ? t('chat.fail.resendWait', { s: String(cooldownLeft) })
            : sendsLeftNow !== undefined && !failure.rateLimited
              ? t('chat.fail.resend', { n: String(sendsLeftNow) })
              : t('chat.fail.resendPlain')}
        </ComposerPrimitive.Send>
      ) : null}
    </div>
  );
}
