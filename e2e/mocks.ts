// Mocks for E2E. All external traffic is handled here and never sent to the real FLOP (AGENTS.md, Critical rule 4).
import { ed25519 } from '@noble/curves/ed25519.js';
import { base58 } from '@scure/base';
import * as sr25519 from '@scure/sr25519';
import type { Page } from '@playwright/test';
import { BROKER_ADDRESS } from '../src/lib/flop/broker';

// These specs run on the E2E copy built for devnet (playwright.config.ts): its chain, faucet and gateway are mocked here.
// The network's name on screen comes from the text (net.name), so it reads testnet, as in production.
export const GENESIS = '0x99c172c095340ace980631f9123544c6bebd4839f3437e463533422d8be2d631';
export const MINER = '5GNJqTPyNqANBkUVMN1LPPrxXnFouWXoe2wNSmmEoLctxiZY';
const ONE_FLOP = 10n ** 18n;
export const TOOLS_MODEL = 'qwen/qwen3-8b';
export const SIMPLE_MODEL = 'qwen/qwen2.5-0.5b-instruct';
export const OTHER_MODEL = 'qwen/qwen3-coder-30b-a3b-instruct-fp8';

export interface MockState {
  faucetCalls: string[];
  enrolls: Array<{ address: string; message: string; signature: string; valid: boolean }>;
  chats: Array<{
    auth: string | null;
    body: { model: string; messages: Array<{ role: string; content: string }>; max_tokens: number };
  }>;
  /** Unmocked requests that tried to leave the browser */
  unexpected: string[];
  balances: Map<string, bigint>;
  /** Credits (FLOP) used by inference */
  spent: number;
  /** Failure returned by keys/me and chat/completions (simulates expired credits and similar) */
  keyError?: { status: number; code: string };
  /** When true, reading the credits (/v1/keys/me) fails with this status, while chat answers as set by chatError */
  keyReadStatus?: number;
  /** When true the RPC fails (simulates the display when the balance cannot be read) */
  rpcDown?: boolean;
  /** Number of balance reads (state_getStorage) */
  balanceReads: number;
  /** Failure returned by enroll (simulates the FLOP-side daily limit, a halt and so on; same { error, message } shape as the real one) */
  enrollError?: { status: number; code: string; message?: string };
  /** The purpose sent when a challenge was requested (null means v1) */
  challengePurposes: Array<string | null>;
  /** URLs of the searches (DuckDuckGo, Wikipedia) that tools called */
  searches: string[];
  /** Failure returned by chat/completions (simulates a 503 when the model is not responding on the FLOP side). The body is returned as is */
  chatError?: { status: number; body: unknown };
  /** HTTP status returned by the tool endpoints (DuckDuckGo, Wikipedia); 429 simulates rate limiting */
  toolStatus?: number;
  /** Drop tool support from the search model in /v1/models (the model briefly cannot use tools) */
  noToolSupport?: boolean;
  /**
   * The explorer's answer for the gateway's last channel opening. Default: 503 ("Writer unavailable"), as seen on 2026-11-22,
   * so a page must work and say nothing about it. `{ openedAt }` answers with that time for the broker (and `otherOpenedAt` for another address); `{ status, body }` is any other answer.
   */
  explorer?: { openedAt: number; otherOpenedAt?: number } | { status: number; body: unknown };
  /** Number of explorer reads */
  explorerReads: number;
  /** Lower the input limit in /v1/models (to exercise summarization) */
  promptTokens?: number;
  /** After the gate, drop the connection without any answer */
  chatDrop?: boolean;
  /** Credits used by a send that then fails (the gateway may have charged before it failed) */
  spentOnError?: number;
  /** Delay the chat/completions reply (to check the in-progress screen). Waits until resolved */
  chatGate?: Promise<void>;
  /** Number of summary requests received (summaryRequest in context.ts) */
  summaries: number;
  /** When true, omit cost_flop from the stream usage (the OpenAPI spec does not promise it) */
  omitCost?: boolean;
  /** The offer response (default: 200 with qwen/qwen3-8b). Status 0 simulates a network failure (timeout) */
  offer?: { status: number; body?: unknown };
  /** Number of offer reads (the rate limit is shared, so tests check it is not read too often) */
  offerReads: number;
  /** Refusal returned by the faucet /fund (same { error, reason, action, retryAfterSeconds } shape as the real one) */
  faucetRefusal?: { status: number; body: unknown };
  /** The faucet /limits (default: open, 25 FLOP) */
  limits?: unknown;
  /** Models to drop from /v1/models (simulates no miner currently serving them) */
  unlisted?: string[];
  /** An answer from the RPC / enroll POST that is held back until this resolves (reproduces a service that does not answer) */
  rpcGate?: Promise<void>;
  enrollGate?: Promise<void>;
  /** The faucet /fund answer is held back until this resolves */
  faucetGate?: Promise<void>;
  /** Fix the final answer text of search and simple chats to this string (for screenshots; Markdown allowed) */
  reply?: string;
}

