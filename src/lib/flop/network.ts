// The FLOP network this site uses, in one place (AGENTS.md Critical rule 6). Switching networks means changing
// ACTIVE_NETWORK, then the static places a module cannot reach: `connect-src` in public/_headers and the privacy text
// in src/i18n (tests/network.test.ts checks both against the active profile). Steps and conditions:
// docs/flop/testnet.md. Every value has its source and date there or in docs/flop/endpoints.md.

export type NetworkId = 'devnet' | 'testnet';

export interface NetworkProfile {
  id: NetworkId;
  /** Genesis hash (0x, lower case): every chain read, faucet request, signature and enrollment is checked against it */
  genesis: string;
  /** HTTP JSON-RPC (balance reads, chain.ts) */
  rpcHttp: string;
  /** WebSocket RPC (the SDK, direct payment) */
  rpcWss: string;
  /** Faucet: `GET /chain` must name this network and genesis before the site asks it for funds */
  faucet: string;
  /**
   * How the faucet is asked. 'fund': `POST /fund` with the address (devnet). 'agent-claim': `POST /v1/testnet/agent-claims`
   * with the address, a nonce and the account's signature of `flop-faucet-agent/v1|<genesis>|<address>|<nonce>` (testnet;
   * flop.network/llms.txt, "Get Testnet FLOP", checked 2026-11-26; SDK 0.12.0 `claimTestnetAgentFunds`).
   */
  faucetClaim: 'fund' | 'agent-claim';
  /**
   * How the browser reads the chain (genesis, balance): 'http' JSON-RPC by POST to rpcHttp, or 'ws' JSON-RPC over rpcWss
   * when the HTTP endpoint sends no CORS headers (testnet, checked 2026-11-26; lib/flop/ws-rpc.ts).
   */
  chainReads: 'http' | 'ws';
  /** Block explorer with the compute-channel API the gateway notes read (broker.ts) */
  explorer: string;
  /** Inference gateway (credits). Undefined while the network has none */
  gateway?: string;
  /**
   * Whether the gateway's free credits are open to this site: its enrollment message has been read and added to
   * gateway/challenge.ts with a known-vector test (docs/flop/testnet.md, "Conditions"). When false, the credits method is
   * shown but cannot be picked, and nothing on the page calls the gateway (gateway/client.ts): it is off until FLOP opens
   * enrollment, when this is set up again from the spec of that day.
   */
  credits: boolean;
  /** Miners a browser can pay directly on this network (direct/miners.ts). The first one is the default */
  miners: readonly ProfileMiner[];
}

/** A miner whose operator runs a browser endpoint (docs/flop/direct-session.md, "Miners a browser can call"). */
export interface ProfileMiner {
  id: string;
  address: string;
  publicKey: string;
  endpoint: string;
  operator: string;
  /** Whether the site's author helps run it (disclosed on screen) */
  authorInvolved: boolean;
  contextTokens: number;
}

