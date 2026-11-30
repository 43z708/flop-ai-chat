import { useLocale, useT } from '../hooks/contexts';
import { Spinner } from './Loading';
import { modelListView } from '../models';
import type { ChatMode } from '../payment';
import { effectiveOffer, type LiveModels, type ToolsOffer } from '../upstream';
import { shortTime } from '../../lib/format';
import type { LiveModel } from '../../lib/flop/gateway';
import { BrokerNote } from './BrokerNote';
import { RecheckButton } from './RecheckButton';

/**
 * The model section of the credits step. It lists every model a miner serves now, then says what the credits will be for:
 * a model with tools (purpose hermes-tools-v1), or, only while FLOP refuses that, one without (no purpose). There is no
 * choice: whether tools go with a message is the switch under the input. The credits cannot name a model, so the offer's
 * model is said only as "currently", because it is not a reservation (src/chat/models.ts).
 */
export function ModelChoice({
  name,
  mode,
  offer,
  models,
  onRecheck,
  lastAt,
}: {
  name: string;
  /** What the credits will be received for (Welcome decides: tools unless FLOP refuses them now, or an earlier attempt fixed it) */
  mode: ChatMode;
  /** Whether the tools credits can likely be received now (upstream.ts) */
  offer?: ToolsOffer;
  models?: LiveModels;
  onRecheck?: () => void;
  lastAt?: number;
}) {
  const t = useT();
  const locale = useLocale();
  // State before receiving. Disable only on an explicit refusal. Unknown and checking stay pressable (unknown is not assumed to be stopped)
  // eslint-disable-next-line react-hooks/purity -- the answer goes stale with time; useUpstream re-renders once when it does
  const o = offer ? effectiveOffer(offer, Date.now()) : undefined;
  const view = modelListView(models ?? { kind: 'checking' });
  const at = o?.at !== undefined ? shortTime(locale, o.at) : '';
  const toolsState = !o
    ? undefined
    : o.kind === 'refused'
      ? t('chat.mode.toolsRefused', { t: at })
      : o.kind === 'unknown'
        ? t('chat.mode.toolsUnknown', { t: at })
        : o.kind === 'checking'
          ? t('chat.mode.toolsChecking')
          : t('chat.mode.toolsNow', { m: o.model });
  const limits = (m: LiveModel) =>
    m.promptTokens && m.completionTokens
      ? t('chat.models.limits', {
          p: m.promptTokens.toLocaleString(locale),
          c: m.completionTokens.toLocaleString(locale),
        })
      : undefined;
  return (
    <div className="modes" data-el={`modes-${name}`}>
      <div className="models-live" data-el="models-live" data-kind={view.kind}>
        <h3 className="models-live__title" id={`models-${name}`}>
          {t('chat.models.lead')}
        </h3>
        {view.kind === 'listed' ? (
          <ul>
            {view.models.map((m) => {
              const cut = m.id.lastIndexOf('/') + 1;
              return (
                <li key={m.id}>
                  {/* The vendor part ("qwen/") is quiet; the model's own name carries the row */}
                  <code className="models-live__id">
                    {cut > 0 ? <span className="models-live__vendor">{m.id.slice(0, cut)}</span> : null}
                    {m.id.slice(cut)}
                  </code>
                  <span className="sr-only">{', '}</span>
                  {/* What the model can serve, in the words of the choice below (not which credits get it: the credits cannot name a model) */}
                  <span className="model-kind" data-tools={m.tools ? 'true' : 'false'}>
                    {t(m.tools ? 'chat.models.kindTools' : 'chat.models.kindSimple')}
                  </span>
                  {limits(m) ? (
                    <>
                      <span className="sr-only">{', '}</span>
                      <span className="models-live__limits">{limits(m)}</span>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint" data-el="models-state">
            {t(`chat.models.${view.kind}`)}
          </p>
        )}
      </div>
      {/* Put the irreversible conditions where they are seen before receiving */}
      <p className="modes__once" data-el="mode-once">
        {t('chat.mode.once')}
      </p>
      <BrokerNote />
      <p className="modes__gets" data-el="claim-gets" data-mode={mode}>
        {t(mode === 'tools' ? 'chat.claim.getsTools' : 'chat.claim.getsSimple')}
      </p>
      {mode === 'tools' && toolsState ? (
        <p className="mode__state" data-el="tools-state" data-kind={o?.kind}>
          {o?.kind === 'checking' ? <Spinner /> : null} {toolsState}
        </p>
      ) : null}
      {mode === 'simple' && o?.kind === 'refused' ? (
        <p className="hint" data-el="tools-state" data-kind="refused">
          {toolsState}
        </p>
      ) : null}
      {o && (o.kind === 'refused' || o.kind === 'unknown') && onRecheck ? (
        <RecheckButton onClick={onRecheck} lastAt={lastAt} />
      ) : null}
    </div>
  );
}
