// The network the site runs on is set in one place (src/lib/flop/network.ts). A module cannot reach the static places
// that also name its hosts, so these tests keep them in step: switching ACTIVE_NETWORK fails here until `connect-src`
// and the privacy text follow (docs/flop/testnet.md, "Switching").
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ACTIVE_NETWORK, missingFor, NETWORK, NETWORKS, networkOrigins } from '../src/lib/flop/network';
import { hexToBytes } from '@noble/hashes/utils.js';
import { WINDOW_SECONDS } from '../src/lib/flop/direct/engine';
import { createGateway } from '../src/lib/flop/gateway';
import { ss58Encode } from '../src/lib/flop/identity';
import { ui } from '../src/i18n/ui';

const connectSrc = (() => {
  const line = readFileSync('public/_headers', 'utf8')
    .split('\n')
    .find((l) => l.includes('Content-Security-Policy:'));
  const directive = line?.split(';').find((d) => d.trim().startsWith('connect-src'));
  return new Set(directive?.trim().split(/\s+/).slice(1) ?? []);
})();

describe('network profile', () => {
  it("runs on testnet (switched 2026-11-26) with Omakase's miners: it lacks only the credits", () => {
    expect(NETWORK.id).toBe(ACTIVE_NETWORK);
    expect(ACTIVE_NETWORK).toBe('testnet');
    expect(missingFor(NETWORK)).toEqual(['credits']);
    expect(NETWORK.miners.map((m) => m.id)).toEqual([
      'omakase-tn-0001',
      'omakase-tn-0003',
      'omakase-tn-0006',
      'omakase-tn-0010',
      'omakase-tn-0012',
    ]);
    expect(NETWORK.miners.every((m) => m.authorInvolved && m.endpoint.startsWith('https://'))).toBe(true);
  });

  it('keeps devnet complete, as the profile to compare with', () => {
    expect(missingFor(NETWORKS.devnet)).toEqual([]);
  });

  it('lets the pages connect to every host of the active network (public/_headers connect-src)', () => {
    for (const origin of networkOrigins(NETWORK)) expect(connectSrc, origin).toContain(origin);
    // No wildcard: only the listed miners
    expect([...connectSrc].some((s) => s.includes('*'))).toBe(false);
  });

  it('keeps the gateway off: the pages cannot reach it, and the privacy text does not name it', () => {
    expect(networkOrigins(NETWORK)).not.toContain(NETWORK.gateway);
    expect([...connectSrc].some((s) => s.includes('gateway'))).toBe(false);
    expect([...connectSrc].some((s) => s.includes('flopscan'))).toBe(false);
    for (const locale of ['en', 'ja'] as const)
      expect(ui[locale]['footer.dest.site']).not.toContain('gateway.testnet.flop.network');
  });

  it('the default gateway client sends nothing while the gateway is off', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    await expect(createGateway().listModels()).rejects.toThrow();
    expect((await createGateway().offer()).kind).toBe('unknown');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('tells the user how long a channel can stay locked (the window)', () => {
    // One block a second at best (babe.expectedBlockTime); the limit is in blocks
    const blocks = WINDOW_SECONDS.toLocaleString('en-US');
    const minutes = String(WINDOW_SECONDS / 60);
    const said = (l: 'en' | 'ja') =>
      Object.values(ui[l]).some((t) =>
        t.includes(
          l === 'en'
            ? `${blocks} blocks passes (about ${minutes} minutes at best`
            : `${blocks} ブロックの期限（早くて約 ${minutes} 分`,
        ),
      );
    expect(said('en')).toBe(true);
    expect(said('ja')).toBe(true);
  });

  it('lists each miner once, with the public key its address encodes', () => {
    expect(new Set(NETWORK.miners.map((m) => m.publicKey)).size).toBe(NETWORK.miners.length);
    for (const m of NETWORK.miners) expect(ss58Encode(hexToBytes(m.publicKey.slice(2)), 42), m.id).toBe(m.address);
  });

  it("names every host of the active network in the privacy text, in both languages (the footer's destinations)", () => {
    const hosts = networkOrigins(NETWORK)
      .filter((o) => !NETWORK.miners.some((m) => new URL(m.endpoint).origin === o))
      .map((o) => new URL(o).host);
    for (const locale of ['en', 'ja'] as const)
      for (const host of new Set(hosts)) expect(ui[locale]['footer.dest.site'], `${locale}: ${host}`).toContain(host);
  });

  it('keeps the networks apart: each has its own genesis', () => {
    expect(NETWORKS.devnet.genesis).not.toBe(NETWORKS.testnet.genesis);
    expect(NETWORKS.devnet.genesis).toBe('0x99c172c095340ace980631f9123544c6bebd4839f3437e463533422d8be2d631');
    expect(NETWORKS.testnet.genesis).toBe('0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800');
  });

  it('asks the testnet faucet with a signed agent claim, and the devnet faucet with POST /fund', () => {
    expect(NETWORKS.testnet.faucetClaim).toBe('agent-claim');
    expect(NETWORKS.devnet.faucetClaim).toBe('fund');
  });
});
