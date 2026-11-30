// Conversion of conversation messages to the assistant-ui shape and to the state shown on screen (pure computation only; no React).
import type { AppendMessage, ThreadMessageLike } from '@assistant-ui/react';
import { splitThinking } from '../lib/flop/gateway';
import type { ChatMessage } from './store';
import type { ToolTrace } from './tools';

/** What is happening now (display only; not stored). step is the search step (from 1); writing is whether that step's text has started arriving */
export interface Phase {
  step: number;
  writing: boolean;
  summarizing?: boolean;
}

/** Extract only the text of what was sent from the input box */
export function appendedText(message: AppendMessage): string {
  return message.content
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('')
    .trim();
}

/** On stop, mark the tools that were running as "stopped" */
export function stopRunningTools(tools: ToolTrace[]): ToolTrace[] {
  return tools.map((x) =>
    x.status === 'running' ? { ...x, status: 'error' as const, error: { kind: 'stopped' as const } } : x,
  );
}

/** Convert one stored message to an assistant-ui ThreadMessageLike */
export function toThreadMessage(
  m: ChatMessage,
  opts: { isLast: boolean; running: boolean; phase: Phase | null },
): ThreadMessageLike {
  const { isLast, running, phase } = opts;
  if (m.role === 'user')
    return { id: m.id, role: 'user', content: [{ type: 'text', text: m.text }], createdAt: new Date(m.createdAt) };
  const { thinking, answer, thinkingOpen } = splitThinking(m.text);
  const content: ThreadMessageLike['content'] = [
    ...(thinking ? [{ type: 'reasoning' as const, text: thinking }] : []),
    { type: 'text' as const, text: answer },
  ];
  return {
    id: m.id,
    role: 'assistant',
    content,
    createdAt: new Date(m.createdAt),
    status:
      running && isLast
        ? { type: 'running' }
        : m.error
          ? { type: 'incomplete', reason: m.error === 'chat.stopped' ? 'cancelled' : 'error' }
          : { type: 'complete', reason: 'stop' },
    metadata: {
      custom: {
        phase: running && isLast ? { ...phase, thinkingOpen } : undefined,
        tools: m.tools,
        context: m.context,
        miner: m.miner,
        error: m.error,
        costFlop: m.costFlop,
        costSource: m.costSource,
        promptTokens: m.promptTokens,
        completionTokens: m.completionTokens,
      },
    },
  };
}
