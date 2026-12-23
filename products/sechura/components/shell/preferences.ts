"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { safeLocal } from "@/packages/brand/react/storage";
import { setPreferenceAction } from "@/app/(work)/settings/preferences-actions";

/**
 * `server` is the stored value the page was rendered with, or undefined when this person has never set it;
 * only then is the old localStorage key (`legacy`) handed over, and dropped unless `keepLegacy` (the rail's
 * own pins, which the brand Rail still reads). A change shows at once and is saved behind it, or once a burst
 * settles (`debounceMs`). This browser keeps a copy until a page agrees with it, so leaving at once never
 * loses the change (see readPending).
 */
let scope = "";
/** Whose copies these are (the shell sets it): one browser, two people, never each other's changes. */
export function setPendingScope(who: string): void { scope = who; }
export const preferenceScope = () => scope;
const pendingKey = (key: string) => `sechura:pending:${scope}:${key}`;

interface Pending { v: unknown; at: number; ok?: boolean }
/** A confirmed change still wins over a page read in the same moment (the read may have raced the save). */
const RACE_MS = 15_000;
/** An unconfirmed change (the page was left before the server answered) is sent again for this long. */
const RETRY_MS = 3_600_000;

function readRaw(key: string): Pending | null {
  try {
    const raw = safeLocal.get(pendingKey(key));
    const p = raw === null ? null : (JSON.parse(raw) as Pending);
    return p && typeof p === "object" && "v" in p && typeof p.at === "number" ? p : null;
  } catch {
    return null;
  }
}

/**
 * What this browser knows that the page it was given may not (`server`, what the page was rendered
 * with): a change not yet confirmed, or confirmed so recently that the page's read may have raced
 * it. Null once the page agrees, or the copy is old enough that the server's value is the truth.
 */
export function readPending<T>(key: string, server?: unknown): T | null {
  const p = readRaw(key);
  if (!p) return null;
  const age = Date.now() - p.at;
  if (JSON.stringify(p.v) === JSON.stringify(server ?? null) || (p.ok && age > RACE_MS) || age > RETRY_MS) {
    safeLocal.remove(pendingKey(key));
    return null;
  }
  return p.v as T;
}

export async function savePreference(key: string, value: unknown): Promise<boolean> {
  const at = pendingKey(key);
  const mine: Pending = { v: value, at: Date.now() };
  safeLocal.set(at, JSON.stringify(mine));
  const r = await setPreferenceAction(key, value);
  const now = readRaw(key);
  if (now && now.at === mine.at && JSON.stringify(now.v) === JSON.stringify(value)) {
    // A refusal (the value can't be kept) is dropped: sending it again would be refused again.
    if (r.ok) safeLocal.set(at, JSON.stringify({ ...mine, ok: true }));
    else if (r.code === "validation" || r.code === "not_found" || r.code === "forbidden") safeLocal.remove(at);
  }
  return !!r.ok;
}

export function usePreference<T>(key: string | null, server: T | undefined, opts: {
  fallback: T;
  legacy?: string;
  parse?: (raw: unknown) => T | null;
  keepLegacy?: boolean;
  /** Treats a handed-over value that is "nothing" (an empty list) as not worth saving. */
  empty?: (v: T) => boolean;
  debounceMs?: number;
}): [T, (next: T) => void] {
  const [state, setState] = useState<{ key: string | null; value: T }>({ key, value: server ?? opts.fallback });
  const latest = useRef(opts);
  latest.current = opts;
  // Another key (another view of the board): start from what the server sent for it.
  const value = state.key === key ? state.value : server ?? opts.fallback;
  useEffect(() => {
    if (state.key !== key) setState({ key, value: server ?? latest.current.fallback });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once per key: a change this browser made that the server may not have yet wins and is sent
  // again; else, when the server has nothing, the old localStorage key is handed over.
  useEffect(() => {
    const o = latest.current;
    if (!key) return;
    const unsent = readPending<T>(key, server);
    if (unsent !== null) {
      setState({ key, value: unsent });
      void savePreference(key, unsent);
      return;
    }
    if (server !== undefined || !o.legacy) return;
    const raw = safeLocal.get(o.legacy);
    if (raw === null) return;
    let parsed: T | null = null;
    try { parsed = (o.parse ?? ((x) => x as T))(JSON.parse(raw)); } catch { /* a bad value is no choice */ }
    if (parsed === null || o.empty?.(parsed)) return;
    setState({ key, value: parsed });
    void savePreference(key, parsed).then((ok) => { if (ok && !o.keepLegacy) safeLocal.remove(o.legacy!); });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<{ key: string; value: T } | null>(null);
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = null;
    if (p) void savePreference(p.key, p.value);
  }, []);
  // Leaving the page (or the view) saves what is waiting rather than dropping it.
  useEffect(() => flush, [key, flush]);
  const set = useCallback((next: T) => {
    setState({ key, value: next });
    if (!key) return;
    pending.current = { key, value: next };
    if (timer.current) clearTimeout(timer.current);
    const wait = latest.current.debounceMs ?? 0;
    if (wait > 0) {
      safeLocal.set(pendingKey(key), JSON.stringify({ v: next, at: Date.now() })); // kept from the first change of a burst
      timer.current = setTimeout(flush, wait);
    } else flush();
  }, [key, flush]);
  return [value, set];
}

/** Anything else reads as nothing. */
export const asStrings = (raw: unknown): string[] | null => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : null);
