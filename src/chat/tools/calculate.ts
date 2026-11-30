// calculate (mathjs; computes only inside the browser; no eval or new Function).
// In the browser it runs inside calc.worker.ts, and on timeout the whole Worker is stopped (a heavy expression must not freeze the tab).
import { tool } from 'ai';
import { z } from './schema';
import { ToolRefusal } from './errors';
import { clip } from './text';
import type { ToolContext } from './types';

/** Time limit for a calculation. When exceeded, the whole Worker is stopped */
const CALC_TIMEOUT_MS = 2_000;
let calcWorker: Worker | undefined;
let calcSeq = 0;
let inThread: ((expr: string) => string) | undefined;
/** Evaluate an expression. In the browser it runs in a Worker, and on timeout it is stopped and recreated (a heavy expression must not freeze the tab) */
export async function evaluateMath(expression: string): Promise<string> {
  if (typeof Worker === 'undefined') {
    // For unit tests (Node). Not used in the browser
    inThread ??= (await import('./calc')).makeEvaluator();
    return inThread(expression);
  }
  calcWorker ??= new Worker(new URL('./calc.worker.ts', import.meta.url), { type: 'module' });
  const worker = calcWorker;
  const id = ++calcSeq;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.terminate();
      if (calcWorker === worker) calcWorker = undefined;
      reject(new Error(`took longer than ${CALC_TIMEOUT_MS / 1000} s`));
    }, CALC_TIMEOUT_MS);
    const onMessage = (e: MessageEvent<{ id: number; result?: string; error?: string }>) => {
      if (e.data.id !== id) return;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      if (e.data.error !== undefined) reject(new Error(e.data.error));
      else resolve(String(e.data.result));
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ id, expr: expression });
  });
}

export const calculateTool = (ctx: ToolContext) =>
  tool({
    description:
      'Calculate exactly instead of doing math in your head. Supports arithmetic, powers, sqrt, log, trigonometry, percentages and unit conversion, for example "1.08^10 * 5000", "sqrt(2)", "120 km/h to m/s", "5 feet to cm".',
    inputSchema: z.object({ expression: z.string().min(1).max(300) }),
    execute: async ({ expression }, { toolCallId }) =>
      ctx.traced(
        toolCallId,
        'calculate',
        expression,
        async () => {
          try {
            return { value: { expression, result: await evaluateMath(expression) } };
          } catch (e) {
            throw new ToolRefusal(`Could not calculate: ${e instanceof Error ? clip(e.message, 200) : 'error'}`);
          }
        },
        'mathjs',
      ),
  });