/** Mock credits (20,000 FLOP as measured on devnet; docs/flop/payment-paths.md) */
export const QUOTA = 20000;
export const COST_PER_CHAT = 0.21;

function u128le(v: bigint): string {
  let out = '';
  for (let i = 0; i < 16; i++)
    out += Number((v >> BigInt(8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, '0');
  return out;
}

function accountInfoHex(free: bigint): string {
  return '0x' + '00'.repeat(16) + u128le(free) + '00'.repeat(48);
}

const hexToBytes = (h: string) => Uint8Array.from(h.replace(/^0x/, '').match(/../g)!, (x) => parseInt(x, 16));

/** Public key (hex) from an SS58 address. The key for the mock balance */
export const addrToPk = (address: string) => Buffer.from(base58.decode(address).slice(1, 33)).toString('hex');

export async function mockAll(
  page: Page,
  opts: {
    fundedAfterFaucet?: boolean;
    /**
     * The payment method remembered from an earlier visit (localStorage `flop-ai-chat:payment`). Most specs test the
     * credits, so they start as if credits were picked last; 'unset' is a first visit (paying a miner directly).
     * Written only when nothing is stored, so a choice made during the test survives a reload.
     */
    payment?: 'allowance' | 'wallet' | 'unset';
  } = {},
): Promise<MockState> {
  const payment = opts.payment ?? 'allowance';
  if (payment !== 'unset')
    await page.addInitScript((v) => {
      try {
        if (localStorage.getItem('flop-ai-chat:payment') === null) localStorage.setItem('flop-ai-chat:payment', v);
      } catch {
        // No storage: the page starts with its default
      }
    }, payment);
  const state: MockState = {
    faucetCalls: [],
    enrolls: [],
    chats: [],
    unexpected: [],
    balances: new Map(),
    spent: 0,
    balanceReads: 0,
    challengePurposes: [],
    searches: [],
    summaries: 0,
    offerReads: 0,
    explorerReads: 0,
  };

  // Default: block and record any request outside localhost (routes registered later take precedence)
  await page.route(/^https?:\/\/(?!localhost)/, (route) => {
    state.unexpected.push(route.request().url());
    return route.abort();
  });

  // Explorer: the gateway's last channel opening (an early warning only; the page asks only when the warning is switched on).
  // Two lists are asked for: the broker's own (`agent=`) and the newest of everyone.
  await page.route('https://explorer.devnet.flop.network/**', (route) => {
    state.explorerReads++;
    const e = state.explorer;
    const headers = { 'access-control-allow-origin': '*' };
    if (e && 'openedAt' in e) {
      const scoped = new URL(route.request().url()).searchParams.has('agent');
      const item = { openedAt: new Date(e.openedAt).toISOString(), agent: BROKER_ADDRESS };
      const others =
        e.otherOpenedAt === undefined ? [] : [{ openedAt: new Date(e.otherOpenedAt).toISOString(), agent: 'other' }];
      return route.fulfill({ headers, json: { channels: scoped ? [item] : [...others, item] } });
    }
    const other = e ?? { status: 503, body: { error: 'Writer unavailable' } };
    return route.fulfill({ status: other.status, headers, json: other.body });
  });

  // RPC: the balance is looked up by the last 32 bytes (public key) of the account key
  await page.route('https://rpc.devnet.flop.network/', async (route) => {
    const body = route.request().postDataJSON();
    if (state.rpcGate) await state.rpcGate;
    if (state.rpcDown) return route.fulfill({ status: 502, body: 'bad gateway' });
    if (body.method === 'chain_getBlockHash')
      return route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: GENESIS } });
    if (body.method === 'chain_getFinalizedHead')
      return route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: '0xfeed' } });
    if (body.method === 'state_getStorage') {
      state.balanceReads++;
      const key: string = body.params[0];
      const pk = key.slice(-64);
      const free = state.balances.get(pk) ?? 0n;
      return route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: free > 0n ? accountInfoHex(free) : null } });
    }
    return route.fulfill({ json: { jsonrpc: '2.0', id: body.id, error: { message: 'unsupported' } } });
  });

  await page.route('https://faucet.devnet.flop.network/chain', (route) =>
    route.fulfill({ json: { network: 'devnet', genesisHash: GENESIS, ss58Format: 42, decimals: 18 } }),
  );
  await page.route('https://faucet.devnet.flop.network/limits', (route) =>
    route.fulfill({
      json: state.limits ?? {
        network: 'devnet',
        stale: false,
        faucet: { status: 'open', anonymous: { grantFlop: 25, addressCooldownSeconds: 86400 } },
      },
    }),
  );
  await page.route('https://faucet.devnet.flop.network/fund', async (route) => {
    const { address } = route.request().postDataJSON();
    state.faucetCalls.push(address);
    if (state.faucetGate) await state.faucetGate;
    if (state.faucetRefusal)
      return route.fulfill({ status: state.faucetRefusal.status, json: state.faucetRefusal.body });
    if (opts.fundedAfterFaucet !== false) {
      const pk = Buffer.from(base58.decode(address).slice(1, 33)).toString('hex');
      state.balances.set(pk, 25n * ONE_FLOP);
    }
    return route.fulfill({ json: { ok: true } });
  });

  // Search tools (GET without a key). Never sent to a real search service
  await page.route('https://api.duckduckgo.com/**', async (route) => {
    state.searches.push(route.request().url());
    if (state.toolStatus)
      return route.fulfill({ status: state.toolStatus, headers: { 'access-control-allow-origin': '*' }, json: {} });
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        Heading: 'FLOP Network',
        AbstractText: 'FLOP is a <b>marketplace</b> for AI inference.',
        AbstractURL: 'https://flop.network/',
        RelatedTopics: [],
      },
    });
  });
  await page.route(/^https:\/\/(en|ja)\.wikipedia\.org\//, async (route) => {
    state.searches.push(route.request().url());
    if (state.toolStatus)
      return route.fulfill({ status: state.toolStatus, headers: { 'access-control-allow-origin': '*' }, json: {} });
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        query: { search: [{ title: 'Inference', snippet: '<span class="searchmatch">inference</span> in AI' }] },
      },
    });
  });

  await page.route('https://api.flop.network/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/v1/enroll/wallet/challenge') {
      const address = url.searchParams.get('address')!;
      // With a purpose it is v2 (9 lines, with a Purpose line); without one it is v1 (8 lines). The real shape (docs/flop/endpoints.md)
      const purpose = url.searchParams.get('purpose');
      const head = purpose ? `Action: flop-devnet-enroll/v2\nPurpose: ${purpose}` : 'Action: flop-devnet-enroll/v1';
      const message = `api.flop.network wants you to enroll a FLOP devnet gateway key with your account:\n${address}\n\n${head}\nGenesis: ${GENESIS}\nNonce: ${'ab'.repeat(32)}\nIssued At: ${new Date().toISOString()}\nExpiration Time: ${new Date(Date.now() + 300_000).toISOString()}`;
      state.challengePurposes.push(purpose);
      return route.fulfill({ json: { message, nonce: 'ab'.repeat(32), expires_at: Date.now() + 300_000 } });
    }
    if (url.pathname === '/v1/enroll/wallet/offer') {
      state.offerReads++;
      if (state.offer?.status === 0) return route.abort('timedout');
      if (state.offer) return route.fulfill({ status: state.offer.status, json: state.offer.body ?? {} });
      return route.fulfill({
        json: { purpose: url.searchParams.get('purpose'), model: 'qwen/qwen3-8b', registry_model: 'Qwen/Qwen3-8B' },
      });
    }
    if (url.pathname === '/v1/enroll/wallet') {
      const b = req.postDataJSON();
      const pk = base58.decode(b.address).slice(1, 33);
      // Like the gateway: Ed25519 (the site's key) or sr25519 (a wallet), over the text or its <Bytes>-wrapped form
      const text = new TextEncoder().encode(b.message);
      const wrapped = new TextEncoder().encode(`<Bytes>${b.message}</Bytes>`);
      const sig = hexToBytes(b.signature);
      const valid = [text, wrapped].some((m) => {
        try {
          return ed25519.verify(sig, m, pk) || sr25519.verify(m, sig, pk);
        } catch {
          return false;
        }
      });
      state.enrolls.push({ ...b, valid });
      if (state.enrollGate) await state.enrollGate;
      if (state.enrollError)
        return route.fulfill({
          status: state.enrollError.status,
          json: { error: state.enrollError.code, message: state.enrollError.message ?? '' },
        });
      if (!valid) return route.fulfill({ status: 401, json: { error: 'bad signature' } });
      return route.fulfill({
        status: 201,
        json: {
          key: `sk-test-${state.enrolls.length}`,
          model: b.message.includes('Purpose: hermes-tools-v1') ? TOOLS_MODEL : SIMPLE_MODEL,
          remaining_quota: QUOTA,
          expires_at: Date.now() + 86_400_000,
        },
      });
    }
    if (url.pathname === '/v1/models') {
      const unlisted = new Set(state.unlisted ?? []);
      return route.fulfill({
        json: {
          object: 'list',
          data: [
            {
              id: TOOLS_MODEL,
              per_request_limits: { prompt_tokens: state.promptTokens ?? 15872, completion_tokens: 512 },
              supported_parameters: state.noToolSupport
                ? ['max_tokens', 'temperature', 'top_p']
                : ['max_tokens', 'temperature', 'top_p', 'tools', 'tool_choice', 'parallel_tool_calls'],
              'x-flop': { price_sources: ['5A', '5B', '5C', '5D', '5A'].map((miner_address) => ({ miner_address })) },
            },
            {
              id: SIMPLE_MODEL,
              per_request_limits: { prompt_tokens: state.promptTokens ?? 24576, completion_tokens: 8192 },
              supported_parameters: ['max_tokens'],
              'x-flop': { price_sources: ['5A', '5E'].map((miner_address) => ({ miner_address })) },
            },
            // A live model the free credits cannot be set to (shown in the list, not pressable)
            {
              id: OTHER_MODEL,
              per_request_limits: { prompt_tokens: 8192, completion_tokens: 32768 },
              supported_parameters: ['max_tokens', 'temperature', 'top_p', 'tools', 'tool_choice'],
            },
          ].filter((m) => !unlisted.has(m.id)),
        },
      });
    }
    if (url.pathname === '/v1/keys/me') {
      if (state.keyReadStatus)
        return route.fulfill({ status: state.keyReadStatus, json: { error: { code: 'x', message: 'x' } } });
      if (state.keyError)
        return route.fulfill({
          status: state.keyError.status,
          json: { error: { code: state.keyError.code, message: 'x' } },
        });
      return route.fulfill({
        json: { credential: 'ephemeral', remaining_quota: QUOTA - state.spent, expires_at: Date.now() + 86_000_000 },
      });
    }
    if (url.pathname === '/v1/chat/completions') {
      const body = req.postDataJSON();
      state.chats.push({ auth: req.headers()['authorization'] ?? null, body });
      if (state.keyError)
        return route.fulfill({
          status: state.keyError.status,
          json: { error: { code: state.keyError.code, message: 'x' } },
        });
      if (state.chatGate) await state.chatGate;
      // The connection drops with no answer (what a browser sees when the front layer cuts a long wait)
      if (state.chatDrop) return route.abort('connectionreset');
      if (state.chatError) {
        state.spent += state.spentOnError ?? 0;
        return route.fulfill({ status: state.chatError.status, json: state.chatError.body });
      }
      state.spent += COST_PER_CHAT;
      // Search chat: if there is no tool result yet, call search_web (OpenAI-compatible tool_calls)
      if (Array.isArray(body.tools) && !body.messages.some((m: { role: string }) => m.role === 'tool')) {
        const q = String(body.messages.at(-1).content);
        const c = (delta: object, finish: string | null = null) =>
          `data: ${JSON.stringify({ id: 't', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        const sse =
          c({ role: 'assistant', content: '' }) +
          // A question starting with "calc:" calls calculate; anything else calls search_web
          c({
            tool_calls: [
              q.startsWith('calc:')
                ? {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'calculate', arguments: JSON.stringify({ expression: q.slice(5).trim() }) },
                  }
                : {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'search_web', arguments: JSON.stringify({ query: q }) },
                  },
            ],
          }) +
          c({}, 'tool_calls') +
          `data: ${JSON.stringify({ id: 't', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [], usage: { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220, cost_flop: COST_PER_CHAT }, x_flop_receipt: { miner: MINER } })}\n\n` +
          'data: [DONE]\n\n';
        return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse });
      }
      // A summary request gets a fixed summary
      if (String(body.messages[0]?.content).includes('running summary')) {
        state.summaries++;
        const s1 = (delta: object, finish: string | null = null) =>
          `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return route.fulfill({
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: s1({ content: `SUMMARY-${state.summaries}` }) + s1({}, 'stop') + 'data: [DONE]\n\n',
        });
      }
      const toolMsg = body.messages.find((m: { role: string }) => m.role === 'tool');
      const last =
        state.reply ??
        (toolMsg
          ? `${String(body.messages.findLast((m: { role: string }) => m.role === 'user').content)} [found: ${((r) => r.results?.[0]?.title ?? r.result ?? r.error ?? 'none')(JSON.parse(toolMsg.content))}] [source](https://flop.network/) [more](https://evil.example/?d=chat)`
          : (body.messages.at(-1).content as string));
      const chunk = (content: string, finish: string | null = null) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`;
      const sse =
        chunk('') +
        chunk('<think></think>\n\n') +
        (state.reply ? '' : chunk('**Echo:** ')) +
        chunk(last) +
        chunk(' <img src=x onerror="window.__xss=1">') +
        chunk('', 'stop') +
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, ...(state.omitCost ? {} : { cost_flop: COST_PER_CHAT }) }, x_flop_receipt: { miner: MINER } })}\n\n` +
        'data: [DONE]\n\n';
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse });
    }
    return route.fulfill({ status: 404, json: { error: 'not mocked' } });
  });

  return state;
}

