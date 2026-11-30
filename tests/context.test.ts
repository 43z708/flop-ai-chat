import { asSchema } from 'ai';
import { estimateTokenCount } from 'tokenx';
import { describe, expect, it } from 'vitest';
import { fitContext, summaryRequest, systemPrompt, TOOL_DEFS_TOKENS } from '../src/chat/context';
import { splitThinking } from '../src/lib/flop/gateway';
import type { ChatMessage } from '../src/chat/store';
import { createTools } from '../src/chat/tools';

let n = 0;
const msg = (role: 'user' | 'assistant', text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${++n}`,
  role,
  text,
  createdAt: n,
  ...extra,
});
/** One round trip = a question and an answer, about `tokens` tokens per message. */
const convo = (pairs: number, tokens: number) =>
  Array.from({ length: pairs }, (_, i) => [
    msg('user', `質問${i} ` + 'あ'.repeat(tokens)),
    msg('assistant', `答え${i} ` + 'い'.repeat(tokens)),
  ]).flat();

describe('fitContext (fits within the input limit)', () => {
  it('sends everything when it fits', () => {
    const history = [...convo(2, 50), msg('user', 'next')];
    const f = fitContext({
      history,
      model: 'qwen/qwen2.5-0.5b-instruct',
      mode: 'simple',
      promptTokens: 24_576,
      maxTokens: 8_192,
    });
    expect(f.dropped).toEqual([]);
    expect(f.turns.map((t) => t.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  });

  it('when over the limit, keeps the newest and uses the old messages as input for the summary; the first kept message is a user question', () => {
    const history = [...convo(10, 500), msg('user', 'いまの質問')];
    const f = fitContext({ history, model: 'qwen/qwen3-8b', mode: 'tools', promptTokens: 7_680, maxTokens: 512 });
    expect(f.dropped.length).toBeGreaterThan(0);
    expect(f.summarized).toBe(0);
    expect(f.toSummarize).toEqual(f.dropped);
    expect(f.turns[1]!.role).toBe('user');
    expect(f.turns.at(-1)!.content).toBe('いまの質問');
    // Still within the limit after reserving room for the tool definitions, tool results and summary
    const sent = f.turns.reduce((a, t) => a + estimateTokenCount(t.content), 0);
    expect(sent).toBeLessThan(7_680 - TOOL_DEFS_TOKENS);
  });

  it('attaches an existing summary to system and uses only what the summary does not cover as the next input', () => {
    const history = [...convo(10, 500), msg('user', 'いまの質問')];
    const first = fitContext({ history, model: 'm', mode: 'simple', promptTokens: 4_000, maxTokens: 512 });
    const through = first.dropped.at(-1)!.id;
    const f = fitContext({
      history,
      model: 'm',
      mode: 'simple',
      promptTokens: 4_000,
      maxTokens: 512,
      summary: { text: 'ユーザーは FLOP について質問している。', through },
    });
    expect(f.summarized).toBe(f.dropped.length);
    expect(f.toSummarize).toEqual([]);
    expect(f.turns[0]!.content).toContain('ユーザーは FLOP について質問している。');

    // When the conversation grows and the part after the summary overflows too, only that part becomes input
    const longer = [...history.slice(0, -1), ...convo(3, 500), msg('user', '次の質問')];
    const g = fitContext({
      history: longer,
      model: 'm',
      mode: 'simple',
      promptTokens: 4_000,
      maxTokens: 512,
      summary: { text: 's', through },
    });
    expect(g.summarized).toBe(first.dropped.length);
    expect(g.toSummarize.length).toBe(g.dropped.length - first.dropped.length);
    expect(g.toSummarize[0]!.id).not.toBe(through);
  });

  it('does not send a failed answer or its question', () => {
    const history = [msg('user', 'failed q'), msg('assistant', '', { error: 'chat.errNoMiner' }), msg('user', 'again')];
    const f = fitContext({ history, model: 'm', mode: 'simple', promptTokens: 8_000, maxTokens: 512 });
    expect(f.turns.slice(1)).toEqual([{ role: 'user', content: 'again' }]);
  });

  it('always keeps the question itself, even a long one (no summary when there is no room for it)', () => {
    const history = [...convo(3, 200), msg('user', 'あ'.repeat(3_300))];
    const f = fitContext({ history, model: 'qwen/qwen3-8b', mode: 'tools', promptTokens: 8_192, maxTokens: 512 });
    expect(f.tooLong).toBeUndefined();
    expect(f.turns.at(-1)).toEqual({ role: 'user', content: 'あ'.repeat(3_300) });
    expect(f.toSummarize).toEqual([]);
  });

  it('does not send when the question alone exceeds the limit', () => {
    const f = fitContext({
      history: [msg('user', 'あ'.repeat(5_000))],
      model: 'qwen/qwen3-8b',
      mode: 'tools',
      promptTokens: 7_680,
      maxTokens: 512,
    });
    expect(f.tooLong).toBeDefined();
    expect(f.tooLong!.tokens).toBeGreaterThan(f.tooLong!.limit);
  });

  it('the estimate for the tool definitions (10 tools) fits in TOOL_DEFS_TOKENS', () => {
    const tools = createTools({ locale: 'en', onTrace: () => {} });
    const defs = Object.entries(tools).map(([name, t]) => ({
      type: 'function',
      function: {
        name,
        description: t.description,
        parameters: asSchema(t.inputSchema as Parameters<typeof asSchema>[0]).jsonSchema,
      },
    }));
    expect(defs).toHaveLength(10);
    expect(estimateTokenCount(JSON.stringify(defs))).toBeLessThanOrEqual(TOOL_DEFS_TOKENS);
  });
});

describe('summaryRequest (the summary request)', () => {
  it('passes the previous summary and the new messages; cuts what exceeds the input limit from the oldest', () => {
    const turns = summaryRequest({
      previous: '前の要約',
      messages: convo(40, 500),
      model: 'qwen/qwen3-8b',
      promptTokens: 7_680,
    });
    expect(turns[0]!.content).toContain('/no_think');
    expect(turns[1]!.content.startsWith('Earlier summary:\n前の要約')).toBe(true);
    expect(turns[1]!.content).toContain('答え39');
    expect(turns[1]!.content).not.toContain('質問0 ');
    expect(estimateTokenCount(turns[1]!.content)).toBeLessThan(7_680);
  });
});

describe('qwen3 thinking', () => {
  it('adds /no_think while the output limit is small (512 on devnet) and omits it when the limit goes up', () => {
    expect(systemPrompt('qwen/qwen3-8b', 'tools', 512)).toContain('/no_think');
    expect(systemPrompt('qwen/qwen3-8b', 'tools', 8_192)).not.toContain('/no_think');
    expect(systemPrompt('qwen/qwen2.5-0.5b-instruct', 'simple', 512)).not.toContain('/no_think');
    // Do not let the summary think (keep it short)
    expect(summaryRequest({ messages: [], model: 'qwen/qwen3-8b', promptTokens: 8_000 })[0]!.content).toContain(
      '/no_think',
    );
  });
  it('with search, thinking arrives at every step, so separate all of it from the body', () => {
    expect(splitThinking('<think>a</think>\n\n調べます\n\n<think>b</think>\n\n答え')).toEqual({
      thinking: 'a\n\nb',
      answer: '調べます\n\n\n\n答え',
      thinkingOpen: false,
    });
    expect(splitThinking('<think>a</think>調べます\n\n<think>途中')).toMatchObject({
      thinking: 'a\n\n途中',
      thinkingOpen: true,
    });
    // Also remove empty thinking (the /no_think response)
    expect(splitThinking('<think></think>\n\n答え')).toEqual({ thinking: '', answer: '答え', thinkingOpen: false });
    // A <think> tag mentioned inside the answer is not swallowed as thinking
    expect(splitThinking('The `<think>` tag wraps the reasoning.')).toEqual({
      thinking: '',
      answer: 'The `<think>` tag wraps the reasoning.',
      thinkingOpen: false,
    });
  });
});
