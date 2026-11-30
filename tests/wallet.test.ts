import { describe, expect, it } from 'vitest';
import { directFailureOf, formatPlanck, settlementOf } from '../src/chat/wallet';

describe('settlement state', () => {
  it('reads a close report', () => {
    expect(settlementOf({ debited: 0n, unresolved: 0, orphaned: 0 }, 1)).toEqual({ status: 'none' });
    expect(settlementOf({ debited: 5n, unresolved: 0, orphaned: 0 }, 1)).toEqual({
      status: 'settled',
      paidPlanck: 5n,
      at: 1,
    });
    expect(settlementOf({ debited: 5n, unresolved: 1, orphaned: 0 }, 1)).toMatchObject({ status: 'unsettled' });
    expect(settlementOf({ debited: 5n, unresolved: 0, orphaned: 1 }, 1)).toMatchObject({ status: 'unsettled' });
  });
});

describe('direct failures', () => {
  const coded = (code: string) => Object.assign(new Error(code), { code });
  it('names each kind', () => {
    expect(directFailureOf(coded('JOURNAL_LOCKED'))).toMatchObject({ key: 'chat.direct.errLocked', reopen: true });
    expect(directFailureOf(coded('BUDGET_EXCEEDED')).key).toBe('chat.direct.errBudget');
    expect(directFailureOf(coded('SPENDING_FROZEN')).key).toBe('chat.direct.errFrozen');
    expect(directFailureOf(coded('TURN_TOO_LARGE'))).toMatchObject({ key: 'chat.direct.errTooLarge', reopen: false });
    expect(directFailureOf(coded('MINER_NO_ACK'))).toMatchObject({ key: 'chat.direct.errNoAck', reopen: false });
    expect(directFailureOf(new Error('1010: Invalid Transaction: Inability to pay some fees'))).toMatchObject({
      key: 'chat.direct.errFunds',
      funds: true,
    });
    expect(directFailureOf(Object.assign(new Error('refused to sign: a tip'), { name: 'SignRefusedError' })).key).toBe(
      'chat.direct.errRefused',
    );
    // SDK 0.13.1's own words (compute-channel/flop-submitter.js)
    for (const m of [
      "the RPC node's finalized head is 30.7 s old (limit 16 s, a quarter of the 64-block spend era); the node lags or this machine's clock is off. Refusing to sign a spend",
      'finality lags too far behind the best block to sign a spend',
    ])
      expect(directFailureOf(new Error(m)).key).toBe('chat.direct.errChainSlow');
    expect(directFailureOf(new TypeError('Failed to fetch')).key).toBe('chat.direct.errMiner');
    expect(directFailureOf(new Error('something else')).key).toBe('chat.direct.errTurn');
  });
});

describe('planck display', () => {
  it('shows two significant digits of FLOP', () => {
    expect(formatPlanck(0n, 'en')).toBe('0');
    expect(formatPlanck(160_433_152n, 'en')).toBe('0.00000000016');
    expect(formatPlanck(10n ** 18n, 'en')).toBe('1');
  });
});
