import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { CLOSE_SIDE_EVENT } from '../../lib/site';
import { useT } from '../hooks/contexts';
import type { ThreadData } from '../store';

/** Close the phone drawer after a choice in it (scripts/app-shell.ts). */
function closeSide() {
  document.dispatchEvent(new Event(CLOSE_SIDE_EVENT));
}

/**
 * The chat history list and "New chat", drawn into the page's sidebar (#chat-side-root in components/Chat.astro, a
 * drawer on phones). Without that element (tests) it renders in place.
 */
export function HistorySidebar({
  threads,
  currentId,
  running,
  persistent,
  wallet,
  locale,
  onNew,
  onSelect,
  onRemove,
}: {
  threads: ThreadData[];
  currentId: string | undefined;
  running: boolean;
  persistent: boolean;
  /** A wallet account: its history key is kept in this browser, not made from a secret key */
  wallet: boolean;
  locale: string;
  onNew: () => void;
  onSelect: (thread: ThreadData) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }), [locale]);
  const body = (
    <div className="chat__side" aria-label={t('chat.history')} role="group">
      <div className="chat__side-top">
        <button
          className="btn btn--quiet btn--small chat__new"
          type="button"
          onClick={() => {
            onNew();
            closeSide();
          }}
          disabled={running}
        >
          {t('chat.new')}
        </button>
      </div>
      <div className="chat__side-body" id="chat-history">
        <h2 className="chat__side-title">{t('chat.history')}</h2>
        {threads.length === 0 ? (
          <p className="hint">{t('chat.noHistory')}</p>
        ) : (
          <ul className="chat__threads">
            {threads.map((th) => (
              <li key={th.id} className={th.id === currentId ? 'is-current' : undefined}>
                <button
                  type="button"
                  className="chat__thread"
                  onClick={() => {
                    if (running) return;
                    onSelect(th);
                    closeSide();
                  }}
                  aria-current={th.id === currentId ? 'true' : undefined}
                >
                  <span className="chat__thread-title">{th.title}</span>
                  <span className="chat__thread-date">{dateFmt.format(th.updatedAt)}</span>
                </button>
                <button
                  type="button"
                  className="chat__thread-del"
                  onClick={() => onRemove(th.id)}
                  disabled={running}
                  aria-label={t('chat.delete')}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        {persistent ? (
          <p className="hint chat__side-note">{t(wallet ? 'chat.historyNoteWallet' : 'chat.historyNote')}</p>
        ) : null}
      </div>
      {/* The notice for when history is not saved shows even when collapsed */}
      {persistent ? null : <p className="hint chat__side-note">{t('chat.historyMemory')}</p>}
    </div>
  );
  const host = typeof document === 'undefined' ? null : document.getElementById('chat-side-root');
  return host ? createPortal(body, host) : body;
}
