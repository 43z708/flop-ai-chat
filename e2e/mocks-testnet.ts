// Mocks for the production build (testnet): e2e/testnet.spec.ts and e2e/ui-operate.spec.ts. Nothing reaches FLOP.
import type { Page } from '@playwright/test';
import { addrToPk } from './mocks';

export const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const FAUCET = 'https://faucet.flop.network';
export const ONE_FLOP = 10n ** 18n;
export const KEY = '1e'.repeat(32);

interface Claim {
  address: string;
  nonce: string;
  signature: string;
}

export interface TestnetState {
  unexpected: string[];
  claims: Claim[];
  balances: Map<string, bigint>;
  /** faucet.status in /limits ('open' unless set) */
  faucetStatus: string;
  minerCalls: number;
  /** JSON-RPC methods asked over the chain WebSocket */
  wsMethods: string[];
  /** Refuse the chain WebSocket (as when the RPC rate-limits the handshake with 429) */
  chainDown: boolean;
}

const u128le = (n: bigint) => {
  let h = '';
  for (let i = 0; i < 16; i++) h += ((n >> BigInt(8 * i)) & 0xffn).toString(16).padStart(2, '0');
  return h;
};

export async function mockTestnet(page: Page): Promise<TestnetState> {
  const state: TestnetState = {
    unexpected: [],
    claims: [],
    balances: new Map(),
    faucetStatus: 'open',
    minerCalls: 0,
    wsMethods: [],
    chainDown: false,
  };
  await page.route(/^https?:\/\/(?!localhost)/, (route) => {
    state.unexpected.push(route.request().url());
    return route.abort();
  });
  // Testnet's HTTP JSON-RPC sends no CORS headers, so the site reads the chain over the WebSocket only (network.ts
  // chainReads). The same socket URL serves the direct-payment engine, whose other methods get an error here.
  await page.routeWebSocket('wss://testnet.flop.network', (ws) => {
    if (state.chainDown) {
      void ws.close({ code: 1011 });
      return;
    }
    ws.onMessage((raw) => {
      const body = JSON.parse(String(raw)) as { id: number; method: string; params: string[] };
      state.wsMethods.push(body.method);
      const answers: Record<string, unknown> = {
        chain_getBlockHash: GENESIS,
        chain_getFinalizedHead: '0xfeed',
      };
      let reply: Record<string, unknown>;
      if (body.method in answers) reply = { result: answers[body.method] };
      else if (body.method === 'state_getStorage') {
        const free = state.balances.get(body.params[0]!.slice(-64)) ?? 0n;
        reply = { result: free > 0n ? '0x' + '00'.repeat(16) + u128le(free) + '00'.repeat(48) : null };
      } else reply = { error: { code: -32601, message: 'unsupported' } };
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...reply }));
    });
  });
  await page.route(`${FAUCET}/chain`, (route) =>
    route.fulfill({ json: { network: 'testnet', chain: 'FLOP Testnet', genesisHash: GENESIS, ss58Format: 42 } }),
  );
  // The shape of faucet.flop.network/limits on 2026-11-26 (trimmed)
  await page.route(`${FAUCET}/limits`, (route) =>
    route.fulfill({
      json: {
        network: 'testnet',
        stale: false,
        faucet: {
          status: state.faucetStatus,
          anonymous: { grantFlop: 25 },
          agent: { grantFlop: 10, claimPath: '/v1/testnet/agent-claims', rolloverRequiresSpend: true },
        },
      },
    }),
  );
  await page.route(`${FAUCET}/v1/testnet/agent-claims`, (route) => {
    const claim = route.request().postDataJSON() as Claim;
    state.claims.push(claim);
    state.balances.set(addrToPk(claim.address), 10n * ONE_FLOP);
    return route.fulfill({ json: { success: true, amount: 10, txHash: '0x' + 'ab'.repeat(32), status: 'included' } });
  });
  // The gateway is off: it has no route here, so any request to it shows in `unexpected`
  // The listed miners: refused here (no channel is opened in these specs)
  await page.route(/^https:\/\/tn-miner-\d{3}-web\.0xmakase\.co\.jp\//, (route) => {
    state.minerCalls += 1;
    return route.fulfill({ status: 503, body: '' });
  });
  return state;
}
