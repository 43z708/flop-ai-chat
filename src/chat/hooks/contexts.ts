// Values shared by the UI components (strings, language, the user's messages in the conversation) and useT, which looks up strings.
import { createContext, useContext } from 'react';
import type { Upstream } from '../upstream';

export type Strings = Record<string, string>;
export const StringsContext = createContext<Strings>({});
export const LocaleContext = createContext('en');
/** The user's messages in the current conversation (used to decide whether links in answers may be made clickable) */
export const UserTextsContext = createContext<string[]>([]);

export const useLocale = () => useContext(LocaleContext);

export const useT = () => {
  const str = useContext(StringsContext);
  return (k: string, vars: Record<string, string> = {}) =>
    (str[k] ?? k).replace(/\{(\w+)\}/g, (_, v: string) => vars[v] ?? '');
};

/** The current FLOP-side state (read from before login, shown before the heavy steps). ChatApp creates the value with useUpstream() and passes it down */
export const UpstreamContext = createContext<Upstream>({
  tools: { kind: 'checking' },
  models: { kind: 'checking' },
  recheck: () => undefined,
  ensure: () => undefined,
});
export const useUpstreamContext = () => useContext(UpstreamContext);
