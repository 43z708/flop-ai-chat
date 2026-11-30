// Conversation state during one login, and the send flow (summarize, send, save). It holds no UI components.
// - Does not send while responding (runningRef). When the screen is unmounted, stops the answer being received (does not keep using credits).
// - History is encrypted and stored by store.ts with the login's key.
import { useExternalStoreRuntime, type AppendMessage, type ThreadMessageLike } from '@assistant-ui/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '../../lib/flop/session';
import { abortableSleep } from '../../lib/flop/abort';
import { fitContext } from '../context';
import { creditsCheck, type FailureView, type RecentResult } from '../failure';
import type { ChatMode, PaymentRail, SendFailure } from '../payment';
import { useToolsPref } from '../prefs';
import { deleteThread, listThreads, saveThread, type ChatMessage, type ThreadData } from '../store';
import { HISTORY_CLEARED_EVENT } from '../../lib/flop/db';
import { appendedText, stopRunningTools, toThreadMessage, type Phase } from '../thread-message';
import { dismissToast, toast } from '../toast';
import { useT } from './contexts';
import { useRequestRate } from './useRequestRate';

const newId = () => crypto.randomUUID();
/** Margin when waiting for a slot to free up for a send after a search tool */
const SLOT_MARGIN_MS = 250;
/** A reading of the remaining credits older than this is read again before a send, so the before and after values are comparable */
const CREDITS_FRESH_MS = 60_000;
const isCurrent = (readAt: number | undefined) => readAt !== undefined && Date.now() - readAt < CREDITS_FRESH_MS;

