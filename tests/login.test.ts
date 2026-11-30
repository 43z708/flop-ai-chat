import { describe, expect, it } from 'vitest';
import { NETWORK } from '../src/lib/flop/network';
import { ed25519 } from '@noble/curves/ed25519.js';
import { ss58Decode, ss58Encode } from '../src/lib/flop/identity';
import { identityFromSeed } from './helpers';
import {
  deriveAesKey,
  HISTORY_INFO,
  memorySigner,
  openJSON,
  sealJSON,
  sessionKeysFromSeed,
  webCryptoSigner,
} from '../src/lib/flop/keys';
import { accountStorageKey, createChain, decodeFreeBalance, formatFlop, ONE_FLOP } from '../src/lib/flop/chain';
import {
  createGateway,
  GENESIS,
  ENROLL_PURPOSE,
  GatewayError,
  isSafeChallenge,
  readChatStream,
  splitThinking,
} from '../src/lib/flop/gateway';

const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
const seedA = new Uint8Array(32).fill(3);
const seedB = new Uint8Array(32).fill(4);

describe('login keys (WebCrypto)', () => {
  it('a non-extractable signing key signs the same as noble and the signature verifies', async () => {
    const keys = await sessionKeysFromSeed(seedA);
    expect(keys.signKey).not.toBeNull();
    const signer = webCryptoSigner({ ...keys, signKey: keys.signKey! });
    const msg = new TextEncoder().encode('sample|1|hello');
    const sig = await signer.sign(msg);
    expect(sig).toEqual(ed25519.sign(msg, seedA));
    expect(signer.address).toBe(identityFromSeed(seedA).address);
    expect(signer.did).toBe(identityFromSeed(seedA).did);
  });

  it('neither the signing key nor the history key can be exported', async () => {
    const keys = await sessionKeysFromSeed(seedA);
    expect(keys.signKey!.extractable).toBe(false);
    expect(keys.historyKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', keys.signKey!)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('raw', keys.historyKey)).rejects.toThrow();
  });

  it('the history key is the same for the same seed and cannot open with another seed or AAD', async () => {
    const k1 = await deriveAesKey(seedA, HISTORY_INFO);
    const k2 = (await sessionKeysFromSeed(seedA)).historyKey;
    const other = (await sessionKeysFromSeed(seedB)).historyKey;
    const sealed = await sealJSON(k1, { title: 'こんにちは' }, 'addr|thread|1');
    await expect(openJSON(k2, sealed, 'addr|thread|1')).resolves.toEqual({ title: 'こんにちは' });
    await expect(openJSON(other, sealed, 'addr|thread|1')).rejects.toThrow();
    await expect(openJSON(k2, sealed, 'addr|thread|2')).rejects.toThrow();
  });
});

describe('in-memory signing (for browsers without Ed25519)', () => {
  it('dispose wipes the seed copy and signing stops afterwards', async () => {
    const seed = seedA.slice();
    const signer = memorySigner(seed);
    seed.fill(0); // The copy can still sign after the caller wipes its seed
    const msg = new TextEncoder().encode('x');
    expect(await signer.sign(msg)).toEqual(ed25519.sign(msg, seedA));
    signer.dispose();
    await expect(signer.sign(msg)).rejects.toThrow();
  });
});

describe('SS58', () => {
  it('decode inverts encode and rejects a wrong checksum', () => {
    const pk = identityFromSeed(seedA).publicKey;
    const addr = ss58Encode(pk);
    expect(ss58Decode(addr)).toEqual(pk);
    const broken = addr.slice(0, -1) + (addr.endsWith('a') ? 'b' : 'a');
    expect(() => ss58Decode(broken)).toThrow();
  });
});

describe('chain', () => {
  it('the System.Account key matches the known Substrate vector (Alice)', () => {
    const alice = hex('d43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d');
    expect(accountStorageKey(alice)).toBe(
      '0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9' +
        'de1e86a9a8c739864cf3cc5ec2bea59f' +
        'd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d',
    );
  });

  it('reads free from AccountInfo (real data of the devnet faucet account, 2026-11-12)', () => {
    const real =
      '0x8c7401000000000001000000000000007221f8401b803cff0e433e0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000080';
    expect(decodeFreeBalance(real)).toBe(75270076016592139811561842n);
    expect(decodeFreeBalance(null)).toBe(0n);
    expect(formatFlop(25n * ONE_FLOP + ONE_FLOP / 4n)).toBe('25.25');
  });

  it('freeBalance reads at the finalized block', async () => {
    const calls: Array<{ method: string; params: unknown[] }> = [];
    const fetchMock = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      calls.push(body);
      const result =
        body.method === 'chain_getBlockHash' ? GENESIS : body.method === 'chain_getFinalizedHead' ? '0xabc' : null;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    }) as typeof fetch;
    const addr = identityFromSeed(seedA).address;
    await expect(createChain(fetchMock, undefined, null).freeBalance(addr)).resolves.toBe(0n);
    expect(calls.map((c) => c.method)).toEqual(['chain_getBlockHash', 'chain_getFinalizedHead', 'state_getStorage']);
    expect(calls[2]!.params[1]).toBe('0xabc');
  });

  it('does not read the balance outside devnet (different genesis)', async () => {
    const fetchMock = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x' + '3'.repeat(64) }));
    }) as typeof fetch;
    await expect(createChain(fetchMock, undefined, null).freeBalance(identityFromSeed(seedA).address)).rejects.toThrow(
      `not FLOP ${NETWORK.id}`,
    );
  });
});

