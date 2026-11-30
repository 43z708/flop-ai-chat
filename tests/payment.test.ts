import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  AGENT_CLAIM_PATH,
  agentClaimMessage,
  GENESIS,
  faucetLimits,
  fundAndWait,
  ONE_FLOP,
  refusalOutcome,
  requestFaucet,
  type FaucetResult,
} from '../src/lib/flop/chain';
import { createGateway } from '../src/lib/flop/gateway';
import { faucetClosedKey, refusalDetails, waitText } from '../src/lib/faucet-text';
import { NETWORK } from '../src/lib/flop/network';
import { effectiveOffer, OFFER_STALE_MS } from '../src/chat/upstream';
import { formatFlopNumber, sendsLeft, timeLeft } from '../src/chat/payment';
import { json } from './helpers';

const noSleep = async () => {};

function fakeChain(balances: bigint[]) {
  let i = 0;
  return { freeBalance: async () => balances[Math.min(i++, balances.length - 1)]! };
}

describe('fundAndWait (requests the faucet and waits for the balance to rise)', () => {
  it('does not call the faucet when the balance is enough', async () => {
    let called = 0;
    const r = await fundAndWait(fakeChain([2n * ONE_FLOP]), '5A', {
      skipIfAtLeast: ONE_FLOP,
      faucet: async () => (called++, { ok: true }),
      sleep: noSleep,
    });
    expect(r.outcome).toBe('enough');
    expect(called).toBe(0);
  });

  it('re-reads the balance until the funds arrive', async () => {
    const seen: bigint[] = [];
    const r = await fundAndWait(fakeChain([0n, 0n, 0n, ONE_FLOP]), '5A', {
      skipIfAtLeast: ONE_FLOP,
      faucet: async () => ({ ok: true }),
      onBalance: (b) => seen.push(b),
      sleep: noSleep,
    });
    expect(r).toEqual({ outcome: 'arrived', balance: ONE_FLOP });
    expect(seen.at(-1)).toBe(ONE_FLOP);
  });

  it('with no threshold, any increase counts as arrived', async () => {
    const r = await fundAndWait(fakeChain([5n, 5n, 6n]), '5A', { faucet: async () => ({ ok: true }), sleep: noSleep });
    expect(r.outcome).toBe('arrived');
  });

  it('returns the reason for a refusal', async () => {
    const cooldown: FaucetResult = { ok: false, reason: 'cooldown', message: '', retryAfterSeconds: 3600 };
    const r = await fundAndWait(fakeChain([0n]), '5A', { faucet: async () => cooldown, sleep: noSleep });
    expect(r.outcome).toBe('wait');
    expect(r.refusal).toEqual(cooldown);
    const other: FaucetResult = { ok: false, reason: 'http_500', message: '' };
    expect((await fundAndWait(fakeChain([0n]), '5A', { faucet: async () => other, sleep: noSleep })).outcome).toBe(
      'failed',
    );
  });

  it('stops when the user logs out while waiting', async () => {
    let alive = true;
    const r = await fundAndWait(fakeChain([0n]), '5A', {
      faucet: async () => ((alive = false), { ok: true }),
      live: () => alive,
      sleep: noSleep,
    });
    expect(r.outcome).toBe('cancelled');
  });

  it('slow when the funds do not arrive', async () => {
    const r = await fundAndWait(fakeChain([0n]), '5A', {
      faucet: async () => ({ ok: true }),
      tries: 3,
      sleep: noSleep,
    });
    expect(r.outcome).toBe('slow');
  });
});

describe('payment source display', () => {
  it('time left until expiry', () => {
    expect(timeLeft(Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 1, 0, 30))).toEqual({ h: 23, m: 30 });
    expect(timeLeft(1000, 5000)).toEqual({ h: 0, m: 0 });
  });

  it('computes remaining sends from the sends inside the window', () => {
    const rate = { max: 2, windowMs: 60_000 };
    expect(sendsLeft([], rate, 100_000)).toBe(2);
    expect(sendsLeft([50_000], rate, 100_000)).toBe(1);
    expect(sendsLeft([30_000, 50_000], rate, 100_000)).toBe(1); // 30_000 is outside the window
    expect(sendsLeft([50_000, 60_000], rate, 100_000)).toBe(0);
  });

  it('small costs get more digits', () => {
    expect(formatFlopNumber(0.2134, 'en')).toBe('0.213');
    expect(formatFlopNumber(19999.79, 'en')).toBe('19,999.79');
    expect(formatFlopNumber(20000, 'ja')).toBe('20,000');
  });
});

