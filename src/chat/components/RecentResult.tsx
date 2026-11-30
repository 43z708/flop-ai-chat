import { useLocale, useT } from '../hooks/contexts';
import type { RecentResult as Recent } from '../failure';
import { shortTime } from '../../lib/format';

/** A small line: the last send in this browser that ended in an error on FLOP's side, and the last answer that came back. Gone after the next answer. */
/** `live` makes it a status region: only one of the places that show it should be, so it is read out once */
export function RecentResult({
  recent,
  className,
  live = true,
}: {
  recent: Recent;
  className?: string;
  live?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  if (recent.refusedAt === null) return null;
  return (
    <p className={className ?? 'hint recent'} data-el="recent-result" role={live ? 'status' : undefined}>
      {t('chat.recent.refused', { t: shortTime(locale, recent.refusedAt) })}
      {recent.answeredAt !== null ? ` ${t('chat.recent.answered', { a: shortTime(locale, recent.answeredAt) })}` : ''}
    </p>
  );
}
