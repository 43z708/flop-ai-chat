// Reading the current FLOP-side state (offer and the model list). The policy is at the top of upstream.ts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createGateway, type LiveModel, type OfferResult } from '../../lib/flop/gateway';
import { OFFER_STALE_MS, recheckWait, type LiveModels, type ToolsOffer, type Upstream } from '../upstream';

export function useUpstream(
  offerFn?: (signal?: AbortSignal) => Promise<OfferResult>,
  listFn?: (signal?: AbortSignal) => Promise<LiveModel[]>,
): Upstream {
  // Creating them on every render would keep the effect running, so create them only once
  const { offer, list } = useMemo(() => {
    const g = createGateway();
    return { offer: offerFn ?? g.offer, list: listFn ?? g.listModels };
  }, [offerFn, listFn]);
  const [tools, setTools] = useState<ToolsOffer>({ kind: 'checking' });
  const [models, setModels] = useState<LiveModels>({ kind: 'checking' });
  const [lastAt, setLastAt] = useState<number | undefined>(undefined);
  const inflight = useRef<AbortController | null>(null);
  const listing = useRef<AbortController | null>(null);
  const last = useRef<number | undefined>(undefined);
  const listedAt = useRef<number | undefined>(undefined);
  // The list is read only once a screen that shows it has asked (the logged-out screen shows only the offer)
  const wantModels = useRef(false);
  // Redraw once when the answer becomes stale (does not re-read)
  const [, setTick] = useState(0);

  const runOffer = useCallback(() => {
    if (inflight.current) return;
    const ac = new AbortController();
    inflight.current = ac;
    setTools((t) => ({ kind: 'checking', at: 'at' in t ? t.at : undefined }));
    void offer(ac.signal).then((r) => {
      // If an aborted old request finishes later, do not clear the marker of the running new request
      if (inflight.current === ac) inflight.current = null;
      if (ac.signal.aborted) return;
      last.current = r.at;
      setLastAt(r.at);
      setTools(r);
    });
  }, [offer]);

  // Set apart from the offer, so a slow list never holds the offer's answer back.
  // The previous list stays on screen while it is re-read (it changes slowly; a flicker would hide it)
  const runList = useCallback(() => {
    if (listing.current) return;
    const ac = new AbortController();
    listing.current = ac;
    void list(ac.signal).then(
      (m) => done({ kind: 'listed', models: m, at: Date.now() }),
      () => done({ kind: 'unknown', at: Date.now() }),
    );
    function done(m: LiveModels & { at: number }) {
      if (listing.current === ac) listing.current = null;
      if (ac.signal.aborted) return;
      listedAt.current = m.at;
      setModels(m);
    }
  }, [list]);

  const stale = (at: number | undefined) => at === undefined || Date.now() - at > OFFER_STALE_MS;

  const ensure = useCallback<Upstream['ensure']>(
    (opts) => {
      if (opts?.models) wantModels.current = true;
      if (stale(last.current)) runOffer();
      if (wantModels.current && stale(listedAt.current)) runList();
    },
    [runOffer, runList],
  );

  const recheck = useCallback(() => {
    if (recheckWait(last.current, Date.now()) > 0) return;
    runOffer();
    if (wantModels.current) runList();
  }, [runOffer, runList]);

  useEffect(() => {
    if (lastAt === undefined) return;
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, lastAt + OFFER_STALE_MS + 1_000 - Date.now()));
    return () => clearTimeout(t);
  }, [lastAt]);

  useEffect(() => {
    // On returning to the tab, re-read what was read at least once and has gone stale
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (last.current !== undefined && stale(last.current)) runOffer();
      if (listedAt.current !== undefined && stale(listedAt.current)) runList();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      inflight.current?.abort();
      inflight.current = null;
      listing.current?.abort();
      listing.current = null;
    };
  }, [runOffer, runList]);

  return useMemo(() => ({ tools, models, recheck, ensure, lastAt }), [tools, models, recheck, ensure, lastAt]);
}