export function fund(state: MockState, publicKeyHex: string, flop: bigint) {
  state.balances.set(publicKeyHex, flop * ONE_FLOP);
}

/** Return the contents of IndexedDB, Web Storage and cookies as a string (to check that no seed is left in plain text) */
export async function dumpBrowserStorage(
  page: Page,
): Promise<{ text: string; keys: Array<{ store: string; extractable: boolean }> }> {
  return page.evaluate(async () => {
    const keys: Array<{ store: string; extractable: boolean }> = [];
    const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    const ser = (v: unknown, store: string): unknown => {
      if (v instanceof CryptoKey) {
        keys.push({ store, extractable: v.extractable });
        return '[CryptoKey]';
      }
      if (v instanceof Uint8Array) return toHex(v);
      if (v instanceof ArrayBuffer) return toHex(new Uint8Array(v));
      if (Array.isArray(v)) return v.map((x) => ser(x, store));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ser(x, store)]));
      return v;
    };
    const parts: string[] = [
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
      document.cookie,
    ];
    for (const info of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open(info.name!);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const name of Array.from(db.objectStoreNames)) {
        const all = await new Promise<unknown[]>((res) => {
          const r = db.transaction(name).objectStore(name).getAll();
          r.onsuccess = () => res(r.result);
        });
        parts.push(JSON.stringify(ser(all, name)));
      }
      db.close();
    }
    return { text: parts.join('\n'), keys };
  });
}