describe('model info', () => {
  it('input and output limits, listing and tool support; the number of price quotes is not read', async () => {
    const body = {
      data: [
        {
          id: 'qwen/qwen3-8b',
          per_request_limits: { prompt_tokens: 15872, completion_tokens: 512 },
          supported_parameters: ['max_tokens', 'tools'],
          'x-flop': { price_sources: [{ miner_address: '5A' }, { miner_address: '5B' }, { miner_address: '5A' }] },
        },
      ],
    };
    const gw = createGateway(async () => json(body));
    expect(await gw.modelInfo('qwen/qwen3-8b')).toEqual({
      completionTokens: 512,
      promptTokens: 15872,
      listed: true,
      tools: true,
    });
    // A model not in the list gets conservative default limits. It also reports that it is not listed (no miner is running it now)
    expect(await gw.modelInfo('other')).toEqual({
      completionTokens: 512,
      promptTokens: 8192,
      listed: false,
      tools: undefined,
    });
  });
});

describe('deciding whether the credits have ended', async () => {
  const { endedReason } = await import('../src/chat/allowance');
  const { GatewayError } = await import('../src/lib/flop/gateway');
  it('tells expired, used up and revoked apart by code', () => {
    expect(endedReason(new GatewayError(401, 'api_key_expired', ''))).toBe('expired');
    expect(endedReason(new GatewayError(403, 'devnet_enrollment_expired', ''))).toBe('expired');
    expect(endedReason(new GatewayError(402, 'devnet_allowance_exhausted', ''))).toBe('exhausted');
    expect(endedReason(new GatewayError(403, 'http_403', ''))).toBe('revoked');
  });
  it('insufficient balance and other reasons do not end it', () => {
    expect(endedReason(new GatewayError(403, 'wallet_unfunded', ''))).toBeUndefined();
    expect(endedReason(new GatewayError(402, 'http_402', ''))).toBeUndefined();
    expect(endedReason(new GatewayError(401, 'invalid_api_key', ''))).toBeUndefined();
    expect(endedReason(new Error('x'))).toBeUndefined();
  });
});

describe('message when credits could not be received', async () => {
  const { setupErrorOf } = await import('../src/chat/allowance');
  const { GatewayError } = await import('../src/lib/flop/gateway');
  it('503 is a FLOP-side outage (retry is fine), the daily limit is also retried later, 429 is retried after waiting', () => {
    expect(setupErrorOf(new GatewayError(503, 'wallet_enrollment_unavailable', ''))).toEqual({
      key: 'chat.errUnavailable',
      retryable: true,
    });
    expect(setupErrorOf(new GatewayError(503, 'http_503', ''))).toEqual({
      key: 'chat.errUnavailable',
      retryable: true,
    });
    expect(setupErrorOf(new GatewayError(503, 'wallet_enrollment_cap_reached', ''))).toEqual({
      key: 'chat.errCap',
      retryable: true,
    });
    expect(setupErrorOf(new GatewayError(429, 'rate_limited', ''))).toEqual({ key: 'chat.errRate', retryable: true });
    expect(setupErrorOf(new Error('network'))).toEqual({ key: 'chat.errSetup', retryable: true });
  });
});

