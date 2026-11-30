import { useT } from '../hooks/contexts';
import type { ToolTrace } from '../tools';

/** Tools used with tools. Shows only the search terms and the result headings (https links), not the body */
/** Data whose attribution is a condition (Open-Meteo is CC BY 4.0, CoinGecko is the terms of its free public API). Shown with the wording each provider specifies */
const ATTRIBUTION: Record<string, { text: string; url: string } | undefined> = {
  weather: { text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/' },
  crypto_price: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/' },
};

/** Reason a tool failed (the other host's name, the rate-limit wait time) */
function toolErrorText(t: ReturnType<typeof useT>, e: NonNullable<ToolTrace['error']>): string {
  const service = e.service ?? '';
  if (e.kind === 'rate_limited')
    return e.retryAfter
      ? t('chat.tool.err.rateLimitedWait', { service, s: String(e.retryAfter) })
      : t('chat.tool.err.rateLimited', { service });
  if (e.kind === 'upstream') return t('chat.tool.err.upstream', { service, status: String(e.status ?? '?') });
  return t(`chat.tool.err.${e.kind}`, { service });
}

export function ToolTraces({ tools }: { tools: ToolTrace[] }) {
  const t = useT();
  return (
    <ol className="msg__tools" data-el="tool-traces">
      {tools.map((x) => {
        const attribution = ATTRIBUTION[x.name];
        return (
          <li key={x.id} className="msg__tool" data-status={x.status}>
            <details>
              <summary>
                {t(`chat.tool.${x.name}`, { q: x.input })}
                {x.status === 'running' ? <span className="msg__tool-state">{t('chat.tool.running')}</span> : null}
                {x.status === 'error' ? <span className="msg__tool-state">{t('chat.tool.error')}</span> : null}
                {x.status === 'error' && x.error ? (
                  <span className="msg__tool-why" data-el="tool-error">
                    {toolErrorText(t, x.error)}
                  </span>
                ) : null}
                {x.status === 'done' && x.hits ? (
                  <span className="msg__tool-state">
                    {t(x.hits.length === 1 ? 'chat.tool.hit' : 'chat.tool.hits', { n: String(x.hits.length) })}
                  </span>
                ) : null}
              </summary>
              {x.hits && x.hits.length > 0 ? (
                <ul>
                  {x.hits.map((h) => (
                    <li key={h.url}>
                      <a href={h.url} target="_blank" rel="noopener noreferrer">
                        {h.title}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
            {x.status === 'done' && attribution ? (
              <p className="msg__tool-source" data-el="tool-source">
                <a href={attribution.url} target="_blank" rel="noopener noreferrer">
                  {attribution.text}
                </a>
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
