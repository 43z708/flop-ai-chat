import { useEffect, useId, useRef, useState } from 'react';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';
import type { MinerChoice, MinerLoad } from '../../lib/flop/direct/route';
import { useLocale, useT } from '../hooks/contexts';
import type { PaymentRail } from '../payment';
import { formatPlanck } from '../wallet';

type Route = NonNullable<PaymentRail['route']>;

/** Free seats, or why the miner takes no channel now (one short line). */
function SeatsLine({ load }: { load: MinerLoad | undefined }) {
  const t = useT();
  // Not read yet (or the chain is unreachable): say nothing rather than a guess
  if (!load) return null;
  if (load.blocked && load.blocked !== 'full')
    return (
      <span className="choice__state" data-blocked={load.blocked}>
        {t(`chat.route.${load.blocked === 'no_cap' ? 'noCap' : load.blocked}`)}
      </span>
    );
  return (
    <span className="choice__state" data-blocked={load.seatsFree === 0 ? 'full' : undefined}>
      {load.seatsFree === 0
        ? t('chat.route.full')
        : t('chat.route.seats', { n: String(load.seatsFree), total: String(load.seatsTotal) })}
    </span>
  );
}

/**
 * Where the next channel goes: "Automatic" (route.ts) or one listed miner, each with its free seats, model and
 * operator (and the author's involvement). A pick applies from the next message; it never interrupts an answer.
 */
export function MinerChoices({
  route,
  disabled,
  label: shown = true,
  onStart,
}: {
  route: Route;
  disabled?: boolean;
  label?: boolean;
  /** Each row starts with that miner at once (the miner dialog) instead of being a choice for the next message */
  onStart?: (c: MinerChoice) => void;
}) {
  const t = useT();
  const label = useId();
  const pick = (c: MinerChoice) => (onStart ? onStart(c) : route.choose(c));
  const radio = (c: MinerChoice) => (onStart ? {} : { role: 'radio' as const, 'aria-checked': route.choice === c });
  return (
    <div className="choice-group" data-el="miners">
      <p className={shown ? 'choice-group__label' : 'sr-only'} id={label}>
        {t('chat.route.label')}
      </p>
      <div
        className="choices choices--one"
        role={onStart ? 'group' : 'radiogroup'}
        aria-labelledby={label}
        data-start={onStart ? '' : undefined}
      >
        <button
          type="button"
          {...radio('auto')}
          className="choice choice--row"
          data-miner="auto"
          disabled={disabled}
          onClick={() => pick('auto')}
        >
          <span className="choice__head">{t('chat.route.auto')}</span>
          <span className="choice__line">{t('chat.route.autoNote')}</span>
          {onStart ? <span className="choice__go">{t('chat.start.go')}</span> : null}
        </button>
        {LISTED_MINERS.map((m) => (
          <button
            key={m.id}
            type="button"
            {...radio(m.id)}
            className="choice choice--row"
            data-miner={m.id}
            disabled={disabled}
            onClick={() => pick(m.id)}
          >
            <span className="choice__head">{t('chat.direct.minerName', { op: m.operator })}</span>
            <span className="choice__line choice__meta">
              {route.models[m.id] ? <code>{route.models[m.id]}</code> : null}
              <span className="plate plate--outline">{m.id}</span>
            </span>
            <SeatsLine load={route.loads.get(m.id)} />
            {m.authorInvolved ? (
              <span className="choice__disclose" data-el="author-involved">
                {t('chat.direct.authorInvolved')}
              </span>
            ) : null}
            {onStart ? <span className="choice__go">{t('chat.start.go')}</span> : null}
          </button>
        ))}
      </div>
      <p className="hint">{t('chat.route.seatsNote')}</p>
    </div>
  );
}

/**
 * Who runs the miners a message can reach, always on screen with the destination: for Automatic, every listed
 * operator (phase 1: Omakase only) and the author's involvement; for a pick, that miner's.
 */
export function RouteDisclosure({ picked }: { picked?: string }) {
  const t = useT();
  // Sentences are joined with a space in English and directly in Japanese
  const gap = useLocale() === 'ja' ? '' : ' ';
  const miners = picked ? LISTED_MINERS.filter((m) => m.id === picked) : LISTED_MINERS;
  const operators = [...new Set(miners.map((m) => m.operator))];
  const involved = miners.some((m) => m.authorInvolved);
  if (operators.length !== 1 && !involved) return null;
  return (
    <p className="choice__disclose" data-el="route-disclose">
      {operators.length === 1 && !picked ? t('chat.pay.onlyMiner', { op: operators[0] ?? '' }) : null}
      {involved ? (
        <>
          {operators.length === 1 && !picked ? gap : null}
          <span data-el="author-involved">{t(picked ? 'chat.direct.authorInvolved' : 'chat.pay.authorInvolved')}</span>
        </>
      ) : null}
    </p>
  );
}

