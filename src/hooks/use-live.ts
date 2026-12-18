"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * The time, refreshed every minute and whenever the tab comes back into
 * view: front-desk screens stay open all day. Loaders take `now` as their
 * nonce, so this is also what keeps a page's data fresh.
 */
export function useLive(): { now: Date; refresh: () => void } {
  const [now, setNow] = useState(() => new Date());
  const refresh = useCallback(() => setNow(new Date()), []);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && refresh();
    const id = window.setInterval(onVisible, 60_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  return { now, refresh };
}

export interface Loaded<T> {
  /** null until the first answer for this key. */
  data: T | null;
  /** The latest request failed; `data` may still hold the one before it. */
  failed: boolean;
}

/**
 * Run `load` for a key, and again whenever `nonce` changes. A new key
 * starts empty; a new nonce keeps what's on screen until the fresh answer
 * is in. A null key loads nothing.
 */
export function useLoad<T>(key: string | null, nonce: unknown, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<(Loaded<T> & { key: string }) | null>(null);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    load()
      .then((data) => live && setState({ key, data, failed: false }))
      .catch((err) => {
        console.error(`Loading ${key} failed:`, err);
        if (live) setState((s) => ({ key, data: s?.key === key ? s.data : null, failed: true }));
      });
    return () => {
      live = false;
    };
    // `key` names everything `load` depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);
  return key !== null && state?.key === key ? state : { data: null, failed: false };
}
