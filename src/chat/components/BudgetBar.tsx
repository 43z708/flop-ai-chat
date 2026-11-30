import { useState, type ReactNode } from 'react';
import { Spinner } from './Loading';
import { useT } from '../hooks/contexts';
import { formatFlopNumber, meterRatio, timeLeft, type Budget, type PaymentRail, type RailState } from '../payment';
import type { RecentResult as Recent } from '../failure';
import { RecentResult } from './RecentResult';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';
import { formatPlanck } from '../wallet';

/**
 * State of the payment source. Always shown above the chat while logged in. Before receiving and after ending, it still shows a meter at 0 remaining.
 * Only the remaining number and the meter are made prominent. The explanation appears when "About payment methods" is opened.
 * Even if the payment source changes (wallet payment), this component looks only at Budget and RailState
 */
export function BudgetBar({
  picker,
  budget,
  state,
  wallet,
  left,
  now,
  locale,
  modelDownAt,
  recent,
}: {
  modelDownAt?: number | null;
  recent?: Recent;
  picker: ReactNode;
  budget: Budget;
  state: RailState;
  wallet?: PaymentRail['wallet'];
  left?: number;
  now: number;
  locale: string;
}) {
  const t = useT();
  const time = state.status === 'ready' && budget.expiresAt !== undefined ? timeLeft(budget.expiresAt, now) : undefined;
  const remaining = budget.remainingFlop;
  const ratio = meterRatio(remaining, budget.initialFlop);
  const direct = budget.direct;
  const isWallet = budget.source === 'wallet';
  const meterNote = isWallet
    ? undefined
    : state.status === 'setup'
      ? t('chat.meter.none')
      : state.status === 'ended'
        ? t('chat.meter.ended')
        : undefined;
  const directMiner = direct?.minerId ? LISTED_MINERS.find((m) => m.id === direct.minerId) : undefined;
  const settlement = direct?.settlement;
  const settlementText =
    !settlement || settlement.status === 'none'
      ? undefined
      : settlement.status === 'settled'
        ? t('chat.direct.settled', { p: formatPlanck(settlement.paidPlanck, locale) })
        : t(`chat.direct.${settlement.status}`, { p: formatPlanck(settlement.lockedPlanck, locale) });
  // Collapse the $FLOP balance; closed, the bar is one slim line (chat.css)
  const [open, setOpen] = useState(false);
  // The payment method is always named at the start of the bar; "Change" opens the same cards as the setup steps
  const [payOpen, setPayOpen] = useState(false);
  // Choosing a method closes the cards (reset while rendering when the source changes; React's pattern for state from props)
  const [paySource, setPaySource] = useState(budget.source);
  if (paySource !== budget.source) {
    setPaySource(budget.source);
    setPayOpen(false);
  }
  return (
    <div
      className={open ? 'chat__status budget is-open' : 'chat__status budget'}
      data-source={budget.source}
      data-state={state.status}
    >
      <div className="budget__pay" data-el="pay-current">
        <span className="budget__pay-label">{t('chat.pay.label')}</span>
        <strong>{t(`chat.source.${budget.source}`)}</strong>
        <button
          type="button"
          className="budget__pay-switch"
          aria-expanded={payOpen}
          aria-controls="budget-pay"
          onClick={() => setPayOpen((o) => !o)}
        >
          {t(payOpen ? 'chat.pay.close' : 'chat.pay.switch')}
        </button>
      </div>
      {payOpen ? (
        <div className="budget__pay-panel" id="budget-pay">
          {picker}
        </div>
      ) : null}
      <div className="budget__top">
        <div className="budget__figure">
          <span className="budget__label">
            {t(isWallet ? 'chat.wallet' : 'chat.meter.label')}
            <span className="budget__net" data-el="network" title={t('chat.network', { net: t('net.name') })}>
              {t('net.name')}
            </span>
          </span>
          <span className="budget__value">
            <strong data-el="budget-remaining">
              {remaining !== undefined ? formatFlopNumber(remaining, locale) : '…'}
            </strong>
            {budget.initialFlop !== undefined ? (
              <span className="budget__of">/ {formatFlopNumber(budget.initialFlop, locale)}</span>
            ) : null}
            <span className="budget__unit">{isWallet ? '$FLOP' : 'FLOP'}</span>
            {meterNote ? <span className="budget__note">{meterNote}</span> : null}
          </span>
          {isWallet ? null : (
            <span
              className="budget__meter"
              role="meter"
              aria-label={t('chat.meter.label')}
              aria-valuemin={0}
              aria-valuemax={budget.initialFlop ?? 0}
              aria-valuenow={remaining ?? 0}
            >
              <span
                ref={(el) => {
                  if (el) el.style.width = `${(ratio * 100).toFixed(2)}%`;
                }}
              />
            </span>
          )}
          {budget.source === 'allowance' ? (
            <span className="budget__unit-note" id="budget-unit">
              {t('chat.meter.unit')}
            </span>
          ) : null}
        </div>
        <dl className="budget__facts">
          {time ? (
            <div>
              <dt>{t('chat.endsIn')}</dt>
              <dd>
                {time.h > 0
                  ? t('chat.hm', { h: String(time.h), m: String(time.m) })
                  : t('chat.m', { m: String(time.m) })}
              </dd>
            </div>
          ) : null}
          {budget.rate && left !== undefined ? (
            <div>
              <dt>{t('chat.sendsLeft')}</dt>
              <dd>{t('chat.sendsOf', { n: String(left), max: String(budget.rate.max) })}</dd>
            </div>
          ) : null}
          {/* The miner of the open channel, or the settlement still running (the destination itself is above the input) */}
          {direct && (directMiner || settlementText) ? (
            <div data-el="direct-miner">
              <dt>{t('chat.direct.miner')}</dt>
              <dd>
                {directMiner ? t('chat.direct.minerName', { op: directMiner.operator }) : t('chat.route.auto')}
                {directMiner?.authorInvolved ? (
                  <span className="budget__sub budget__sub--line" data-el="author-involved">
                    {t('chat.direct.authorInvolved')}
                  </span>
                ) : null}
                {settlementText ? (
                  <span
                    className="budget__sub budget__sub--line"
                    data-el="settlement"
                    data-status={settlement?.status}
                    role="status"
                  >
                    {settlementText}
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
          {budget.model ? (
            <div>
              <dt>{t('chat.model')}</dt>
              <dd>
                <code>{budget.model}</code>
                {budget.toolsDropped ? (
                  <span className="budget__sub budget__sub--line" data-el="tools-dropped">
                    {t('chat.toolsDropped')}
                  </span>
                ) : null}
                {recent ? (
                  <RecentResult
                    live={false}
                    recent={recent}
                    className="budget__sub budget__sub--line budget__sub--error"
                  />
                ) : null}
              </dd>
            </div>
          ) : null}
          {budget.source === 'allowance' ? (
            <div
              className="budget__wallet"
              id="budget-wallet"
              data-error={wallet?.status === 'error' ? 'true' : undefined}
              title={t('chat.walletNote')}
            >
              <dt>{t('chat.wallet')}</dt>
              <dd>
                <span className="budget__wallet-row">
                  <span data-el="wallet-balance">
                    {wallet?.flop !== undefined
                      ? t('chat.walletValue', { b: formatFlopNumber(wallet.flop, locale) })
                      : '…'}
                  </span>
                  {wallet ? (
                    <button
                      type="button"
                      className="budget__refresh"
                      data-el="wallet-refresh"
                      onClick={wallet.refresh}
                      disabled={wallet.status === 'loading'}
                      aria-label={t('chat.walletRefresh')}
                      title={t('chat.walletRefresh')}
                    >
                      {wallet.status === 'loading' ? (
                        <Spinner tone="ink" />
                      ) : (
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                          <path
                            d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </button>
                  ) : null}
                </span>
                {wallet?.status === 'error' ? (
                  <span className="budget__sub budget__sub--line budget__sub--error" role="status">
                    {t('chat.walletError')}{' '}
                    <button type="button" className="budget__retry" onClick={wallet.refresh}>
                      {t('chat.walletRetry')}
                    </button>
                  </span>
                ) : (
                  <span className="budget__sub budget__sub--line">{t('chat.walletSub')}</span>
                )}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      {/* Inside the model column it would stretch the balance column vertically, so put it in one line under the fact rows */}
      {budget.model && budget.listed === false && !modelDownAt ? (
        <p className="budget__alert" data-el="model-unlisted" role="status">
          <strong>{t('chat.modelUnlistedTitle')}</strong>
          {t('chat.modelUnlisted')}
        </p>
      ) : null}
      {/* Only credits have more to show (the $FLOP balance and the unit); with direct payment the balance is the figure itself */}
      {isWallet ? null : (
        <button
          className="budget__toggle"
          type="button"
          aria-expanded={open}
          aria-controls="budget-wallet budget-unit"
          onClick={() => setOpen((o) => !o)}
        >
          {t(open ? 'chat.budgetLess' : 'chat.budgetMore')}
        </button>
      )}
    </div>
  );
}
