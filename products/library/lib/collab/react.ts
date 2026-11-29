"use client";

/**
 * The page view's two hooks over `CollabProvider`: one provider per open page, and its state for the
 * Saving / Saved / Offline / Updating line (`COLLAB_WORDS`), with the page's clashes, comment threads and
 * open proposals as the collab service last sent them. On `reset` the page reloads with a fresh
 * token and doc, telling the person `LOST_EDITS_WORDS` first when `lostEdits` is set.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CollabProvider, type CollabProviderOptions, type CollabSnapshot } from "./client";

/** A provider for `options.pageId`, made after mount and destroyed with the component. */
export function useCollabProvider(options: CollabProviderOptions): CollabProvider | null {
  const [provider, setProvider] = useState<CollabProvider | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const { pageId, url } = options;
  useEffect(() => {
    const p = new CollabProvider({ ...latest.current, pageId, url, token: () => latest.current.token() });
    setProvider(p);
    return () => p.destroy();
  }, [pageId, url]);
  return provider;
}

const BEFORE: CollabSnapshot = { status: "connecting", unsaved: false, lostEdits: false, clashes: [], comments: [], proposals: [] };

export function useCollabStatus(provider: CollabProvider | null): CollabSnapshot {
  const subscribe = useCallback((fn: () => void) => provider?.subscribe(fn) ?? (() => {}), [provider]);
  return useSyncExternalStore(
    subscribe,
    () => provider?.snapshot ?? BEFORE,
    () => BEFORE,
  );
}
