// Setup of the calculation (mathjs). In the browser it runs inside calc.worker.ts, and on timeout the whole Worker is stopped (calculate.ts).
// The official "for safety" procedure: make it impossible for an expression to load function definitions or nest evaluation. No eval or new Function.
import { all, create, format } from 'mathjs';

/** Limit on the characters of a calculation result (a result that is too large is refused) */
export const MAX_CALC_CHARS = 2_000;

export function makeEvaluator(): (expr: string) => string {
  // mathjs types `all` as possibly undefined (destructured from a Record); it is always defined at runtime
  if (!all) throw new Error('mathjs factories are missing');
  const math = create(all);
  const evaluate = math.evaluate.bind(math);
  const off = () => {
    throw new Error('disabled');
  };
  // Also disable functions that create large matrices or arrays (so an instruction hidden in a tool result cannot exhaust memory). It disables import itself, so pass it in one call
  const big = [
    'ones',
    'zeros',
    'range',
    'identity',
    'random',
    'randomInt',
    'pickRandom',
    'sparse',
    'diag',
    'kron',
    'resize',
    'combinations',
    'permutations',
  ];
  math.import(
    {
      import: off,
      createUnit: off,
      reviver: off,
      evaluate: off,
      parse: off,
      simplify: off,
      derivative: off,
      resolve: off,
      ...Object.fromEntries(big.map((k) => [k, off])),
    },
    { override: true },
  );
  return (expr) => {
    const out = format(evaluate(expr), { precision: 14 });
    if (out.length > MAX_CALC_CHARS) throw new Error('result too large');
    return out;
  };
}
