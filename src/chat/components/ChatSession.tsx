import { AssistantRuntimeProvider, AuiIf, ThreadPrimitive } from '@assistant-ui/react';
import { useEffect, useState, type ComponentProps } from 'react';
import type { Session } from '../../lib/flop/session';
import { useT, UserTextsContext } from '../hooks/contexts';
import { useChat } from '../hooks/useChat';
import { usePaymentRails } from '../hooks/usePaymentRails';
import { welcomeKeyTextKey } from '../allowance';
import { sendsLeft, type PaymentSource } from '../payment';
import { usePaymentPref } from '../prefs';
import { startSource } from '../rails';
import { AssistantMessage, UserMessage } from './Messages';
import { BudgetBar } from './BudgetBar';
import { Composer } from './Composer';
import { DepositFab } from './DepositFab';
import { DepositOverlay } from './DepositOverlay';
import { MinerDialog } from './MinerDialog';
import { HistorySidebar } from './HistorySidebar';
import { PaymentPicker } from './PaymentPicker';
import { ResumeBar } from './ResumeBar';
import { WalletWelcome } from './WalletWelcome';
import { Welcome } from './Welcome';
import { clearToasts, setSetupOnScreen, Toaster } from '../toast';

const isEmpty: AuiIf.Condition = (s) => s.thread.isEmpty;

/** One message, by role. A module-level function: ThreadPrimitive.Messages re-renders the list when `children` changes identity. */
type MessagesChildren = Extract<
  ComponentProps<typeof ThreadPrimitive.Messages>,
  { children: (value: never) => unknown }
>['children'];
const renderMessage: MessagesChildren = ({ message }) =>
  message.role === 'user' ? <UserMessage /> : message.role === 'assistant' ? <AssistantMessage /> : null;