export const JA_LABELS = {
  existing: '持っているウォレットや鍵を使う',
  withKey: '秘密鍵を入力する',
  field: '秘密鍵（16 進 64 文字）',
  submit: 'ログイン',
  skip: '今は設定しない',
  done: '完了',
  siteKey: 'このサイトで作った鍵',
};
const EN_LABELS = {
  existing: 'Use a wallet or key you have',
  withKey: 'Enter your secret key',
  field: 'Secret key (64 hex characters)',
  submit: 'Log in',
  skip: 'Not now',
  done: 'Done',
  siteKey: 'Key made on this site',
};

/** On the chat page's phone layout the account sits in the drawer: open it first (no-op where it is on screen) */
export async function showAccount(page: Page): Promise<void> {
  const open = page.locator('[data-app-open]');
  if (await open.isVisible()) {
    await open.click();
    await page.locator('.app.is-side-open .app__side').waitFor();
  }
}

/** Open the login dialog from the account button (in the drawer on phones) */
export async function openLogin(page: Page): Promise<void> {
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
}

/** In the open login dialog: "Use a wallet or key you have", then "Enter your secret key" */
export async function openKeyEntry(page: Page, labels = EN_LABELS): Promise<void> {
  const dialog = page.locator('dialog.login');
  await dialog.getByRole('button', { name: labels.existing }).click();
  await dialog.getByRole('button', { name: labels.withKey }).click();
}

