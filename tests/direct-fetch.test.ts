// Chat with tools on a miner paid directly: the AI SDK's OpenAI-compatible requests are answered by direct turns
// (src/chat/direct-fetch.ts), so the tool round trips of agent.ts run unchanged. No network: the turns are replaced.
import { describe, expect, it } from 'vitest';
import { runAgent } from '../src/chat/agent';
import {
  directChatFetch,
  directMessagesOf,
  type DirectTurnReply,
  type DirectTurnRequest,
} from '../src/chat/direct-fetch';
import { json } from './helpers';

const toolFetch = (async (url: string) => {
  if (url.startsWith('https://api.duckduckgo.com/'))
    return json({ Heading: 'FLOP', AbstractText: 'FLOP is a network.', AbstractURL: 'https://example.org/flop' });
  return json({}, { status: 404 });
}) as unknown as typeof fetch;

describe('directMessagesOf', () => {
  it('keeps roles, text, tool calls and tool results, and drops unknown fields', () => {
    expect(
      directMessagesOf({
        messages: [
          { role: 'developer', content: 'sys' },
          { role: 'user', content: [{ type: 'text', text: 'hi' }], extra: 1 },
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_web', arguments: '{"q":"x"}' } }],
          },
          { role: 'tool', tool_call_id: 'c1', content: 'result' },
        ],
      }),
    ).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_web', arguments: '{"q":"x"}' } }],
      },
      { role: 'tool', content: 'result', tool_call_id: 'c1' },
    ]);
  });
  it('refuses an unknown role', () => {
    expect(() => directMessagesOf({ messages: [{ role: 'function', content: 'x' }] })).toThrow();
  });
});

describe('runAgent on direct turns', () => {
  it('calls a tool in one turn, hands the result over in the next, and returns the answer', async () => {
    const requests: DirectTurnRequest[] = [];
    const replies: DirectTurnReply[] = [
      {
        text: '',
        toolCalls: [
          { id: 'call_1', type: 'function', function: { name: 'search_web', arguments: '{"query":"FLOP"}' } },
        ],
        promptTokens: 900,
        completionTokens: 20,
        miner: '5Miner',
      },
      { text: 'FLOP is a network.', finishReason: 'stop', promptTokens: 1000, completionTokens: 8, miner: '5Miner' },
    ];
    const texts: string[] = [];
    const r = await runAgent({
      transport: directChatFetch((req) => {
        requests.push(req);
        const reply = replies.shift()!;
        if (reply.text) req.onText(reply.text);
        return Promise.resolve(reply);
      }),
      model: 'qwen/qwen3-8b',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'What is FLOP?' },
      ],
      maxTokens: 512,
      promptTokens: 7168,
      locale: 'en',
      toolFetch,
      onText: (t) => texts.push(t),
      onTools: () => undefined,
    });
    expect(r.text).toBe('FLOP is a network.');
    expect(r.miner).toBe('5Miner');
    expect(r.tools.map((t) => [t.name, t.status])).toEqual([['search_web', 'done']]);
    expect(requests).toHaveLength(2);
    // The first turn carries the tool definitions; the second carries the call and its result
    expect(requests[0]!.tools?.length).toBe(10);
    expect(requests[0]!.maxTokens).toBe(512);
    const second = requests[1]!.messages;
    expect(second.find((m) => m.role === 'assistant')?.tool_calls?.[0]?.id).toBe('call_1');
    expect(second.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'call_1' });
    expect(String(second.find((m) => m.role === 'tool')?.content)).toContain('FLOP is a network.');
    // The last step has no tools (agent.ts never ends on a tool call)
    expect(texts.at(-1)).toBe('FLOP is a network.');
  });

  it('a failure before any answer keeps its own type (the rail names it)', async () => {
    class MinersBusy extends Error {
      readonly code = 'MINERS_BUSY';
    }
    await expect(
      runAgent({
        transport: directChatFetch(() => Promise.reject(new MinersBusy('busy'))),
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 64,
        locale: 'en',
        onText: () => undefined,
        onTools: () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'MINERS_BUSY' });
  });
});
