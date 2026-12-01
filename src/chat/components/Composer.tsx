import { AuiIf, ComposerPrimitive } from '@assistant-ui/react';
import type { ReactNode } from 'react';
import { useT } from '../hooks/contexts';
import type { PaymentRail, RailState } from '../payment';
import { toast } from '../toast';
import { useToolsPref } from '../prefs';
import type { FailureView, RecentResult as Recent } from '../failure';
import { EndedNotice } from './EndedNotice';
import { FailureNotice } from './FailureNotice';
import { RecentResult } from './RecentResult';
import { RoutePicker, RouteNote } from './MinerRoute';

// Stable references (AuiIf re-selects when `condition` changes identity)
const isIdle: AuiIf.Condition = (s) => !s.thread.isRunning;
const isRunning: AuiIf.Condition = (s) => s.thread.isRunning;

type ToolsAvailability = NonNullable<PaymentRail['limits']>['tools'];
type Route = NonNullable<PaymentRail['route']>;

/**
 * The tools switch under the input (on by default; remembered in this browser). On: the tool definitions go with the
 * message and the model decides whether to call one. Where tools cannot be used it stays visible, dimmed and off, and
 * pressing it says why.
 */
function ToolsChip({ tools }: { tools: ToolsAvailability | undefined }) {
  const t = useT();
  const [on, setOn] = useToolsPref();
  const available = tools?.available === true;
  const pressed = available && on;
  const why =
    tools && !tools.available ? t(tools.reason === 'key' ? 'chat.tools.offKey' : 'chat.tools.offModel') : undefined;
  return (
    <button
      type="button"
      className="tools-chip"
      data-el="tools-chip"
      aria-pressed={pressed}
      aria-disabled={!available}
      title={why ?? t(pressed ? 'chat.tools.onHint' : 'chat.tools.offHint')}
      onClick={() => {
        if (why) toast({ id: 'tools-off', kind: 'info', text: why });
        else if (available) setOn(!on);
      }}
    >
      <span className="tools-chip__mark" aria-hidden="true">
        {pressed ? '✓' : ''}
      </span>
      <span className="tools-chip__label">{t('chat.tools.label')}</span>
    </button>
  );
}

/** The input box with send and stop buttons. Above it shows notices, the end of credits, and the wait time */
export function Composer({
  route,
  tools,
  ready,
  state,
  hasMessages,
  notice,
  fab,
  cooldownLeft,
  rateMax,
  modelDownAt,
  model,
  running,
  failure,
  recent,
  expiresAt,
  now,
  sendsLeftNow,
}: {
  /** wallet: where the next channel goes (a picker in the bar, and the caps and disclosure under the input) */
  route?: Route;
  /** Whether a message can carry tools now (the switch decides whether it does) */
  tools: ToolsAvailability | undefined;
  ready: boolean;
  state: RailState;
  hasMessages: boolean;
  notice: string;
  /** Floats above the input (the deposit button, DepositFab) */
  fab?: ReactNode;
  cooldownLeft: number;
  /** Sends allowed per minute (the gateway's limit, from the budget), shown with the wait */
  rateMax: number | undefined;
  modelDownAt: number | null;
  model: string | undefined;
  running: boolean;
  failure: FailureView | null;
  recent: Recent;
  expiresAt: number | undefined;
  now: number;
  sendsLeftNow: number | undefined;
}) {
  const t = useT();
  return (
    <div className="chat__composer-wrap">
      {fab}
      {notice ? (
        <p className="status" data-busy="" aria-live="polite">
          {notice}
        </p>
      ) : null}
      {state.status === 'ended' && hasMessages ? <EndedNotice reason={state.reason} /> : null}
      {cooldownLeft > 0 && rateMax !== undefined ? (
        <p className="status" aria-live="polite">
          {t('chat.cooldown', { s: String(cooldownLeft), max: String(rateMax) })}
        </p>
      ) : null}
      {failure && !running ? (
        <FailureNotice
          view={failure}
          expiresAt={expiresAt}
          now={now}
          sendsLeftNow={sendsLeftNow}
          cooldownLeft={cooldownLeft}
          answeredAt={recent.answeredAt}
        />
      ) : (
        <RecentResult recent={recent} />
      )}
      <ComposerPrimitive.Root className="chat__composer">
        <ComposerPrimitive.Input
          className="chat__input"
          placeholder={
            ready
              ? modelDownAt !== null
                ? t('chat.placeholderDown', { m: model ?? '' })
                : t('chat.placeholder')
              : state.status === 'ended'
                ? t('chat.placeholderEnded')
                : // Only while a step runs by itself (a step the user must take replaces the input)
                  t('chat.placeholderLocked')
          }
          aria-label={t('chat.placeholder')}
          rows={1}
          maxLength={8000}
          // Show "send" on the soft keyboard's Enter key (Enter sends; Shift+Enter inserts a newline; phones also have a send button)
          enterKeyHint="send"
          // Enter while responding does nothing (does not send or insert a newline). Shift+Enter newlines and Enter during IME composition are left as is
          onKeyDown={(e) => {
            if (
              running &&
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              // eslint-disable-next-line @typescript-eslint/no-deprecated -- keyCode 229 is still how Safari reports the Enter that confirms an IME composition (isComposing is already false then); there is no replacement
              e.nativeEvent.keyCode !== 229
            )
              e.preventDefault();
          }}
        />
        <div className="chat__composer-bar">
          <div className="chat__composer-tools">
            <ToolsChip tools={tools} />
            {route ? <RoutePicker route={route} disabled={running} /> : null}
          </div>
          <AuiIf condition={isIdle}>
            <ComposerPrimitive.Send className="btn chat__send">{t('chat.send')}</ComposerPrimitive.Send>
          </AuiIf>
          <AuiIf condition={isRunning}>
            <ComposerPrimitive.Cancel className="btn btn--quiet chat__send">{t('chat.stop')}</ComposerPrimitive.Cancel>
          </AuiIf>
        </div>
      </ComposerPrimitive.Root>
      {route ? <RouteNote route={route} /> : <p className="hint chat__privacy">{t('chat.privacy')}</p>}
    </div>
  );
}
