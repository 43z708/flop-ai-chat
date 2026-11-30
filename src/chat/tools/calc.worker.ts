// Run the calculation in a thread separate from the UI. Even a heavy expression (deep recursion, etc.) does not freeze the tab, and calculate.ts terminates it on timeout.
import { makeEvaluator } from './calc';

const evaluate = makeEvaluator();
self.onmessage = (e: MessageEvent<{ id: number; expr: string }>) => {
  const { id, expr } = e.data;
  try {
    self.postMessage({ id, result: evaluate(expr) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : 'error' });
  }
};
