// Paying a miner directly starts here: once the method is ready, a dialog asks which miner to use. Choosing one
// deposits with it and sends one test message (not shown in the chat), with the steps in the overlay
// (DepositOverlay). Messages can be sent only once that is done, so the dialog stays until a miner is chosen.
import { useEffect, useRef } from 'react';
import { useLocale, useT } from '../hooks/contexts';
import type { PaymentRail } from '../payment';
import { formatPlanck } from '../wallet';
import { MinerChoices } from './MinerRoute';

export function MinerDialog({ route }: { route: NonNullable<PaymentRail['route']> }) {
  const t = useT();
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }, []);
  return (
    <div className="deposit-overlay" data-el="miner-dialog">
      <div
        ref={box}
        className="deposit-overlay__sheet miner-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="miner-dialog-title"
      >
        <h2 id="miner-dialog-title">{t('chat.start.title')}</h2>
        <p className="deposit-overlay__note">
          {t('chat.start.lead', { p: route.caps ? formatPlanck(route.caps.channelPlanck, locale) : '…' })}
        </p>
        <MinerChoices route={route} label={false} onStart={(c) => route.begin(c)} />
      </div>
    </div>
  );
}
