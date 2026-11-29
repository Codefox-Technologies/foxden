"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import type { GraphPayload, LocalGraphPayload, SuitePayload } from "@/lib/graph/payload";
import { layout, type Positions } from "./layout";
import { buildModel, type GraphModel } from "./model";

/**
 * The graph's payloads in the browser: fetched from `/api/graph` (the reader's own session decides
 * what is in them, §7.5), modelled and laid out once, and kept for a short while, so going from home's
 * constellation to the graph screen, or back to a page, draws at once rather than asking again.
 */
export interface PreparedGraph {
  payload: GraphPayload;
  model: GraphModel;
  positions: Positions;
}

const KEEP_MS = 60_000;
const graphs = new Map<string, { at: number; promise: Promise<PreparedGraph> }>();
const locals = new Map<string, { at: number; promise: Promise<LocalGraphPayload> }>();

function kept<T>(cache: Map<string, { at: number; promise: Promise<T> }>, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.promise;
  const promise = load();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

export function loadGraph(space?: string): Promise<PreparedGraph> {
  const url = space ? `/api/graph?space=${encodeURIComponent(space)}` : "/api/graph";
  return kept(graphs, url, async () => {
    const payload = await apiFetch<GraphPayload>(url);
    const model = buildModel(payload);
    return { payload, model, positions: layout(model) };
  });
}

export function loadLocal(pageId: string, depth: 1 | 2 = 1): Promise<LocalGraphPayload> {
  return kept(locals, `${pageId}:${depth}`, () => apiFetch<LocalGraphPayload>(`/api/graph/pages/${encodeURIComponent(pageId)}?depth=${depth}`));
}

export function useGraph(space?: string): { graph: PreparedGraph | null; failed: boolean } {
  const [graph, setGraph] = useState<PreparedGraph | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    loadGraph(space).then(
      (g) => live && setGraph(g),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [space]);
  return { graph, failed };
}

/**
 * The suite layer (phase 4, §7.6): the records in Fennec, Arctic and Corsac the reader may see, for the whole graph
 * or one page's neighbourhood. Asked every time and never kept, so a record whose access was withdrawn is gone at
 * the next view; a failure is simply no records, and the graph draws without them.
 */
export function loadSuite(scope?: { page: string; depth: 1 | 2 }): Promise<SuitePayload> {
  return apiFetch<SuitePayload>(scope ? `/api/graph/suite?page=${encodeURIComponent(scope.page)}&depth=${scope.depth}` : "/api/graph/suite");
}

export function useSuite(scope?: { page: string; depth: 1 | 2 }): SuitePayload | null {
  const [suite, setSuite] = useState<SuitePayload | null>(null);
  const page = scope?.page;
  const depth = scope?.depth;
  useEffect(() => {
    let live = true;
    loadSuite(page ? { page, depth: depth ?? 1 } : undefined).then(
      (s) => live && setSuite(s),
      () => live && setSuite(null),
    );
    return () => {
      live = false;
    };
  }, [page, depth]);
  return suite;
}
