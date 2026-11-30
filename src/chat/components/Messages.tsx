import { useAuiState, MessagePrimitive } from '@assistant-ui/react';
import { Spinner } from './Loading';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import { useContext, type ComponentPropsWithoutRef, type FC } from 'react';
import type { UiKey } from '../../i18n/ui';
import { useLocale, useT, UserTextsContext } from '../hooks/contexts';
import { formatFlopNumber, type Spend } from '../payment';
import { normalizeUrl, trustedLinks } from '../links';
import type { ChatMessage } from '../store';
import type { ToolTrace } from '../tools';
import { shortAddress } from '../../lib/format';
import { ToolTraces } from './ToolTraces';

// Links written by the model are external data. Open them in a new tab without sending the referrer, and show the link's host alongside.
// In answers with tools, only URLs the user wrote and URLs from tool results become clickable links.
// Any other link may have been built from an instruction hidden in a tool result (a link carrying conversation content in the query), so the whole URL is shown as text
const MarkdownLink: FC<ComponentPropsWithoutRef<'a'>> = ({ href, children, ...rest }) => {
  const t = useT();
  const custom = useAuiState((s) => s.message.metadata.custom) as { tools?: ToolTrace[] } | undefined;
  const userTexts = useContext(UserTextsContext);
  if (href && custom?.tools && custom.tools.length > 0) {
    const trusted = trustedLinks(
      userTexts,
      custom.tools.flatMap((x) => (x.hits ?? []).map((h) => h.url)),
    );
    let abs: string | undefined;
    try {
      abs = normalizeUrl(new URL(href, location.href).toString());
    } catch {
      // An href that cannot be parsed as a URL does not become a clickable link
      abs = undefined;
    }
    if (!abs || !trusted.has(abs)) {
      return (
        <span className="md__unlinked" data-el="unlinked" title={t('chat.linkUnverified')}>
          {children} <span className="md__host">({href})</span>
        </span>
      );
    }
  }
  let host = '';
  try {
    host = href ? new URL(href, location.href).host : '';
  } catch {
    // If it cannot be parsed as a URL, omit the host name display
    host = '';
  }
  return (
    <a {...rest} href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
      {host && host !== location.host ? <span className="md__host"> ({host})</span> : null}
    </a>
  );
};
const MarkdownText: FC = () => <MarkdownTextPrimitive className="md" smooth components={{ a: MarkdownLink }} />;

const Reasoning: FC<{ text: string }> = ({ text }) => {
  const t = useT();
  return (
    <details className="chat__thinking">
      <summary>{t('chat.thinking')}</summary>
      <p>{text}</p>
    </details>
  );
};

export function UserMessage() {
  return (
    <MessagePrimitive.Root className="msg msg--user">
      <div className="msg__bubble">
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  );
}

/** Show "what is happening now" while responding. FLOP's SSE has no progress events, so only the stages the browser can tell */
function phaseLabel(c: {
  tools?: ToolTrace[];
  phase?: { step: number; writing: boolean; summarizing?: boolean; thinkingOpen: boolean };
}): UiKey | undefined {
  const p = c.phase;
  if (!p) return undefined;
  if (p.summarizing) return 'chat.ctx.summarizing';
  if (c.tools?.some((x) => x.status === 'running')) return 'chat.phase.tools';
  if (!p.writing) return p.step > 1 ? 'chat.phase.afterTools' : 'chat.phase.waiting';
  if (p.thinkingOpen) return 'chat.phase.thinking';
  return undefined;
}

export function AssistantMessage() {
  const t = useT();
  const custom = useAuiState((s) => s.message.metadata.custom) as
    | (Spend & {
        error?: string;
        tools?: ToolTrace[];
        context?: ChatMessage['context'];
        phase?: { step: number; writing: boolean; summarizing?: boolean; thinkingOpen: boolean };
      })
    | undefined;
  const locale = useLocale();
  const running = useAuiState((s) => s.message.status?.type === 'running');
  const hasText = useAuiState((s) => s.message.content.length > 0);
  const label = custom ? phaseLabel(custom) : undefined;
  return (
    <MessagePrimitive.Root className="msg msg--assistant">
      {custom?.tools && custom.tools.length > 0 ? <ToolTraces tools={custom.tools} /> : null}
      {/* The answer was written by a third party's miner machine. Attach the same label to every answer */}
      {hasText || running ? (
        <p className="msg__from" data-el="answer-from">
          {t('chat.answerBy')}
          {custom?.miner ? (
            <span className="msg__from-miner" title={custom.miner}>
              {t('chat.servedBy')} {shortAddress(custom.miner)}
            </span>
          ) : null}
        </p>
      ) : null}
      <div className="msg__body">
        <MessagePrimitive.Parts components={{ Text: MarkdownText, Reasoning }} />
        {running ? (
          <span className="msg__phase" role="status" data-el="phase">
            <Spinner />
            <span>{label ? t(label) : <span className="sr-only">{t('chat.typing')}</span>}</span>
          </span>
        ) : null}
      </div>
      <div className="msg__meta">
        {custom?.error ? <span className="msg__error">{t(custom.error)}</span> : null}
        {custom?.context && custom.context.summarized > 0 ? (
          <span data-el="ctx-summarized">
            {t(custom.context.summarized === 1 ? 'chat.ctx.summarizedOne' : 'chat.ctx.summarized', {
              n: String(custom.context.summarized),
            })}
          </span>
        ) : null}
        {custom?.context && custom.context.dropped > custom.context.summarized ? (
          <span data-el="ctx-omitted">
            {t(custom.context.dropped - custom.context.summarized === 1 ? 'chat.ctx.omittedOne' : 'chat.ctx.omitted', {
              n: String(custom.context.dropped - custom.context.summarized),
            })}
          </span>
        ) : null}
        {custom?.costFlop !== undefined ? (
          <span data-el="msg-cost" title={t(`chat.costSource.${custom.costSource ?? 'reported'}`)}>
            {t(custom.costSource === 'quota-diff' ? 'chat.costApprox' : 'chat.cost', {
              c: formatFlopNumber(custom.costFlop, locale),
            })}
          </span>
        ) : null}
        {custom?.promptTokens !== undefined && custom.completionTokens !== undefined ? (
          <span>{t('chat.tokens', { p: String(custom.promptTokens), o: String(custom.completionTokens) })}</span>
        ) : null}
      </div>
    </MessagePrimitive.Root>
  );
}