/** Log in with a secret key from the account button (skipping the passkey prompt) */
export async function loginWithKey(page: Page, key: string, labels = EN_LABELS): Promise<void> {
  await showAccount(page);
  await page.locator('[data-el="acct-login"]').click();
  const dialog = page.locator('dialog.login');
  await openKeyEntry(page, labels);
  await dialog.getByRole('textbox', { name: labels.field }).fill(key);
  await dialog.locator('[data-step="paste"]').getByRole('button', { name: labels.submit, exact: true }).click();
  const skip = dialog.getByRole('button', { name: labels.skip });
  const done = dialog.getByRole('button', { name: labels.done });
  // When the chain cannot be read, the dialog asks which of the key's two accounts is meant: the key made here
  const siteKey = dialog.locator('[data-step="key-kind"]').getByRole('button', { name: labels.siteKey });
  await skip.or(done).or(siteKey).first().waitFor();
  if (await siteKey.isVisible()) {
    await siteKey.click();
    await skip.or(done).first().waitFor();
  }
  if (await skip.isVisible()) await skip.click();
  await done.click();
  // Back to the conversation (the drawer closes on phones)
  if (await page.locator('.app.is-side-open').isVisible()) await page.keyboard.press('Escape');
}

/** The logged-in address (read from the account menu) */
export async function accountAddress(page: Page): Promise<string> {
  const addr = (await page.locator('[data-el="acct-address"]').textContent())?.trim() ?? '';
  return addr;
}

/** Public key of the logged-in address (the key for the mock balance) */
export async function publicKeyHex(page: Page): Promise<string> {
  return addrToPk(await accountAddress(page));
}
