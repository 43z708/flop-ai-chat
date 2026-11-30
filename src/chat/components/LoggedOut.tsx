import { useEffect } from 'react';
import { Spinner } from './Loading';
import { useLocale, useT } from '../hooks/contexts';
import { useUpstreamContext } from '../hooks/contexts';
import { effectiveOffer } from '../upstream';
import { shortTime } from '../../lib/format';
import { BrokerNote } from './BrokerNote';
import { RecheckButton } from './RecheckButton';
import { NETWORK } from '../../lib/flop/network';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';

/**
 * Before login, show the current FLOP-side state in one line (tell about a known outage before creating a key or using the faucet).
 * It does not block key creation. The only basis is the explicit answer of offer; unknown is shown as unknown
 */
function UpstreamLine() {
  const t = useT();
  const locale = useLocale();
  const { tools, recheck, ensure, lastAt } = useUpstreamContext();
  // Read when the pre-login screen appears (not for users who already received credits)
  useEffect(ensure, [ensure]);
  // eslint-disable-next-line react-hooks/purity -- the answer goes stale with time; useUpstream re-renders once when it does
  const o = effectiveOffer(tools, Date.now());
  const at = o.at !== undefined ? shortTime(locale, o.at) : '';
  const text =
    o.kind === 'checking'
      ? t('chat.up.checking')
      : o.kind === 'available'
        ? t('chat.up.available', { t: at })
        : o.kind === 'refused'
          ? t('chat.up.refused', { t: at })
          : t('chat.up.unknown', { t: at });
  return (
    <div className="chat-gate__upstream" data-el="upstream" data-kind={o.kind}>
      {/* Only the state sentence is announced (the remaining seconds change every second, so they are not announced) */}
      <p role="status">
        {o.kind === 'checking' ? <Spinner /> : null} {text}
      </p>
      {o.kind === 'refused' || o.kind === 'unknown' ? <RecheckButton onClick={recheck} lastAt={lastAt} /> : null}
    </div>
  );
}

export function LoggedOut() {
  const t = useT();
  return (
    <section className="chat-gate">
      <div className="chat-gate__main">
        <h1>{t('chat.title')}</h1>
        <p className="chat-gate__tagline" data-el="tagline">
          <strong>{t('chat.tagline')}</strong> {t('chat.taglineLine')}
        </p>
        <p className="chat-gate__lead">{t('chat.lead')}</p>
        {/* The gateway's state concerns credits only: shown where credits are open. Without a miner, say so first */}
        {LISTED_MINERS.length === 0 ? (
          <p className="chat-gate__upstream" data-el="no-miner" role="status">
            {t('chat.gate.noMiner')}
          </p>
        ) : null}
        {NETWORK.credits ? (
          <>
            <UpstreamLine />
            <BrokerNote />
          </>
        ) : null}
        {/* Two ways in: a new key (the one to press first), or a wallet or key the user already has */}
        <div className="row chat-gate__cta">
          <button className="btn" type="button" data-open-login="create">
            {t('chat.createToStart')}
          </button>
          <button className="btn btn--quiet" type="button" data-open-login="existing">
            {t('chat.haveKey')}
          </button>
        </div>
      </div>
      <div className="chat-gate__side">
        {/* The steps have an order, so number them */}
        <h2 className="chat-gate__steps-title" id="gate-steps">
          {t('chat.gate.steps')}
        </h2>
        <ol className="gate-steps" aria-labelledby="gate-steps">
          <li>{t('chat.gate.s1')}</li>
          <li>{t('chat.gate.s2')}</li>
          <li>{t('chat.gate.s3')}</li>
          <li>{t('chat.gate.s4')}</li>
        </ol>
      </div>
      <ul className="chat-gate__points">
        <li>{t('chat.point1')}</li>
        <li>{t('chat.point2')}</li>
        <li>{t('chat.point3')}</li>
        <li>{t('chat.noReward')}</li>
      </ul>
    </section>
  );
}