const NONCE = 'f286e5f4a3f3fe247d5dd3e6471d516893cee2d51662c59e0042591586533ccd';
const NOW = Date.parse('2026-11-12T02:08:00.000Z');
const realChallenge = (addr: string) =>
  `api.flop.network wants you to enroll a FLOP devnet gateway key with your account:\n${addr}\n\nAction: flop-devnet-enroll/v2\nPurpose: hermes-tools-v1\nGenesis: ${GENESIS}\nNonce: ${NONCE}\nIssued At: 2026-11-12T02:07:49.573Z\nExpiration Time: 2026-11-12T02:12:49.573Z`;

/** A message that is still valid at the current time. */
const realChallengeNow = (addr: string) =>
  realChallenge(addr).replace('2026-11-12T02:12:49.573Z', new Date(Date.now() + 5 * 60 * 1000).toISOString());

describe('gateway', () => {
  const addr = identityFromSeed(seedA).address;
  const ok = { address: addr, purpose: 'hermes-tools-v1', nonce: NONCE, now: NOW };

  it('signs the enroll message only when it has the real shape, our own address and the devnet genesis', () => {
    expect(isSafeChallenge(realChallenge(addr), ok)).toBe(true);
    expect(isSafeChallenge(realChallenge(identityFromSeed(seedB).address), ok)).toBe(false);
    expect(isSafeChallenge(realChallenge(addr).replace(GENESIS, '0x' + '1'.repeat(64)), ok)).toBe(false);
    expect(isSafeChallenge(`sample|1|${addr}`, ok)).toBe(false);
  });

  it('rejects duplicate lines, unknown lines, a Purpose / Nonce different from the request, and expired messages', () => {
    const base = realChallenge(addr);
    // Put another chain's Genesis first and add the devnet line after it
    expect(isSafeChallenge(base.replace('Genesis:', `Genesis: 0x${'2'.repeat(64)}\nGenesis:`), ok)).toBe(false);
    expect(isSafeChallenge(base + '\nChain: polkadot', ok)).toBe(false);
    expect(isSafeChallenge(base + '\nfree text', ok)).toBe(false);
    expect(isSafeChallenge(base, { ...ok, purpose: undefined })).toBe(false);
    expect(isSafeChallenge(base, { ...ok, nonce: 'a'.repeat(64) })).toBe(false);
    expect(isSafeChallenge(base.replace('\n\nAction', '\nAction'), ok)).toBe(false);
    expect(isSafeChallenge(base, { ...ok, now: NOW + 60 * 60 * 1000 })).toBe(false);
    expect(isSafeChallenge(base.replace('2026-11-12T02:12:49.573Z', '2026-11-13T02:12:49.573Z'), ok)).toBe(false);
  });

  it('enroll signs the UTF-8 message with Ed25519 and sends it as 0x hex', async () => {
    const id = identityFromSeed(seedA);
    let posted: { address: string; message: string; signature: string } | undefined;
    const challenge = realChallengeNow(addr);
    const fetchMock = (async (url: string, init?: RequestInit) => {
      if (url.includes('/challenge?')) {
        expect(url).toContain(`address=${addr}`);
        return new Response(JSON.stringify({ message: challenge, nonce: NONCE, expires_at: 1 }));
      }
      posted = JSON.parse(init!.body as string);
      return new Response(
        JSON.stringify({ key: 'sk-test', model: 'qwen/qwen3-8b', remaining_quota: 25, expires_at: 2 }),
        { status: 201 },
      );
    }) as typeof fetch;
    const e = await createGateway(fetchMock).enroll(memorySigner(seedA), ENROLL_PURPOSE);
    expect(e).toEqual({ key: 'sk-test', model: 'qwen/qwen3-8b', remainingQuota: 25, expiresAt: 2 });
    expect(posted!.signature).toMatch(/^0x[0-9a-f]{128}$/);
    const sig = hex(posted!.signature.slice(2));
    expect(ed25519.verify(sig, new TextEncoder().encode(posted!.message), id.publicKey)).toBe(true);
    expect(posted!.message).toBe(challenge);
  });

  it('does not sign an unexpected message and does not send enroll', async () => {
    let posted = false;
    const fetchMock = (async (url: string) => {
      if (url.includes('/challenge?'))
        return new Response(JSON.stringify({ message: `sample|1|${addr}`, nonce: NONCE, expires_at: 1 }));
      posted = true;
      return new Response('{}');
    }) as typeof fetch;
    await expect(createGateway(fetchMock).enroll(memorySigner(seedA), ENROLL_PURPOSE)).rejects.toMatchObject({
      code: 'unexpected_challenge',
    });
    expect(posted).toBe(false);
  });

  it('an enroll failure carries the reason code and Retry-After', async () => {
    const fetchMock = (async () =>
      new Response(JSON.stringify({ error: 'wallet not funded', reason: 'wallet_unfunded' }), {
        status: 403,
        headers: { 'retry-after': '7' },
      })) as unknown as typeof fetch;
    const err = await createGateway(fetchMock)
      .enroll(memorySigner(seedA), ENROLL_PURPOSE)
      .catch((e) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err.code).toBe('wallet_unfunded');
    expect(err.retryAfterSeconds).toBe(7);
  });
});

