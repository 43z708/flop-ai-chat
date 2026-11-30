import { useEffect, type ReactNode } from 'react';
import { Loading } from './Loading';
import type { UiKey } from '../../i18n/ui';
import { useLocale, useT } from '../hooks/contexts';
import { useUpstreamContext } from '../hooks/contexts';
import { formatFlopNumber, type ChatMode, type PaymentRail } from '../payment';
import { effectiveOffer } from '../upstream';
import { isModelId } from '../../lib/flop/gateway';
import { FAUCET_URL } from '../../lib/flop/chain';
import { EndedBody } from './EndedNotice';
import { ModelChoice } from './ModelChoice';
import { SetupStep } from './SetupStep';
import { keyStepTitleKey } from '../allowance';
import { useFaucetLimits } from '../hooks/useFaucetLimits';
import { faucetClosedKey } from '../../lib/faucet-text';

export function Welcome({
  rail,
  keyTextKey = 'chat.keyStep.done',
  picker,
}: {
  rail: PaymentRail;
  keyTextKey?: UiKey;
  /** The payment choice, shown at the top of the steps on phones (where the bar is hidden while preparing) */
  picker?: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const upstream = useUpstreamContext();
  const { ensure } = upstream;
  const choosing = rail.state.status === 'setup' && rail.state.claim?.status !== 'done';
  const faucet = useFaucetLimits(rail.state.status === 'setup' && rail.state.funds.status !== 'done');
  // Read only while the kind-choice screen is shown (not after credits were received or ended)
  useEffect(() => {
    if (choosing) ensure({ models: true });
  }, [choosing, ensure]);
  // Credits are always received for a model with tools; only when FLOP refuses that now, for one without (no choice:
  // the switch under the input then decides per message, src/chat/prefs.ts)
  // eslint-disable-next-line react-hooks/purity -- the answer goes stale with time; useUpstream re-renders once when it does
  const toolsRefused = effectiveOffer(upstream.tools, Date.now()).kind === 'refused';
  const auto: ChatMode = toolsRefused ? 'simple' : 'tools';
  const { state } = rail;
  if (state.status === 'ready') {
    return (
      <div className="chat__welcome">
        <h1>{t('chat.readyTitle')}</h1>
        <p className="chat__welcome-lead">{t('chat.readyLead')}</p>
        {/* The model comes from the enroll answer or the miner's proof (external data): shown only when it looks like a model slug */}
        {isModelId(rail.budget?.model) ? (
          <p className="hint" data-el="ready-model">
            {t('chat.readyModel', { m: rail.budget.model })}
          </p>
        ) : null}
      </div>
    );
  }
  if (state.status === 'ended') {
    return (
      <div className="chat__welcome">
        <h1>{t('chat.endedTitle')}</h1>
        <EndedBody reason={state.reason} />
      </div>
    );
  }
  if (state.status === 'loading')
    return (
      <div className="chat__welcome">
        <Loading block />
      </div>
    );

  const { funds, claim } = state;
  // After an enroll with an unknown outcome the next attempt must use the same chat type (it may already have been applied)
  const lockedMode = claim?.lockedMode;
  const chosen = lockedMode ?? auto;
  const fundsOk = funds.status === 'done';
  const balance = funds.balanceFlop !== undefined ? formatFlopNumber(funds.balanceFlop, locale) : undefined;
  const fundsSummary =
    funds.status === 'busy'
      ? t(funds.busyKey ?? 'chat.funds.checking')
      : balance === undefined
        ? undefined
        : t(fundsOk ? 'chat.funds.ok' : 'chat.funds.short', { b: balance, min: String(funds.minFlop) });
  const unknownBalance = funds.status === 'error' && funds.errorKey === 'chat.funds.errCheck';
  // Faucet settings (/limits). While it says it is closed, the button cannot be pressed and the step says why (read again
  // every minute; an unreadable or stale /limits leaves the button usable)
  const closedKey = fundsOk || funds.status === 'busy' ? undefined : faucetClosedKey(faucet);
  const faucetClosed = Boolean(closedKey);
  // When the faucet could not provide funds, show other ways to get them (the faucet limit is a FLOP setting and may tighten)
  const faucetRefused =
    funds.status === 'error' && funds.errorKey !== 'chat.funds.errCheck' && funds.errorKey !== 'chat.errUnfunded';
  // Claiming can be tried even when the balance is unreadable (the gateway decides the condition)
  const canClaim = fundsOk || (funds.status === 'error' && funds.balanceFlop === undefined);
  const claimLocked = !canClaim && claim?.status === 'todo';
  return (
    <div className="chat__welcome chat__welcome--setup">
      {picker}
      <h1>{t('chat.setupTitle')}</h1>
      <p>{t('chat.setupLead')}</p>
      <ol className="setup-steps">
        <li className="setup-step" data-step="key" data-status="done">
          <div className="setup-step__head">
            <span className="setup-step__n" aria-hidden="true">
              ✓
            </span>
            <h2 className="setup-step__title">{t(keyStepTitleKey(keyTextKey))}</h2>
            <span className="setup-step__state">{t('chat.step.done')}</span>
          </div>
          <p className="setup-step__summary">{t(keyTextKey)}</p>
        </li>
        <SetupStep
          n={2}
          name="funds"
          current={!fundsOk}
          step={funds}
          title={t('chat.funds.title')}
          body={
            t('chat.funds.body', { min: String(funds.minFlop) }) +
            (faucet?.grantFlop
              ? `${locale === 'ja' ? '' : ' '}${t('chat.funds.grant', { g: formatFlopNumber(faucet.grantFlop, locale) })}` +
                (faucet.needsSpend ? `${locale === 'ja' ? '' : ' '}${t('chat.funds.needsSpend')}` : '')
              : '')
          }
          summary={closedKey ? [fundsSummary, t(closedKey)].filter(Boolean).join(' ') : fundsSummary}
          action={
            // While the balance is unknown, do not recommend the faucet (it may be enough already). Re-read first
            unknownBalance ? (
              <button className="btn btn--quiet" type="button" onClick={() => void rail.refresh()}>
                {t('chat.funds.recheck')}
              </button>
            ) : funds.status === 'todo' || funds.status === 'error' ? (
              <button className="btn" type="button" disabled={faucetClosed} onClick={() => void rail.fund()}>
                {t('chat.funds.button')}
              </button>
            ) : null
          }
          extra={
            faucetRefused || faucetClosed ? (
              <span className="hint" data-el="funds-alt">
                {t('chat.funds.alt', { min: String(funds.minFlop) })}{' '}
                <a href={`${FAUCET_URL}/`} target="_blank" rel="noopener noreferrer">
                  {t('chat.funds.faucetPage')}
                </a>
              </span>
            ) : null
          }
        />
        {claim ? (
          <SetupStep
            n={3}
            name="claim"
            current={fundsOk || canClaim}
            step={claim}
            title={t('chat.claim.title')}
            body={claimLocked ? t('chat.claim.locked', { min: String(funds.minFlop) }) : t('chat.claim.scopeAny')}
            more={
              // How signing works and the limits when claiming again with a new key are supplementary. The irreversible conditions and the deadline always appear above the body and the choices
              claimLocked || claim.status === 'done' ? null : (
                <details className="setup-step__more" data-el="claim-more">
                  <summary>{t('chat.claim.how')}</summary>
                  <p>{t('chat.claim.body')}</p>
                  <p>{t('chat.mode.newKey')}</p>
                </details>
              )
            }
            choice={
              // Until step 2 (the faucet) is done, do not show the kind choice and the warning (so they do not bury what can be done now)
              !claimLocked && (claim.status === 'todo' || claim.status === 'error') ? (
                <ModelChoice
                  name="claim"
                  mode={chosen}
                  offer={upstream.tools}
                  models={upstream.models}
                  onRecheck={upstream.recheck}
                  lastAt={upstream.lastAt}
                />
              ) : null
            }
            summary={claim.status === 'busy' ? t(claim.busyKey ?? 'chat.claim.signing') : undefined}
            action={
              claim.status === 'todo' || claim.status === 'error' ? (
                <button
                  className="btn"
                  type="button"
                  onClick={() => void rail.claim(chosen)}
                  disabled={!canClaim || (claim.status === 'error' && claim.retryable === false)}
                >
                  {t(claim.status === 'error' ? 'chat.claim.retry' : 'chat.claim.button')}
                </button>
              ) : null
            }
            extra={
              claimLocked ? null : lockedMode ? (
                <span className="hint" data-el="mode-locked">
                  {t('chat.claim.modeLocked', { mode: t(`chat.mode.${lockedMode}`) })}
                </span>
              ) : null
            }
            sideNote={
              claim.status === 'error' && claim.errorKey && FLOP_SIDE.has(claim.errorKey)
                ? t('chat.claim.flopSide')
                : undefined
            }
          />
        ) : null}
      </ol>
      <p className="hint">{t('chat.setupNote')}</p>
    </div>
  );
}

/** Errors that prevent receiving because of FLOP (unrelated to the user's key and balance) */
const FLOP_SIDE = new Set(['chat.errCap', 'chat.errUnavailable']);