/**
 * In the composer bar (like the model picker of other AI chat apps): the destination as a small button, opening the
 * choices in a panel above it. A pick applies from the next message. Escape or a click outside closes it.
 */
export function RoutePicker({ route, disabled }: { route: Route; disabled?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const picked = LISTED_MINERS.find((m) => m.id === route.choice);
  const active = LISTED_MINERS.find((m) => m.id === route.activeMinerId);
  const name = picked ? t('chat.direct.minerName', { op: picked.operator }) : t('chat.route.auto');
  useEffect(() => {
    if (!open) return;
    // Focus goes to the picked row, so the arrow keys and Tab start from there
    box.current?.querySelector<HTMLElement>('[aria-checked="true"], button:not(:disabled)')?.focus();
    const onDown = (e: PointerEvent) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div
      className="route-pick"
      data-el="route"
      ref={root}
      onBlur={(e) => {
        // Tabbing out of the panel closes it (a click outside is handled above)
        if (open && e.relatedTarget instanceof Node && !root.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="route-pick__btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panel}
        aria-label={`${t('chat.route.label')}: ${name}${picked ? ` (${picked.id})` : ''}`}
        title={t('chat.route.change')}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span data-el="route-current">{name}</span>
        {(picked ?? active) ? <span className="route-pick__now">{(picked ?? active)?.id}</span> : null}
        <svg className="route-pick__chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
      {open ? (
        <div id={panel} ref={box} className="route-pick__panel" role="dialog" aria-label={t('chat.route.label')}>
          <p className="route-pick__title">{t('chat.route.label')}</p>
          <MinerChoices
            route={{
              ...route,
              choose: (c) => {
                route.choose(c);
                setOpen(false);
                button.current?.focus();
              },
            }}
            disabled={disabled}
            label={false}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Under the input, always on screen before a send: what a send may lock and who runs the miners it can reach (and the
 * author's involvement), with who can read the messages. Short, in the meta size.
 */
export function RouteNote({ route }: { route: Route }) {
  const t = useT();
  const locale = useLocale();
  const gap = locale === 'ja' ? '' : ' ';
  const picked = LISTED_MINERS.find((m) => m.id === route.choice);
  const miners = picked ? [picked] : LISTED_MINERS;
  const operators = [...new Set(miners.map((m) => m.operator))];
  const involved = miners.some((m) => m.authorInvolved);
  const readBy = picked
    ? t('chat.route.readByOne', { op: picked.operator })
    : operators.length === 1
      ? t('chat.route.readBy', { op: operators[0] ?? '' })
      : t('chat.route.readByMany');
  // Never hidden with the keyboard up (the caps and the disclosure stay before every send); only the privacy part is
  return (
    <p className="hint route-note" data-el="route-note">
      {route.caps ? (
        <span data-el="route-caps">
          {t('chat.route.capsShort', {
            channel: formatPlanck(route.caps.channelPlanck, locale),
            budget: formatPlanck(route.caps.budgetPlanck, locale),
          })}
        </span>
      ) : null}
      {gap}
      <span data-el="route-disclose">
        {readBy}
        {involved ? (
          <>
            {gap}
            <span data-el="author-involved">{t('chat.route.authorShort')}</span>
          </>
        ) : null}
      </span>
      {gap}
      <span className="route-note__privacy">{t('chat.privacyShort')}</span>
    </p>
  );
}

/** The resume bar: the current destination in one line, with "Change" opening the choices. */
export function MinerRoute({ route, disabled }: { route: Route; disabled?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const picked = LISTED_MINERS.find((m) => m.id === route.choice);
  const active = LISTED_MINERS.find((m) => m.id === route.activeMinerId);
  const name = picked ? t('chat.direct.minerName', { op: picked.operator }) : t('chat.route.auto');
  return (
    <div className="route" data-el="route">
      <div className="route__line">
        <span className="route__label">{t('chat.route.label')}</span>
        <strong data-el="route-current">{name}</strong>
        {(picked ?? active) ? <span className="plate plate--outline">{(picked ?? active)?.id}</span> : null}

        <button
          type="button"
          className="textbtn"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((o) => !o)}
        >
          {t(open ? 'chat.pay.close' : 'chat.pay.switch')}
        </button>
      </div>
      <RouteDisclosure picked={picked?.id} />
      {/* Always next to the destination before a send: what a send may lock (the first send opens the channel) */}
      {route.caps ? (
        <p className="route__caps" data-el="route-caps">
          {t('chat.route.caps', {
            channel: formatPlanck(route.caps.channelPlanck, locale),
            budget: formatPlanck(route.caps.budgetPlanck, locale),
          })}
        </p>
      ) : null}
      {open ? (
        <div id={panel} className="route__panel">
          <MinerChoices
            route={{
              ...route,
              choose: (c) => {
                route.choose(c);
                setOpen(false);
              },
            }}
            disabled={disabled}
            label={false}
          />
        </div>
      ) : null}
    </div>
  );
}
