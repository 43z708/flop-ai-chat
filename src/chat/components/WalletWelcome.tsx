import type { ReactNode } from 'react';
import { Loading } from './Loading';
import type { UiKey } from '../../i18n/ui';
import { useLocale, useT } from '../hooks/contexts';
import { formatFlopNumber, type PaymentRail } from '../payment';
import { MinerChoices } from './MinerRoute';
import { SetupStep } from './SetupStep';
import { keyStepTitleKey } from '../allowance';
import { useFaucetLimits } from '../hooks/useFaucetLimits';
import { faucetClosedKey } from '../../lib/faucet-text';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';

/** The empty-chat screen when paying a miner directly: the steps (funds, miner and caps), or what happens next. */
export function WalletWelcome({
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
  const { state } = rail;
  const needFunds = state.status === 'setup' && state.funds.status !== 'done';
  const faucet = useFaucetLimits(needFunds);
  if (state.status === 'loading')
    return (
      <div className="chat__welcome">
        <Loading block />
      </div>
    );
  if (state.status !== 'setup') {
    return (
      <div className="chat__welcome">
        <h1>{t('chat.readyTitle')}</h1>
        <p className="chat__welcome-lead">{t('chat.direct.readyLead')}</p>
      </div>
    );
  }

  const { funds, direct } = state;
  const fundsOk = funds.status === 'done';
  const balance = funds.balanceFlop !== undefined ? formatFlopNumber(funds.balanceFlop, locale) : undefined;
  const min = formatFlopNumber(funds.minFlop, locale);
  const balanceSummary =
    funds.status === 'busy'
      ? t(funds.busyKey ?? 'chat.funds.checking')
      : balance === undefined
        ? undefined
        : t(fundsOk ? 'chat.funds.ok' : 'chat.funds.short', { b: balance, min });
  // The faucet closed (GET /limits): the button cannot be pressed, and the step says why (read again every minute)
  const closedKey = fundsOk || funds.status === 'busy' ? undefined : faucetClosedKey(faucet);
  const fundsSummary = closedKey ? [balanceSummary, t(closedKey)].filter(Boolean).join(' ') : balanceSummary;
  const sep = locale === 'ja' ? '' : ' ';
  const grant = faucet?.grantFlop
    ? sep +
      t('chat.funds.grant', { g: formatFlopNumber(faucet.grantFlop, locale) }) +
      (faucet.needsSpend ? sep + t('chat.funds.needsSpend') : '')
    : '';
  // No miner on this network yet (testnet before its first miners): the step says so and nothing connects
  const noMiner = LISTED_MINERS.length === 0;
  return (
    <div className="chat__welcome chat__welcome--setup">
      {picker}
      <h1>{t('chat.direct.setupTitle')}</h1>
      <p>{t('chat.direct.setupLead')}</p>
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
          body={t('chat.direct.fundsBody', { min }) + grant}
          summary={fundsSummary}
          action={
            funds.status === 'error' && funds.errorKey === 'chat.funds.errCheckWallet' ? (
              <button className="btn btn--quiet" type="button" onClick={() => void rail.refresh()}>
                {t('chat.funds.recheck')}
              </button>
            ) : funds.status === 'todo' || funds.status === 'error' ? (
              <button className="btn" type="button" disabled={Boolean(closedKey)} onClick={() => void rail.fund()}>
                {t('chat.funds.button')}
              </button>
            ) : null
          }
        />
        {direct && noMiner ? (
          <li className="setup-step" data-step="direct" data-status="todo">
            <div className="setup-step__head">
              <span className="setup-step__n" aria-hidden="true">
                3
              </span>
              <h2 className="setup-step__title">{t('chat.direct.minerTitle')}</h2>
            </div>
            <p className="setup-step__summary" data-el="no-miner">
              {t('chat.direct.noMiner')}
            </p>
          </li>
        ) : direct ? (
          <SetupStep
            n={3}
            name="direct"
            current={fundsOk}
            step={direct}
            title={t('chat.direct.minerTitle')}
            body={t('chat.direct.minerBody')}
            choice={rail.route ? <MinerChoices route={rail.route} disabled={!fundsOk} /> : null}
            // Connecting runs by itself (a toast says so) and the input opens when it is done: no button but "Try again"
            summary={direct.status === 'busy' ? t(direct.busyKey ?? 'chat.direct.connecting') : undefined}
            action={
              fundsOk && direct.status === 'error' ? (
                <button className="btn" type="button" onClick={() => void rail.claim('simple')}>
                  {t('chat.direct.retry')}
                </button>
              ) : null
            }
            extra={<span className="hint">{t('chat.direct.fees')}</span>}
            more={
              <details className="setup-step__more" data-el="direct-more">
                <summary>{t('chat.direct.how')}</summary>
                <p>{t('chat.direct.howBody')}</p>
                <p>{t('chat.direct.howClose')}</p>
              </details>
            }
          />
        ) : null}
      </ol>
      <p className="hint">{t('chat.setupNote')}</p>
    </div>
  );
}