describe('requestFaucet on testnet (a signed agent claim, after checking that the faucet is on testnet)', () => {
  const seed = new Uint8Array(32).fill(7);
  const sign = async (m: Uint8Array) => ed25519.sign(m, seed);

  it('signs flop-faucet-agent/v1|<genesis>|<address>|<nonce> (llms.txt "Get Testnet FLOP", SDK 0.12.0)', () => {
    expect(NETWORK.faucetClaim).toBe('agent-claim');
    // Known vector: the text the SDK's d10AgentClaimMessage builds for this address and nonce
    expect(agentClaimMessage('5Grw', '1764115200000')).toBe(
      'flop-faucet-agent/v1|0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800|5Grw|1764115200000',
    );
    expect(() => agentClaimMessage('5A', '01')).toThrow();
    expect(() => agentClaimMessage('5A', '1'.repeat(20))).toThrow();
  });

  it('does not ask unless the faucet /chain is testnet; then posts the address, nonce and a signature that verifies', async () => {
    const calls: Array<{ path: string; body?: { address: string; nonce: string; signature: string } }> = [];
    const fake = (chain: object) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        calls.push({
          path: u.slice(u.indexOf('/', 8)),
          body: init?.body ? (JSON.parse(String(init.body)) as never) : undefined,
        });
        return json(u.endsWith('/chain') ? chain : { success: true }, { status: 200 });
      }) as typeof fetch;

    expect(await requestFaucet('5A', fake({ network: 'devnet', genesisHash: '0x00' }), undefined, sign)).toEqual({
      ok: false,
      reason: 'chain_mismatch',
      message: '',
    });
    expect(calls.map((c) => c.path)).toEqual(['/chain']);

    calls.length = 0;
    expect(await requestFaucet('5A', fake({ network: 'testnet', genesisHash: GENESIS }), undefined, sign)).toEqual({
      ok: true,
    });
    expect(calls.map((c) => c.path)).toEqual(['/chain', AGENT_CLAIM_PATH]);
    const body = calls[1]!.body!;
    expect(body.address).toBe('5A');
    expect(body.nonce).toMatch(/^[1-9][0-9]{0,18}$/);
    const sig = Uint8Array.from(Buffer.from(body.signature.slice(2), 'hex'));
    expect(
      ed25519.verify(sig, new TextEncoder().encode(agentClaimMessage('5A', body.nonce)), ed25519.getPublicKey(seed)),
    ).toBe(true);
  });

  it('sends nothing without a signer, or when the signature is declined', async () => {
    let posted = 0;
    const fake = (async (url: string | URL | Request) => {
      if (String(url).endsWith('/chain')) return json({ network: 'testnet', genesisHash: GENESIS });
      posted++;
      return json({});
    }) as typeof fetch;
    expect(await requestFaucet('5A', fake)).toMatchObject({ ok: false, reason: 'sign_required' });
    const declined = await requestFaucet('5A', fake, undefined, () => Promise.reject(new Error('Cancelled')));
    expect(declined).toMatchObject({ ok: false, reason: 'sign_declined' });
    expect(refusalOutcome(declined as Extract<FaucetResult, { ok: false }>)).toBe('declined');
    expect(posted).toBe(0);
  });
});

describe('handling faucet refusals (the numbers change with the FLOP configuration, so branch on action and reason)', () => {
  const no = (x: Partial<Extract<FaucetResult, { ok: false }>>): Extract<FaucetResult, { ok: false }> => ({
    ok: false,
    reason: 'x',
    message: '',
    ...x,
  });
  it('branches on action; without an action, decides from the wait time and reason', () => {
    expect(refusalOutcome(no({ action: 'retry_later' }))).toBe('wait');
    expect(refusalOutcome(no({ action: 'fix_request', reason: 'agent_spend_missing' }))).toBe('refused');
    expect(refusalOutcome(no({ action: 'report_to_operator' }))).toBe('operator');
    expect(refusalOutcome(no({ retryAfterSeconds: 60 }))).toBe('wait');
    expect(refusalOutcome(no({ reason: 'ip_daily_limit' }))).toBe('wait');
    expect(refusalOutcome(no({ reason: 'http_500' }))).toBe('failed');
    // An unknown action is failed when there is no wait time (does not block pressing the button again)
    expect(refusalOutcome(no({ action: 'something_new', reason: 'new_reason' }))).toBe('failed');
  });

  it('adds the wait time, the same network and the faucet text', () => {
    expect(waitText(3600 + 300, 'en')).toBe('1 hour 5 minutes');
    expect(waitText(30, 'ja')).toBe('1 分');
    const d = refusalDetails(no({ reason: 'ip_cooldown', action: 'retry_later', retryAfterSeconds: 120 }), 'en');
    expect(d.map((x) => x.key)).toEqual(['faucet.waitFor', 'faucet.sharedNetwork']);
    // Show the text the faucet wrote only when the user needs to fix something or the problem is on FLOP's side
    expect(refusalDetails(no({ action: 'fix_request', message: 'Spend the last grant first.' }), 'en')).toEqual([
      { key: 'faucet.said', vars: { m: 'Spend the last grant first.' } },
    ]);
    expect(refusalDetails(no({ action: 'retry_later', message: 'wait' }), 'en')).toEqual([]);
    expect(refusalDetails(undefined, 'en')).toEqual([]);
    // The site's own check that the faucet names the active network is not an IP limit
    expect(refusalDetails(no({ reason: 'chain_mismatch', message: '' }), 'en')).toEqual([]);
    // Testnet: the next grant waits for a spend of the last one; the site says so in its own words
    expect(
      refusalDetails(no({ reason: 'agent_spend_missing', action: 'fix_request', message: 'spend first' }), 'en'),
    ).toEqual([{ key: 'faucet.needsSpend' }]);
  });

  it('truncates strings in a refusal response and drops values of the wrong type', async () => {
    const fake = (async (url: string | URL | Request) =>
      String(url).endsWith('/chain')
        ? json({ network: 'testnet', genesisHash: GENESIS })
        : new Response(
            JSON.stringify({
              error: 'x'.repeat(1000),
              reason: 'ip_cooldown',
              action: 'retry_later',
              retryAfterSeconds: 'soon',
            }),
            {
              status: 429,
              headers: { 'retry-after': '30' },
            },
          )) as typeof fetch;
    const r = await requestFaucet('5A', fake, undefined, async () => new Uint8Array(64));
    expect(r).toMatchObject({ ok: false, reason: 'ip_cooldown', action: 'retry_later', retryAfterSeconds: 30 });
    expect(r.ok === false && r.message.length).toBe(300);
  });

  it('reads the agent lane (amount, spend rule) and state from /limits; undefined when it is not testnet or unreadable', async () => {
    const limits = (b: object, status = 200) => (async () => json(b, { status })) as unknown as typeof fetch;
    // The shape of faucet.flop.network/limits on 2026-11-26 (trimmed): the anonymous lane is closed on testnet
    const testnet = {
      network: 'testnet',
      stale: false,
      faucet: {
        status: 'daily_cap_reached',
        anonymous: { grantFlop: 25 },
        agent: { grantFlop: 10, claimPath: AGENT_CLAIM_PATH, rolloverRequiresSpend: true },
      },
    };
    const f = await faucetLimits(limits(testnet));
    expect(f).toMatchObject({ status: 'daily_cap_reached', grantFlop: 10, needsSpend: true, stale: false });
    expect(faucetClosedKey(f)).toBe('faucet.closedCap');
    expect(faucetClosedKey({ ...f!, status: 'paused' })).toBe('faucet.closed');
    expect(faucetClosedKey({ ...f!, status: 'open' })).toBeUndefined();
    // A stale or unreadable /limits leaves the button usable (the faucet itself decides)
    expect(faucetClosedKey({ ...f!, stale: true })).toBeUndefined();
    expect(faucetClosedKey(undefined)).toBeUndefined();
    expect(await faucetLimits(limits({ ...testnet, network: 'devnet' }))).toBeUndefined();
    expect(await faucetLimits(limits({}, 503))).toBeUndefined();
    expect(
      await faucetLimits((async () => Promise.reject(new Error('down'))) as unknown as typeof fetch),
    ).toBeUndefined();
  });
});

