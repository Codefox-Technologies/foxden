"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Id } from "@/lib/core/types";

/**
 * "all" means the view's QUERY, not the rows on screen: the batch action re-runs it on the server as this
 * person (lib/ui/bulk.ts), so it reaches rows not yet loaded. Unticking one row of an "all" leaves the rows
 * loaded in that scope ticked, minus that one. The selection clears when the filter, sort, grouping or view
 * changes (`resetKey`).
 */
export type Tri = "none" | "some" | "all";
export interface RowSelection {
  has(id: Id, sk?: string): boolean;
  /** How many are selected: the true count for "all". */
  count: number;
  /** Selected ids (explicit), or the "all" scope. */
  value: { ids: Id[] } | { all: true; sk: string | null; key?: unknown };
  viewState: Tri;
  groupState(sk: string, ids: readonly Id[]): Tri;
  toggle(id: Id, order: readonly Id[], shift: boolean): void;
  toggleGroup(sk: string, key: unknown, ids: readonly Id[]): void;
  toggleAll(): void;
  /** "Only the N shown": an "all" becomes the loaded rows in its scope. */
  narrow(loaded: readonly Id[]): void;
  clear(): void;
}

type State = { ids: ReadonlySet<Id>; all: null | { sk: string | null; key?: unknown }; anchor: Id | null };
const EMPTY: State = { ids: new Set(), all: null, anchor: null };

export function useRowSelection(opts: {
  resetKey: string; total: number; groupCount: (sk: string) => number;
  /** Loaded top-level rows by id → their section key (or "" ungrouped). */
  loaded: ReadonlyMap<Id, string>;
}): RowSelection {
  const [s, setS] = useState<State>(EMPTY);
  const key = useRef(opts.resetKey);
  useEffect(() => {
    if (key.current === opts.resetKey) return;
    key.current = opts.resetKey;
    setS(EMPTY);
  }, [opts.resetKey]);
  // A ticked record no longer among the rows (it left the view, or can't be read) drops out. Asked before the state is set:
  // `loaded` is a new map on every render while a write to the rows waits its turn, and an update queued for each one,
  // even one that changes nothing, renders the board again without end.
  useEffect(() => {
    if ([...s.ids].every((id) => opts.loaded.has(id))) return;
    setS((cur) => ({ ...cur, ids: new Set([...cur.ids].filter((id) => opts.loaded.has(id))) }));
  }, [s.ids, opts.loaded]);

  const inScope = useCallback((sk: string, all: State["all"]) => !!all && (all.sk === null || all.sk === sk), []);
  const has = useCallback((id: Id, sk?: string) => s.ids.has(id) || (!!s.all && (s.all.sk === null || s.all.sk === (sk ?? opts.loaded.get(id)))), [s, opts.loaded]);

  const scopeIds = (all: NonNullable<State["all"]>) => [...opts.loaded].filter(([, sk]) => all.sk === null || all.sk === sk).map(([id]) => id);

  const toggle = useCallback((id: Id, order: readonly Id[], shift: boolean) => {
    setS((cur) => {
      let ids = new Set(cur.ids);
      if (cur.all) ids = new Set(scopeIds(cur.all));
      const on = !(cur.ids.has(id) || (cur.all && (cur.all.sk === null || cur.all.sk === opts.loaded.get(id))));
      if (shift && cur.anchor && order.includes(cur.anchor)) {
        const a = order.indexOf(cur.anchor), b = order.indexOf(id);
        for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) if (on) ids.add(x); else ids.delete(x);
      } else if (on) ids.add(id);
      else ids.delete(id);
      return { ids, all: null, anchor: id };
    });
  }, [opts.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleGroup = useCallback((sk: string, groupKey: unknown, ids: readonly Id[]) => {
    setS((cur) => {
      if (cur.all && inScope(sk, cur.all)) {
        // Unticking a group out of "all of the view": the other groups' loaded rows stay ticked.
        if (cur.all.sk === null) return { ids: new Set(scopeIds(cur.all).filter((x) => opts.loaded.get(x) !== sk)), all: null, anchor: null };
        return EMPTY;
      }
      const loadedIn = ids.filter((x) => cur.ids.has(x));
      if (loadedIn.length && loadedIn.length === ids.length && opts.groupCount(sk) === ids.length) {
        const next = new Set(cur.ids);
        for (const x of ids) next.delete(x);
        return { ...cur, ids: next };
      }
      return { ids: new Set(), all: { sk, key: groupKey }, anchor: null };
    });
  }, [opts.loaded, opts.groupCount, inScope]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleAll = useCallback(() => setS((cur) => (cur.all?.sk === null ? EMPTY : { ids: new Set(), all: { sk: null }, anchor: null })), []);
  const narrow = useCallback((loaded: readonly Id[]) => setS({ ids: new Set(loaded), all: null, anchor: null }), []);
  const clear = useCallback(() => setS(EMPTY), []);

  return useMemo<RowSelection>(() => {
    const count = s.all ? (s.all.sk === null ? opts.total : opts.groupCount(s.all.sk)) : s.ids.size;
    return {
      has, count,
      value: s.all ? { all: true, sk: s.all.sk, key: s.all.key } : { ids: [...s.ids] },
      viewState: s.all?.sk === null ? "all" : count > 0 ? "some" : "none",
      groupState: (sk, ids) => {
        if (s.all && inScope(sk, s.all)) return "all";
        const n = ids.filter((x) => s.ids.has(x)).length;
        return n === 0 ? "none" : n === ids.length && n === opts.groupCount(sk) ? "all" : "some";
      },
      toggle, toggleGroup, toggleAll, narrow, clear,
    };
  }, [s, opts.total, opts.groupCount, has, inScope, toggle, toggleGroup, toggleAll, narrow, clear]);
}
