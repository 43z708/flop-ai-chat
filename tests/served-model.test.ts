// The model a miner serves is read from its signed info proof before every channel (engine.ts readServedModel), not
// pinned by the site. The proof's signature is checked by the SDK (replaced here); this tests what the site does
// around it: the request, the parsing, the refusals, and the registry read.
import { describe, expect, it, vi } from 'vitest';
import { identityFromWire, readServedModel, type ChainLink } from '../src/lib/flop/direct/engine';
import { NETWORKS } from '../src/lib/flop/network';

// A fixture: the devnet profile's miner (the active network may list none yet)
const DEFAULT_MINER = NETWORKS.devnet.miners[0]!;

const h32 = (c: string) => c.repeat(64);
const wire = {
  requested_slug: 'qwen/qwen3-14b',
  registry_model: 'Qwen/Qwen3-14B',
  registry_version: '1',
  model_hash: h32('a'),
  precision: 2,
  decode_policy_hash: h32('b'),
  measured_root: h32('c'),
  backend_model_name: 'Qwen/Qwen3-14B',
};

function link(o: { verifies?: boolean; entry?: unknown } = {}) {
  const verify = vi.fn(() => (o.verifies === false ? undefined : { image: { version: '1', revision: 'x' } }));
  const models = vi.fn(() => Promise.resolve({ toJSON: () => o.entry ?? { gflopsPerToken: 30, paramsBillion: 14 } }));
  const l = {
    sdk: {
      computeChannel: {
        ready: () => Promise.resolve(),
        verifySessionInfoEvidence: verify,
        // Devnet's runtime 1014034 pins no channel price: one planck per G_n
        readModelPricePerGn: () => Promise.resolve(1n),
      },
    },
    api: { query: { modelRegistry: { models } } },
  } as unknown as ChainLink;
  return { l, verify, models };
}

const proofFetch = (body: unknown, status = 200) =>
  vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe('identityFromWire', () => {
  it('reads every field, with 0x hashes', () => {
    expect(identityFromWire(wire)).toEqual({
      requestedSlug: 'qwen/qwen3-14b',
      registryModel: 'Qwen/Qwen3-14B',
      registryVersion: '1',
      modelHash: '0x' + h32('a'),
      precision: 2,
      decodePolicyHash: '0x' + h32('b'),
      measuredRoot: '0x' + h32('c'),
      backendModelName: 'Qwen/Qwen3-14B',
    });
  });
  it('refuses a malformed identity', () => {
    expect(identityFromWire({ ...wire, model_hash: 'xyz' })).toBeUndefined();
    expect(identityFromWire({ ...wire, precision: 256 })).toBeUndefined();
    expect(identityFromWire({ ...wire, requested_slug: '' })).toBeUndefined();
    expect(identityFromWire(null)).toBeUndefined();
  });
});

describe('readServedModel', () => {
  it('asks the miner with a fresh challenge, verifies the proof for this miner, and reads the registry', async () => {
    const { l, verify, models } = link();
    const f = proofFetch({ model_identity: wire, enclave_key: h32('d') });
    const m = await readServedModel(l, DEFAULT_MINER, f as unknown as typeof fetch);
    expect(m).toEqual({
      identity: expect.objectContaining({ requestedSlug: 'qwen/qwen3-14b' }) as unknown,
      gflopsPerToken: 30n,
      paramsBillion: 14,
      pricePerGn: 1n,
      // Every channel is opened for this key
      enclaveKey: `0x${'d'.repeat(64)}`,
    });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`${DEFAULT_MINER.endpoint}/session/info-proof`);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    const challenge = (JSON.parse(String(init?.body)) as { challenge: string }).challenge;
    expect(challenge).toMatch(/^[0-9a-f]{64}$/);
    // The same challenge, this miner's account and the identity the proof states are what the signature must cover
    const [evidence, expected] = verify.mock.calls[0] as unknown as [
      { challenge: string },
      { account: Uint8Array; modelIdentity: { modelHash: Uint8Array } },
    ];
    expect(evidence.challenge).toBe(challenge);
    expect('0x' + Buffer.from(expected.account).toString('hex')).toBe(DEFAULT_MINER.publicKey);
    expect(expected.modelIdentity.modelHash).toHaveLength(32);
    expect(models).toHaveBeenCalledWith('0x' + h32('a'));
    // Each read uses a new challenge
    await readServedModel(l, DEFAULT_MINER, f as unknown as typeof fetch);
    expect(JSON.parse(String(f.mock.calls[1]![1]?.body))).not.toEqual({ challenge });
  });

  it('refuses a proof whose signature does not verify', async () => {
    const { l } = link({ verifies: false });
    const f = proofFetch({ model_identity: wire, enclave_key: h32('d') });
    await expect(readServedModel(l, DEFAULT_MINER, f as unknown as typeof fetch)).rejects.toThrow(/does not verify/);
  });

  it('refuses a proof without an identity, an HTTP error, and a model missing from the registry', async () => {
    await expect(
      readServedModel(link().l, DEFAULT_MINER, proofFetch({ enclave_key: h32('d') }) as unknown as typeof fetch),
    ).rejects.toThrow(/no model identity/);
    await expect(
      readServedModel(link().l, DEFAULT_MINER, proofFetch({}, 503) as unknown as typeof fetch),
    ).rejects.toThrow(/HTTP 503/);
    const none = link({ entry: null });
    (none.l.api.query.modelRegistry!.models as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      toJSON: () => null,
    });
    await expect(
      readServedModel(
        none.l,
        DEFAULT_MINER,
        proofFetch({ model_identity: wire, enclave_key: h32('d') }) as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/not in the registry/);
  });
});
