// Display settings remembered in this browser (localStorage, like the theme). Each holds one word only, allowed by
// AGENTS.md Critical rule 1 (4):
// - flop-ai-chat:tools    the tools switch under the input: "on" or "off" (default)
// - flop-ai-chat:payment  the payment method picked last: "wallet" (pay a miner directly; default) or "allowance"
// Storage that cannot be read or written (private mode, blocked) leaves each setting working for this page only.
// The tools switch follows other tabs; the payment method is read once per page (usePaymentPref).
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { PaymentSource } from './payment';

export const TOOLS_PREF_KEY = 'flop-ai-chat:tools';
export const PAYMENT_PREF_KEY = 'flop-ai-chat:payment';

interface Pref<T> {
  read: () => T;
  write: (v: T) => void;
  subscribe: (l: () => void) => () => void;
  fallback: T;
}

function pref<T>(key: string, fallback: T, parse: (raw: string | null) => T, show: (v: T) => string): Pref<T> {
  const listeners = new Set<() => void>();
  let memory: { v: T } | undefined;
  const read = () => {
    if (memory) return memory.v;
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return fallback;
    }
  };
  const write = (v: T) => {
    memory = { v };
    try {
      localStorage.setItem(key, show(v));
    } catch {
      // Not remembered after a reload; this page still follows the setting
    }
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    // Another tab changed it
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return;
      memory = undefined;
      l();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(l);
      window.removeEventListener('storage', onStorage);
    };
  };
  return { read, write, subscribe, fallback };
}

// Off unless turned on: an answer with tools takes several round trips, each slow on testnet (2026-12-01)
const tools = pref(
  TOOLS_PREF_KEY,
  false,
  (raw) => raw === 'on',
  (on) => (on ? 'on' : 'off'),
);

const payment = pref<PaymentSource>(
  PAYMENT_PREF_KEY,
  'wallet',
  (raw) => (raw === 'allowance' ? 'allowance' : 'wallet'),
  (v) => v,
);

function usePref<T>(p: Pref<T>): [T, (v: T) => void] {
  const v = useSyncExternalStore(p.subscribe, p.read, () => p.fallback);
  const set = useCallback((x: T) => p.write(x), [p]);
  return [v, set];
}

export const readToolsPref = tools.read;
export const writeToolsPref = tools.write;
/** The tools switch and a setter (shared by every component; follows other tabs). */
export const useToolsPref = (): [boolean, (on: boolean) => void] => usePref(tools);

export const readPaymentPref = payment.read;

/**
 * The payment method picked last (paying a miner directly until the user picks credits) and a setter. Read once when
 * the page opens and written on each pick, without following other tabs: switching there must not close this tab's
 * channel (a new one costs another deposit).
 */
export function usePaymentPref(): [PaymentSource, (s: PaymentSource) => void] {
  const [v, setV] = useState<PaymentSource>(payment.read);
  const set = useCallback((s: PaymentSource) => {
    setV(s);
    payment.write(s);
  }, []);
  return [v, set];
}
