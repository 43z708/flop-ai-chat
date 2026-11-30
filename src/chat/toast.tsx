// Short notices that come and go (toasts): a step that runs by itself, a result, a failure that needs no button.
// Anything that needs a choice stays in the page. The text is rendered as text (never HTML).
import { useSyncExternalStore } from 'react';
import { Spinner } from './components/Loading';

export type ToastKind = 'info' | 'busy' | 'ok' | 'error';

export interface Toast {
  /** The same id replaces the earlier toast (a step that moves on: busy -> ok) */
  id: string;
  kind: ToastKind;
  text: string;
  /** ms before it goes by itself; busy toasts stay until replaced or dismissed */
  duration?: number;
  /** One button (such as "Undo"); pressing it closes the toast */
  action?: { label: string; run: () => void };
  /** Called once when the toast goes without its action pressed (timed out, closed or replaced) */
  onExpire?: () => void;
  /** 'setup': the same news is in the setup steps, so it shows only while they are off screen (setSetupOnScreen) */
  scope?: 'setup';
}

const DEFAULT_MS: Record<ToastKind, number> = { info: 4000, busy: 0, ok: 4000, error: 7000 };
const MAX = 3;

let toasts: readonly Toast[] = [];
let visible: readonly Toast[] = [];
let setupOnScreen = false;
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let seq = 0;

function emit() {
  visible = setupOnScreen ? toasts.filter((x) => x.scope !== 'setup') : toasts;
  for (const l of listeners) l();
}

/** Remove every toast (the login ended or changed: nothing from it stays, and no "Undo" outlives it). */
export function clearToasts(): void {
  for (const id of timers.keys()) clearTimeout(timers.get(id));
  timers.clear();
  toasts = [];
  emit();
}

/** Whether the setup steps are on screen: toasts that repeat them stay hidden meanwhile. */
export function setSetupOnScreen(on: boolean): void {
  if (setupOnScreen === on) return;
  setupOnScreen = on;
  emit();
}

/** Show a toast (or replace the one with the same id). Returns its id. */
export function toast(t: Omit<Toast, 'id'> & { id?: string }): string {
  const id = t.id ?? `t${String(++seq)}`;
  const next: Toast = { ...t, id };
  const before = toasts.find((x) => x.id === id);
  const kept = [...toasts.filter((x) => x.id !== id), next];
  // The oldest go first when there are too many; each one's onExpire still runs
  const dropped = kept.slice(0, Math.max(0, kept.length - MAX));
  toasts = kept.slice(-MAX);
  before?.onExpire?.();
  for (const d of dropped) {
    clearTimeout(timers.get(d.id));
    timers.delete(d.id);
    d.onExpire?.();
  }
  clearTimeout(timers.get(id));
  timers.delete(id);
  const ms = t.duration ?? (t.action ? 6000 : DEFAULT_MS[t.kind]);
  if (ms > 0)
    timers.set(
      id,
      setTimeout(() => dismissToast(id), ms),
    );
  emit();
  return id;
}

export function dismissToast(id: string, acted = false): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const gone = toasts.find((x) => x.id === id);
  if (!gone) return;
  toasts = toasts.filter((x) => x.id !== id);
  emit();
  if (!acted) gone.onExpire?.();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const snapshot = () => visible;

/** Where toasts appear: the top of the conversation, under the payment bar, one under another. */
export function Toaster({ closeLabel }: { closeLabel: string }) {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  return (
    <div className="toasts" aria-live="polite" data-el="toasts">
      {list.map((x) => (
        <div key={x.id} className="toast" data-kind={x.kind} role={x.kind === 'error' ? 'alert' : 'status'}>
          {x.kind === 'busy' ? <Spinner /> : null}
          <p className="toast__text">{x.text}</p>
          {x.action ? (
            <button
              type="button"
              className="toast__act"
              onClick={() => {
                dismissToast(x.id, true);
                x.action?.run();
              }}
            >
              {x.action.label}
            </button>
          ) : null}
          {x.kind === 'busy' ? null : (
            <button type="button" className="toast__x" aria-label={closeLabel} onClick={() => dismissToast(x.id)}>
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
