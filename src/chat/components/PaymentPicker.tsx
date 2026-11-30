import { useId } from 'react';
import { useLocale, useT } from '../hooks/contexts';
import type { PaymentSource } from '../payment';
import { PAYMENT_METHODS } from '../rails';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';

/**
 * Payment method choice, as one card per method with what differs: who picks the miner, and what is paid. Shown at the top
 * of the setup steps (every width) and from "Change" in the bar. Unusable methods stay visible and are not pressable
 * (enabling one in rails.ts is all it takes). The card for direct payment carries the author disclosure of its miners.
 */
export function PaymentPicker({
  value,
  onChange,
  disabled,
}: {
  value: PaymentSource;
  onChange: (s: PaymentSource) => void;
  disabled: boolean;
}) {
  const t = useT();
  // Sentences are joined with a space in English and directly in Japanese
  const gap = useLocale() === 'ja' ? '' : ' ';
  // The cards can be on screen twice (the setup steps and the bar), so the label id is per instance
  const label = useId();
  // Phase 1 lists one operator's miners only (docs/architecture.md, "Channel rotation and miner choice")
  const operators = [...new Set(LISTED_MINERS.map((m) => m.operator))];
  const only = operators.length === 1 ? LISTED_MINERS[0] : undefined;
  const involved = LISTED_MINERS.some((m) => m.authorInvolved);
  return (
    <div className="modes pay-choice">
      <p className="modes__label" id={label}>
        {t('chat.pay.title')}
      </p>
      <div className="modes__list" role="radiogroup" aria-labelledby={label}>
        {PAYMENT_METHODS.map((m) => (
          <button
            key={m.source}
            type="button"
            role="radio"
            className="mode pay-method"
            data-source={m.source}
            aria-checked={m.source === value}
            disabled={!m.available || disabled}
            onClick={() => m.available && m.source !== value && onChange(m.source)}
          >
            <span className="mode__title">{t(`chat.source.${m.source}`)}</span>
            <span className="mode__note">{t(`chat.sourceNote.${m.source}`)}</span>
            {m.source === 'wallet' && m.available && (only || involved) ? (
              <span className="mode__note" data-el="pay-miners">
                {only ? t('chat.pay.onlyMiner', { op: only.operator }) : null}
                {involved ? (
                  <>
                    {only ? gap : null}
                    <span data-el="author-involved">{t('chat.pay.authorInvolved')}</span>
                  </>
                ) : null}
              </span>
            ) : null}
            {!m.available ? <span className="mode__state">{t(`chat.pay.unavailable.${m.source}`)}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