function sse(...events: string[]): ReadableStream<Uint8Array> {
  const text = events.map((e) => `data: ${e}\n\n`).join(': keepalive\n\n');
  const bytes = new TextEncoder().encode(text);
  // Must assemble the stream even when it arrives in small pieces
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
}

const chunk = (content: string, finish: string | null = null) =>
  JSON.stringify({
    id: 'x',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  });

describe('chat stream', () => {
  it('joins the text and reads the miner from the last usage chunk', async () => {
    const seen: string[] = [];
    const r = await readChatStream(
      sse(
        chunk(''),
        chunk('こんに'),
        chunk('ちは'),
        chunk('', 'stop'),
        JSON.stringify({
          id: 'x',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'm',
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, cost_flop: 0.01 },
          x_flop_receipt: { miner: '5Miner' },
        }),
        '[DONE]',
      ),
      (t) => seen.push(t),
    );
    expect(r).toEqual({
      text: 'こんにちは',
      finishReason: 'stop',
      miner: '5Miner',
      costFlop: 0.01,
      promptTokens: 1,
      completionTokens: 2,
    });
    expect(seen.at(-1)).toBe('こんにちは');
  });

  it('a mid-stream error frame and an end without [DONE] are errors', async () => {
    await expect(
      readChatStream(
        sse(
          chunk('a'),
          chunk('', 'error'),
          JSON.stringify({ error: { code: 'broker_failed', message: 'x', type: 't' }, retry_after: 3 }),
          '[DONE]',
        ),
        () => {},
      ),
    ).rejects.toMatchObject({ code: 'broker_failed', retryAfterSeconds: 3 });
    await expect(readChatStream(sse(chunk('a')), () => {})).rejects.toMatchObject({ code: 'interrupted' });
  });

  it('separates <think> from the body', () => {
    expect(splitThinking('<think>考え中</think>\n\n答え')).toEqual({
      thinking: '考え中',
      answer: '答え',
      thinkingOpen: false,
    });
    expect(splitThinking('<think>途中')).toEqual({ thinking: '途中', answer: '', thinkingOpen: true });
    expect(splitThinking('ふつうの答え')).toEqual({ thinking: '', answer: 'ふつうの答え', thinkingOpen: false });
  });
});
