import { useT } from '../hooks/contexts';

export const endedText = {
  exhausted: 'chat.endedExhausted',
  expired: 'chat.endedExpired',
  revoked: 'chat.endedRevoked',
} as const;

export function EndedBody({ reason }: { reason: keyof typeof endedText }) {
  const t = useT();
  return (
    <>
      <p>{t(endedText[reason])}</p>
      <p>{t('chat.endedNewKey')}</p>
      <div className="row">
        <button className="btn btn--quiet" type="button" data-open-login="create">
          {t('chat.endedCreate')}
        </button>
      </div>
      <p className="hint">{t('chat.endedHistory')}</p>
    </>
  );
}

/** Shown above the input when credits ended while the conversation is open */
export function EndedNotice({ reason }: { reason: keyof typeof endedText }) {
  const t = useT();
  return (
    <div className="chat__ended" role="status">
      <strong>{t('chat.endedTitle')}</strong>
      <EndedBody reason={reason} />
    </div>
  );
}