export const NETWORKS: Readonly<Record<NetworkId, NetworkProfile>> = {
  // docs/flop/endpoints.md (genesis confirmed 2026-11-12; faucet host moved 2026-11-25)
  devnet: {
    id: 'devnet',
    genesis: '0x99c172c095340ace980631f9123544c6bebd4839f3437e463533422d8be2d631',
    rpcHttp: 'https://rpc.devnet.flop.network',
    rpcWss: 'wss://rpc.devnet.flop.network',
    faucet: 'https://faucet.devnet.flop.network',
    faucetClaim: 'fund',
    chainReads: 'http',
    explorer: 'https://explorer.devnet.flop.network',
    gateway: 'https://api.flop.network',
    credits: true,
    miners: [
      {
        id: 'omakase-miner-0002',
        address: '5HKiGNFSqSyEMVMjjr8JBKkkppytaqFZCRm27KGbCeHhUq92',
        publicKey: '0xe89f394993b70949edea8dc7453e7f674f520aad47b35d777d586d6ee01d9225',
        endpoint: 'https://miner-002-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        contextTokens: 8192,
      },
    ],
  },
  // docs/flop/testnet.md (checked 2026-11-26): the gateway answers and the explorer serves the compute-channel API
  // broker.ts reads; Omakase's miners are listed (below). What it lacks is missingFor(): credits.
  testnet: {
    id: 'testnet',
    genesis: '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
    rpcHttp: 'https://testnet.flop.network',
    rpcWss: 'wss://testnet.flop.network',
    faucet: 'https://faucet.flop.network',
    faucetClaim: 'agent-claim',
    // https://testnet.flop.network answers JSON-RPC but sends no CORS headers (OPTIONS 404): read over the WebSocket
    chainReads: 'ws',
    explorer: 'https://testnet.flopscan.io',
    // Public since 2026-11-26 (FLOP's testnet day-3 notes; SDK 0.12.0's testnet profile). `/health` names testnet and its
    // genesis. Its OpenAPI marks wallet enrollment devnet-only (the offer answers 404 on testnet), so credits stay closed
    gateway: 'https://gateway.testnet.flop.network',
    credits: false,
    // docs/flop/testnet.md, "The listed miners" (checked 2026-11-30). With no miner listed, the direct-payment step says
    // so instead (chat.direct.noMiner)
    miners: [
      {
        id: 'omakase-tn-0001',
        address: '5GWcz1CZRyFnXAUgcPr937TDWZzSMAMrrMV7YDU2SiNNhAoc',
        publicKey: '0xc4b4e8985d84295fc6e5eea2ed73c792186cdc0eb68d243778591bd48b440723',
        endpoint: 'https://tn-miner-001-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        // The miner serves up to 40,960; 8,192 keeps each channel's cap as small as on devnet
        contextTokens: 8192,
      },
      {
        id: 'omakase-tn-0003',
        address: '5C7Qw5LCtWV7EcQ2CXaKHitVo6ztxAm9ANkHQoC7XnDi9wkx',
        publicKey: '0x0210c3cf0231f8009ae493d9718c033dc2580067c55dba08fd31ac7070e53c57',
        endpoint: 'https://tn-miner-003-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        // The miner serves up to 40,960; 8,192 keeps each channel's cap as small as on devnet
        contextTokens: 8192,
      },
      {
        id: 'omakase-tn-0006',
        address: '5Dyxnd8M9e15eyZP4Z3cnoayZLkVjrV4jwqb9ThsobYyvJK8',
        publicKey: '0x54da7fe686e7c17971dc0a94d2d039735c96073c826a0faac1274a658cc02559',
        endpoint: 'https://tn-miner-006-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        // The miner serves up to 40,960; 8,192 keeps each channel's cap as small as on devnet
        contextTokens: 8192,
      },
      {
        id: 'omakase-tn-0010',
        address: '5G6YjXXpZU396Xhntxv1LCdFJcx1mak2rKv4m9cc4M4CnQh2',
        publicKey: '0xb258b6a33609ce62a38defc3563f982dbb4ce2bd05616263bcce9779d6942313',
        endpoint: 'https://tn-miner-010-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        // The miner serves up to 40,960; 8,192 keeps each channel's cap as small as on devnet
        contextTokens: 8192,
      },
      {
        id: 'omakase-tn-0012',
        address: '5FyBWKUNrA77rADMDydrNrNRmQk5TXeaa11ak4qPxwLE5AfJ',
        publicKey: '0xacba8965fffb136baed589ed23139d4d84e32e2a15f168cbbb37c5d0f6da7920',
        endpoint: 'https://tn-miner-012-web.0xmakase.co.jp',
        operator: 'Omakase',
        authorInvolved: true,
        // The miner serves up to 40,960; 8,192 keeps each channel's cap as small as on devnet
        contextTokens: 8192,
      },
    ],
  },
};

/**
 * The network the site runs on: testnet since 2026-11-26. The one switch (docs/flop/testnet.md, "Switching").
 * The only exception is the E2E copy built with FLOP_E2E_NETWORK=devnet (astro.config.mjs; verify.sh): it runs the chat
 * flows that need the credits (not open on testnet) and a mocked miner. Production builds refuse that variable.
 */
export const ACTIVE_NETWORK: NetworkId =
  typeof __FLOP_E2E_NETWORK__ !== 'undefined' && __FLOP_E2E_NETWORK__ === 'devnet' ? 'devnet' : 'testnet';

export const NETWORK: NetworkProfile = NETWORKS[ACTIVE_NETWORK];

/** What a profile still lacks before the site can run on it (empty when it can). */
export function missingFor(p: NetworkProfile): string[] {
  const out: string[] = [];
  if (!/^0x[0-9a-f]{64}$/.test(p.genesis)) out.push('genesis');
  for (const [k, v] of [
    ['rpcHttp', p.rpcHttp],
    ['faucet', p.faucet],
    ['explorer', p.explorer],
  ] as const)
    if (!v.startsWith('https://')) out.push(k);
  if (!p.rpcWss.startsWith('wss://')) out.push('rpcWss');
  if (!p.gateway?.startsWith('https://')) out.push('gateway');
  if (!p.credits) out.push('credits');
  if (p.miners.length === 0) out.push('miners');
  return out;
}

/** Every host the active network's pages connect to (`connect-src` must list each). */
export function networkOrigins(p: NetworkProfile): string[] {
  const urls = [
    p.rpcHttp,
    p.rpcWss,
    p.faucet,
    // Neither the gateway nor the explorer (its early warning about the gateway) is called while the credits are off
    ...(p.credits ? [p.explorer, ...(p.gateway ? [p.gateway] : [])] : []),
    ...p.miners.map((m) => m.endpoint),
  ];
  return [...new Set(urls.map((u) => new URL(u).origin))];
}