describe('whether search can be received now (an offer, not a reservation)', () => {
  const offerWith = (res: () => Promise<Response>) =>
    createGateway((async () => res()) as unknown as typeof fetch).offer();
  it('200 is available, 503 and 404 are refused, anything else (429, wrong shape, network failure) is unknown', async () => {
    expect(await offerWith(async () => json({ model: 'qwen/qwen3-8b' }))).toMatchObject({
      kind: 'available',
      model: 'qwen/qwen3-8b',
    });
    expect(
      await offerWith(async () => json({ error: 'wallet_enrollment_unavailable', message: 'x' }, { status: 503 })),
    ).toMatchObject({ kind: 'refused', code: 'wallet_enrollment_unavailable', status: 503 });
    expect(await offerWith(async () => new Response('', { status: 404 }))).toMatchObject({
      kind: 'refused',
      status: 404,
    });
    expect(await offerWith(async () => new Response('', { status: 429 }))).toMatchObject({ kind: 'unknown' });
    expect(await offerWith(async () => json({ model: '<script>' }))).toMatchObject({
      kind: 'unknown',
    });
    expect(await offerWith(async () => Promise.reject(new Error('timeout')))).toMatchObject({ kind: 'unknown' });
  });

  it('an old answer reverts to unknown (a single refusal must not disable the button forever)', () => {
    const now = 10_000_000;
    expect(effectiveOffer({ kind: 'refused', code: 'x', status: 503, at: now - 1000 }, now).kind).toBe('refused');
    expect(effectiveOffer({ kind: 'refused', code: 'x', status: 503, at: now - OFFER_STALE_MS - 1 }, now).kind).toBe(
      'unknown',
    );
    expect(effectiveOffer({ kind: 'available', model: 'm', at: now - OFFER_STALE_MS - 1 }, now).kind).toBe('unknown');
    expect(effectiveOffer({ kind: 'checking' }, now).kind).toBe('checking');
  });
});

describe('chosenModeOf', () => {
  it('a bearer stored before the chat type was recorded is search credits; a recorded type is kept', async () => {
    const { chosenModeOf } = await import('../src/chat/allowance');
    expect(chosenModeOf({})).toBe('tools');
    expect(chosenModeOf({ mode: 'simple' })).toBe('simple');
    expect(chosenModeOf({ mode: 'tools' })).toBe('tools');
  });
});
