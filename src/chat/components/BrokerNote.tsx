import { useBrokerWarning } from '../hooks/useBrokerWarning';
import { useLocale, useT } from '../hooks/contexts';
import { agoText, dateTime, shortTime } from '../../lib/format';

/** One line from FLOP's public record when the gateway has not opened a connection to a miner for a long time. Nothing otherwise. */
export function BrokerNote({ answeredAt = null }: { answeredAt?: number | null }) {
  const t = useT();
  const locale = useLocale();
  const w = useBrokerWarning(answeredAt);
  if (!w) return null;
  return (
    <p className="hint broker-note" data-el="broker-note">
      {t('chat.broker.old', {
        dt: dateTime(locale, w.openedAt),
        ago: agoText(w.ageMs, locale),
        t: shortTime(locale, w.readAt),
      })}
    </p>
  );
}