/** The logged-in screen. Picks the payment source (rail) and hands the chat state (useChat) to the history, balance, conversation and composer components */
export function ChatSession({ session, locale }: { session: Session; locale: string }) {
  const t = useT();
  // The method picked last, remembered in this browser (prefs.ts); paying a miner directly until one is picked
  const [picked, setSource] = usePaymentPref();
  const source: PaymentSource = startSource(picked);
  const rails = usePaymentRails(session, locale, source);
  const rail = rails[source];
  const { state, budget } = rail;
  const chat = useChat(session, locale, rail);
  const deposit = source === 'wallet' ? rail.deposit : undefined;
  // The opening steps cover the chat until hidden; a new opening shows them again
  const [overlayHiddenFor, setOverlayHiddenFor] = useState<number | undefined>(undefined);
  const opening = deposit?.phase === 'opening' ? deposit.opening : undefined;
  const { ready, messages, running } = chat;
  // The setup steps open with the payment choice on every width (the bar also names the method and can change it)
  const setupPicker = (
    <div className="setup-pay">
      <PaymentPicker value={source} onChange={setSource} disabled={running} />
    </div>
  );

  // A chat from the history while the method still needs a step: the conversation stays, and a short bar replaces the input
  // Only a step the user has to take (get $FLOP, try again, pick the chat type for credits) replaces the input; while
  // steps run by themselves (reading the balance, connecting to a miner) the input shows, locked, and a toast says why
  const needsUser =
    state.status === 'setup' &&
    (state.funds.status === 'todo' ||
      state.funds.status === 'error' ||
      (source === 'wallet'
        ? state.direct?.status === 'error'
        : state.claim?.status === 'todo' || state.claim?.status === 'error'));
  const resuming = messages.length > 0 && needsUser;
  // While the setup steps are on screen they say what is running; the same toasts wait until they are not
  const setupShown = state.status === 'setup' && messages.length === 0;
  useEffect(() => {
    setSetupOnScreen(setupShown);
  }, [setupShown]);
  // This screen is one login (keyed by address): its toasts go with it
  useEffect(
    () => () => {
      setSetupOnScreen(false);
      clearToasts();
    },
    [],
  );
  const welcome =
    source === 'wallet' ? (
      <WalletWelcome rail={rail} keyTextKey={welcomeKeyTextKey(session)} picker={setupPicker} />
    ) : (
      <Welcome rail={rail} keyTextKey={welcomeKeyTextKey(session)} picker={setupPicker} />
    );

  return (
    <AssistantRuntimeProvider runtime={chat.runtime}>
      <UserTextsContext.Provider value={chat.userTexts}>
        {/* While preparing, grow to fit the length of the steps and scroll the whole page (so the inner scroll does not hide the buttons) */}
        <div className={state.status === 'setup' && messages.length === 0 ? 'chat chat--setup' : 'chat'}>
          <HistorySidebar
            threads={chat.threads}
            currentId={chat.current?.id}
            running={running}
            persistent={session.savesData}
            wallet={session.kind === 'extension'}
            locale={locale}
            onNew={chat.newChat}
            onSelect={chat.selectThread}
            onRemove={chat.removeThread}
          />

          <section className="chat__main" aria-label={t('chat.title')}>
            {budget ? (
              <BudgetBar
                picker={<PaymentPicker value={source} onChange={setSource} disabled={running} />}
                budget={budget}
                state={state}
                wallet={rail.wallet}
                left={ready && budget.rate ? sendsLeft(chat.sentAt.current, budget.rate, chat.now) : undefined}
                now={chat.now}
                locale={locale}
                modelDownAt={chat.modelDownAt}
                recent={chat.recent}
              />
            ) : null}
            <ThreadPrimitive.Root className="chat__thread-root">
              <Toaster closeLabel={t('chat.toast.close')} />
              {source === 'wallet' && ready && rail.route?.asking && !opening ? (
                <MinerDialog route={rail.route} />
              ) : null}
              {opening && overlayHiddenFor !== opening.since ? (
                <DepositOverlay
                  opening={opening}
                  planck={deposit?.planck ?? 0n}
                  locale={locale}
                  onHide={() => setOverlayHiddenFor(opening.since)}
                />
              ) : null}
              <ThreadPrimitive.Viewport className="chat__viewport" autoScroll={messages.length > 0}>
                <AuiIf condition={isEmpty}>{welcome}</AuiIf>
                <ThreadPrimitive.Messages>{renderMessage}</ThreadPrimitive.Messages>
              </ThreadPrimitive.Viewport>
              {resuming ? (
                <div className="chat__composer-wrap">
                  <ResumeBar
                    rail={rail}
                    source={source}
                    steps={<Welcome rail={rail} keyTextKey={welcomeKeyTextKey(session)} picker={null} />}
                  />
                </div>
              ) : (
                <Composer
                  {...(source === 'wallet' && ready && rail.route ? { route: rail.route } : {})}
                  tools={rail.limits?.tools}
                  ready={ready}
                  state={state}
                  hasMessages={messages.length > 0}
                  notice={chat.notice}
                  {...(deposit
                    ? {
                        fab: (
                          <DepositFab
                            deposit={deposit}
                            locale={locale}
                            onShowOpening={() => setOverlayHiddenFor(undefined)}
                          />
                        ),
                      }
                    : {})}
                  cooldownLeft={chat.cooldownLeft}
                  rateMax={budget?.rate?.max}
                  modelDownAt={chat.modelDownAt}
                  model={budget?.model}
                  running={running}
                  failure={chat.failure}
                  recent={chat.recent}
                  expiresAt={budget?.expiresAt}
                  now={chat.now}
                  sendsLeftNow={
                    ready && budget?.rate ? sendsLeft(chat.sentAt.current, budget.rate, chat.now) : undefined
                  }
                />
              )}
            </ThreadPrimitive.Root>
          </section>
        </div>
      </UserTextsContext.Provider>
    </AssistantRuntimeProvider>
  );
}
