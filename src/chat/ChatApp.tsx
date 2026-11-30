// The screen for chatting with FLOP miners. The UI is built from assistant-ui (MIT) primitives with this site's CSS.
// - Inference is sent from the browser directly to api.flop.network. It does not go through this site's server.
// - Model responses are external data. Markdown is rendered with react-markdown, and raw HTML is not interpreted (components/Messages.tsx).
// - History and the bearer are encrypted with the login's key and stored only in this browser (src/chat/store.ts).
// This file is only the entry point that switches screens by login state. Components are in components/, state and side effects in hooks/.
import { useEffect, useState } from 'react';
import { loadSession, onSessionChange, type Session } from '../lib/flop/session';
import { ChatSession } from './components/ChatSession';
import { LoggedOut } from './components/LoggedOut';
import { LocaleContext, StringsContext, UpstreamContext, type Strings } from './hooks/contexts';
import { useUpstream } from './hooks/useUpstream';
import { Loading } from './components/Loading';

export function ChatApp({ strings, locale }: { strings: Strings; locale: string }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    void loadSession().then(setSession);
    return onSessionChange(setSession);
  }, []);
  // State on the FLOP side (whether search credits can likely be received now). Read from before login and shown before the heavy steps
  const upstream = useUpstream();

  return (
    <StringsContext.Provider value={strings}>
      <LocaleContext.Provider value={locale}>
        <UpstreamContext.Provider value={upstream}>
          {session === undefined ? (
            <div className="chat-empty">
              <Loading />
            </div>
          ) : session === null ? (
            <LoggedOut />
          ) : (
            <ChatSession key={session.address} session={session} locale={locale} />
          )}
        </UpstreamContext.Provider>
      </LocaleContext.Provider>
    </StringsContext.Provider>
  );
}