export function useChat(session: Session, locale: string, rail: PaymentRail) {
  const t = useT();
  const { state, budget } = rail;
  const ready = state.status === 'ready' && budget !== undefined && rail.limits !== undefined;
  const [threads, setThreads] = useState<ThreadData[]>([]);
  const [current, setCurrent] = useState<ThreadData | null>(null);
  const [running, setRunning] = useState(false);
  // Do not send while responding (the UI turns into "Stop" and Enter cannot send, but the handler guards as well just in case)
  const runningRef = useRef(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [notice, setNotice] = useState('');
  const { sentAt, now, setNow, setCooldownUntil, cooldownLeft, countRequest } = useRequestRate(ready);
  const abortRef = useRef<AbortController | null>(null);
  // Time when the model on the FLOP side was found not responding (sending may still succeed, so sending is not blocked)
  const [modelDownAt, setModelDownAt] = useState<number | null>(null);
  // The last failed send and the credits measured around it (memory only; cleared by the next send, a chat switch or a new chat)
  const [failure, setFailure] = useState<FailureView | null>(null);
  // The last send FLOP refused and the last answer that came back, in this browser only (memory only, never stored)
  const [recent, setRecent] = useState<RecentResult>({ refusedAt: null, answeredAt: null });
  // Used to put the sent text back into the input on failure
  const composerRef = useRef<{ getState(): { text: string }; setText(text: string): void } | null>(null);

  useEffect(() => {
    void listThreads(session).then(setThreads);
    // "Delete all history" in the account menu (account.ts): drop the list and the open chat
    const cleared = () => {
      abortRef.current?.abort();
      setCurrent(null);
      setThreads([]);
    };
    window.addEventListener(HISTORY_CLEARED_EVENT, cleared);
    return () => window.removeEventListener(HISTORY_CLEARED_EVENT, cleared);
  }, [session]);
  // When the screen is unmounted, stop the answer being received (does not keep using credits)
  useEffect(() => () => abortRef.current?.abort(), []);

  // Tell the user about a failed save once per login (the chat keeps working; only the history is affected)
  const saveWarned = useRef(false);
  useEffect(() => {
    saveWarned.current = false;
  }, [session]);

  const persist = useCallback(
    async (thread: ThreadData) => {
      const saved = await saveThread(session, thread);
      setThreads((list) => [thread, ...list.filter((x) => x.id !== thread.id)]);
      if (!saved && !saveWarned.current) {
        saveWarned.current = true;
        toast({ id: 'save-failed', kind: 'error', text: t('chat.saveFailed'), duration: 10_000 });
      }
    },
    [session, t],
  );

  const messages = useMemo(() => current?.messages ?? [], [current]);

  const [toolsOn] = useToolsPref();
  const onNew = useCallback(
    async (message: AppendMessage) => {
      const limits = rail.limits;
      if (!ready || !limits || runningRef.current) return;
      const text = appendedText(message);
      if (!text) return;
      const { rate } = budget;
      const nowMs = Date.now();
      const base: ThreadData = current ?? {
        id: newId(),
        title: text.slice(0, 40),
        createdAt: nowMs,
        updatedAt: nowMs,
        messages: [],
      };
      const user: ChatMessage = { id: newId(), role: 'user', text, createdAt: nowMs };
      // The switch under the input decides per message; it counts only where the method can use tools
      const mode: ChatMode = toolsOn && limits.tools.available ? 'tools' : 'simple';
      const fitOpts = {
        model: budget.model ?? '',
        mode,
        promptTokens: limits.promptTokens,
        maxTokens: limits.maxTokens,
      };
      // If the question alone exceeds the input limit, do not send (tell before sending, and keep the text in the input)
      const tooLong = fitContext({ ...fitOpts, history: [...base.messages, user], summary: base.summary }).tooLong;
      if (tooLong) {
        toast({
          id: 'too-long',
          kind: 'error',
          text: t('chat.tooLong', {
            n: tooLong.tokens.toLocaleString(locale),
            max: tooLong.limit.toLocaleString(locale),
          }),
        });
        const composer = composerRef.current;
        if (composer && !composer.getState().text) composer.setText(text);
        return;
      }
      if (rate) {
        sentAt.current = sentAt.current.filter((x) => nowMs - x < rate.windowMs);
        if (sentAt.current.length >= rate.max) {
          // Do not send. Show the wait time and put the typed text back into the input (never discard it silently)
          setCooldownUntil((sentAt.current[0] ?? nowMs) + rate.windowMs);
          setNow(nowMs);
          const composer = composerRef.current;
          if (composer && !composer.getState().text) composer.setText(text);
          return;
        }
      }
      countRequest(rate);
      setNotice('');
      dismissToast('note');
      setFailure(null);
      // The credits before this send, to compare with a re-read if it fails. Only a current reading counts (see below)
      let creditsBefore = isCurrent(budget.remainingAt) ? budget.remainingFlop : undefined;
      let summarySent = false;

      const reply: ChatMessage = { id: newId(), role: 'assistant', text: '', createdAt: nowMs };
      let thread: ThreadData = { ...base, updatedAt: nowMs, messages: [...base.messages, user, reply] };
      setCurrent(thread);
      runningRef.current = true;
      setRunning(true);
      setPhase({ step: 1, writing: false });

      const controller = new AbortController();
      abortRef.current = controller;
      const update = (patch: Partial<ChatMessage>) => {
        thread = { ...thread, messages: thread.messages.map((m) => (m.id === reply.id ? { ...m, ...patch } : m)) };
        setCurrent(thread);
      };
      let frame = 0;
      // Time of the last send to the gateway or the last received response text (used for the timeout decision; excludes summary and tool time and a disconnect mid-response)
      let sentAtMs = Date.now();
      try {
        // Fit within the input limit. Older exchanges that overflow are summarized and attached (the summary send also counts toward "this minute"; if there is no room, skip summarizing this time)
        let fit = fitContext({ ...fitOpts, history: thread.messages.slice(0, -1), summary: thread.summary });
        const inWindow = rate ? sentAt.current.filter((x) => Date.now() - x < rate.windowMs).length : 0;
        const lastToSummarize = fit.toSummarize.at(-1);
        if (lastToSummarize && (!rate || inWindow + 1 <= rate.max)) {
          setPhase({ step: 0, writing: false, summarizing: true });
          countRequest(rate);
          summarySent = true;
          try {
            const summaryText = await rail.summarize({
              previous: fit.summarized > 0 ? thread.summary?.text : undefined,
              messages: fit.toSummarize,
              signal: controller.signal,
            });
            thread = { ...thread, summary: { text: summaryText, through: lastToSummarize.id } };
            fit = fitContext({ ...fitOpts, history: thread.messages.slice(0, -1), summary: thread.summary });
          } catch (e) {
            if (controller.signal.aborted) throw e;
            // Ask for the answer even if summarizing fails (older messages not in the summary are not sent, and the count is shown)
          }
          setPhase({ step: 1, writing: false });
        }
        if (fit.dropped.length > 0) update({ context: { dropped: fit.dropped.length, summarized: fit.summarized } });
        // A summary used credits and an old reading may have missed other use: take a fresh baseline, so the comparison after a
        // failure covers only this send (unreadable means "could not check", never a guess)
        if (summarySent || creditsBefore === undefined) creditsBefore = await rail.refresh().catch(() => undefined);
        sentAtMs = Date.now();
        const r = await rail.send({
          messages: fit.turns,
          mode,
          signal: controller.signal,
          locale: locale === 'ja' ? 'ja' : 'en',
          onText: (full) => {
            sentAtMs = Date.now();
            setPhase((p) => (p && !p.writing ? { ...p, writing: true } : p));
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => update({ text: full }));
          },
          onTools: (tools) => update({ tools }),
          onStep: (step) => {
            sentAtMs = Date.now();
            setPhase({ step, writing: false });
          },
          // A send after a tool waits until the 2-per-minute slot frees up, then sends and counts it (FLOP does not expose Retry-After, so wait before hitting 429)
          takeSlot: async (signal) => {
            sentAtMs = Date.now();
            if (!rate) {
              countRequest(rate);
              return;
            }
            for (;;) {
              const at = Date.now();
              sentAt.current = sentAt.current.filter((x) => at - x < rate.windowMs);
              if (sentAt.current.length < rate.max) break;
              const waitMs = (sentAt.current[0] ?? at) + rate.windowMs - at + SLOT_MARGIN_MS;
              setNotice(t('chat.waitRate', { s: String(Math.ceil(waitMs / 1000)), max: String(rate.max) }));
              await abortableSleep(waitMs, signal);
            }
            setNotice('');
            dismissToast('note');
            countRequest(rate);
            sentAtMs = Date.now();
          },
          onWait: (s) => setNotice(s > 0 && rate ? t('chat.waitRate', { s: String(s), max: String(rate.max) }) : ''),
          // A step the send waits on (opening a payment channel): a toast while it runs
          onNote: (key) => {
            if (key) toast({ id: 'note', kind: 'busy', text: t(key) });
            else dismissToast('note');
          },
        });
        cancelAnimationFrame(frame);
        setNotice('');
        dismissToast('note');
        update({
          text: r.text,
          ...r.spend,
          ...(r.tools ? { tools: r.tools } : {}),
          error: r.finishReason === 'length' ? 'chat.truncated' : undefined,
        });
        setModelDownAt(null);
        // An answer came back: the earlier refusal is no longer the latest news
        setRecent({ refusedAt: null, answeredAt: Date.now() });
      } catch (e) {
        cancelAnimationFrame(frame);
        if (controller.signal.aborted) {
          // Stop: keep the partial answer and mark the tools that were running as "stopped"
          const tools = thread.messages.find((m) => m.id === reply.id)?.tools;
          update({
            error: 'chat.stopped',
            ...(tools ? { tools: stopRunningTools(tools) } : {}),
          });
          setNotice('');
          dismissToast('note');
        } else {
          // Whatever goes wrong while explaining the failure, the user still gets a notice, the text back and a usable screen
          let f: SendFailure = { key: 'chat.errReply' };
          let creditsAfter: number | undefined;
          try {
            // Read the remaining credits again, so the notice can say what happened to them from a measurement
            creditsAfter = await rail.refresh().catch(() => undefined);
            f = await rail.fail(e, Date.now() - sentAtMs);
          } catch {
            // The default notice (a generic failure) stands
          }
          const failedAt = Date.now();
          if (f.retryAfterSeconds) setCooldownUntil(failedAt + f.retryAfterSeconds * 1000);
          setModelDownAt(f.modelDown ? failedAt : null);
          if (f.fromFlop) setRecent((r) => ({ ...r, refusedAt: failedAt }));
          setNotice('');
          dismissToast('note');
          update({ error: f.key });
          // Put the sent text back into the input so it can be resent without retyping (do not overwrite text being typed)
          const composer = composerRef.current;
          const restored = !!composer && !composer.getState().text;
          if (composer && restored) composer.setText(text);
          setFailure({
            failure: f,
            at: failedAt,
            credits: creditsCheck(creditsBefore, creditsAfter, failedAt),
            measured: rail.route ? 'balance' : 'credits',
            text,
            restored,
          });
        }
      } finally {
        abortRef.current = null;
        runningRef.current = false;
        setRunning(false);
        setPhase(null);
        thread = { ...thread, updatedAt: Date.now() };
        setCurrent(thread);
        await persist(thread);
      }
    },
    [ready, budget, rail, current, persist, locale, t, countRequest, sentAt, setCooldownUntil, setNow, toolsOn],
  );

  const convertMessage = useCallback(
    (m: ChatMessage): ThreadMessageLike => toThreadMessage(m, { isLast: m.id === messages.at(-1)?.id, running, phase }),
    [messages, running, phase],
  );

  const runtime = useExternalStoreRuntime<ChatMessage>({
    messages,
    isRunning: running,
    isDisabled: !ready,
    isSendDisabled: cooldownLeft > 0,
    convertMessage,
    onNew,
    onCancel: () => {
      abortRef.current?.abort();
      return Promise.resolve();
    },
  });
  composerRef.current = runtime.thread.composer;

  const clearFailure = () => setFailure(null);
  // The save notice is about the chat on screen: it goes when the user moves to another
  const newChat = () => {
    if (running) return;
    dismissToast('save-failed');
    clearFailure();
    setCurrent(null);
  };
  const selectThread = (thread: ThreadData | null) => {
    dismissToast('save-failed');
    clearFailure();
    setCurrent(thread);
  };
  /** Erase at once, then offer "Undo" in a toast (it saves the chat again from what is on screen) */
  const removeThread = (id: string) => {
    if (running) return;
    const gone = threads.find((x) => x.id === id);
    if (!gone) return;
    const putBack = () =>
      setThreads((list) => [gone, ...list.filter((x) => x.id !== id)].sort((a, b) => b.updatedAt - a.updatedAt));
    setThreads((list) => list.filter((x) => x.id !== id));
    if (current?.id === id) setCurrent(null);
    void deleteThread(session, id).then((ok) => {
      // If the record could not be erased, keep it in the list and say so (it would come back on the next load anyway)
      if (!ok) {
        putBack();
        toast({ kind: 'error', text: t('chat.deleteFailed') });
        return;
      }
      toast({
        id: `del-${id}`,
        kind: 'info',
        text: t('chat.toast.deleted'),
        action: {
          label: t('chat.toast.undo'),
          run: () => {
            putBack();
            void saveThread(session, gone).then((saved) => {
              if (!saved) toast({ id: 'save-failed', kind: 'error', text: t('chat.saveFailed'), duration: 10_000 });
            });
          },
        },
      });
    });
  };

  const userTexts = useMemo(() => messages.filter((m) => m.role === 'user').map((m) => m.text), [messages]);

  return {
    ready,
    runtime,
    threads,
    current,
    messages,
    userTexts,
    running,
    notice,
    modelDownAt,
    failure,
    recent,
    now,
    sentAt,
    cooldownLeft,
    newChat,
    selectThread,
    removeThread,
  };
}
