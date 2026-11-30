import { describe, expect, it } from 'vitest';
import { createGateway, isModelId, type LiveModel } from '../src/lib/flop/gateway';
import { modelListView } from '../src/chat/models';
import { json } from './helpers';

const TOOLS: LiveModel = { id: 'qwen/qwen3-14b', tools: true, promptTokens: 8192, completionTokens: 32768 };
const CODER: LiveModel = { id: 'qwen/qwen3-coder-30b', tools: true, promptTokens: 8192, completionTokens: 32768 };
const SMALL: LiveModel = {
  id: 'qwen/qwen2.5-0.5b-instruct',
  tools: false,
  promptTokens: 24576,
  completionTokens: 8192,
};
const listed = (models: LiveModel[]) => ({ kind: 'listed' as const, models, at: 1 });

describe('the live model list (/v1/models)', () => {
  it('keeps the id, tool support and limits, and drops entries whose id is not a model slug', async () => {
    const gw = createGateway(async () =>
      json({
        data: [
          {
            id: 'qwen/qwen3-14b',
            per_request_limits: { prompt_tokens: 8192, completion_tokens: 32768 },
            supported_parameters: ['max_tokens', 'tools', 'tool_choice'],
          },
          { id: 'qwen/qwen2.5-0.5b-instruct', supported_parameters: ['max_tokens'] },
          { id: '<img src=x onerror=alert(1)>', supported_parameters: ['tools'] },
          { id: 42 },
          { id: 'odd/limits', per_request_limits: { prompt_tokens: -1, completion_tokens: 'many' } },
        ],
      }),
    );
    expect(await gw.listModels()).toEqual([
      { id: 'qwen/qwen3-14b', tools: true, promptTokens: 8192, completionTokens: 32768 },
      { id: 'qwen/qwen2.5-0.5b-instruct', tools: false, promptTokens: undefined, completionTokens: undefined },
      { id: 'odd/limits', tools: false, promptTokens: undefined, completionTokens: undefined },
    ]);
  });

  it('a response of another shape is an error, not an empty list (empty would read as "no model runs")', async () => {
    const gw = createGateway(async () => json({ models: [] }));
    await expect(gw.listModels()).rejects.toThrow();
  });
});

describe('the model list as the credits screen shows it', () => {
  it('lists every live model, tools first, then by name (the offered model is not singled out: offer is no reservation)', () => {
    expect(modelListView(listed([SMALL, TOOLS, CODER]))).toEqual({ kind: 'listed', models: [TOOLS, CODER, SMALL] });
  });

  it('an empty list says no model runs; an unreadable one stays unknown (never "none")', () => {
    expect(modelListView(listed([]))).toEqual({ kind: 'none' });
    expect(modelListView({ kind: 'unknown', at: 1 })).toEqual({ kind: 'unknown' });
    expect(modelListView({ kind: 'checking' })).toEqual({ kind: 'checking' });
  });
});

describe('model ids from the gateway', () => {
  it('only slug-shaped strings pass (they are shown on screen)', () => {
    expect(isModelId('qwen/qwen3-14b')).toBe(true);
    expect(isModelId('Qwen/Qwen3-14B')).toBe(true);
    expect(isModelId('<b>x</b>')).toBe(false);
    expect(isModelId('')).toBe(false);
    expect(isModelId(undefined)).toBe(false);
    expect(isModelId(42)).toBe(false);
  });
});
