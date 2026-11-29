"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch, ApiError } from "@codefox/shared/http/client.ts";
import { Button } from "@/packages/brand/react/controls";
import { toastError } from "@/packages/brand/react/Toaster";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import type { GraphModel } from "./model";
import { describePath, pathRows, type PathAnswer } from "./path";

/**
 * The Path lens's panel (§7.4): "how are A and B connected?". With two pages pinned it asks
 * `/api/graph/path` and draws the chain as a numbered list, each page a button that focuses it and each
 * hop saying which way the link runs and its typed name. The integrator lights the same chain on the
 * canvas with `pathMask(model, answer)`; `onAnswer` hands it the answer. A page the reader cannot open
 * answers like no path (the route is a 404 for both), so the panel never says which end failed.
 */
type State = { key: string; answer: PathAnswer } | { key: string; failed: true };

export function PathPanel({ from, to, model, onFocus, onClear, onAnswer, empty }: {
  from?: string;
  to?: string;
  model: GraphModel;
  onFocus: (pageId: string) => void;
  onClear: () => void;
  /** Called with each settled answer (null while pending or cleared), to light the path on the canvas. */
  onAnswer?: (answer: PathAnswer | null) => void;
  /** What stands in the panel until two pages are chosen: the screen's own way to choose them. */
  empty?: ReactNode;
}) {
  const key = from && to ? `${from}\n${to}` : "";
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    if (!key) return;
    const ctl = new AbortController();
    apiFetch<PathAnswer>(`/api/graph/path?from=${encodeURIComponent(from!)}&to=${encodeURIComponent(to!)}`, { signal: ctl.signal })
      .then((answer) => setState({ key, answer }))
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 404) setState({ key, answer: { found: false, reason: "not-connected", steps: 0 } });
        else {
          // Two pages the person chose: said in the panel and in a toast.
          setState({ key, failed: true });
          toastError("Could not find the path", err);
        }
      });
    return () => ctl.abort();
  }, [key, from, to]);

  const current = state && state.key === key ? state : null;
  const answer = current && "answer" in current ? current.answer : null;
  useEffect(() => {
    onAnswer?.(answer);
  }, [answer, onAnswer]);

  const rows = useMemo(() => (answer?.found ? pathRows(answer) : []), [answer]);
  const titleOf = (id: string) => {
    const i = model.payload.nodes.id.indexOf(id);
    return i >= 0 ? model.payload.nodes.title[i]! : id;
  };

  if (!key) return empty ?? <EmptyState bare headingLevel={2} title="Choose two pages to see how they connect" hint="Choose a page, then a second one." />;
  if (!current)
    return (
      <Loading label="Finding the path">
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} height={28} style={{ marginBlockEnd: 8 }} />
        ))}
      </Loading>
    );
  if ("failed" in current)
    return (
      <div role="alert">
        <p>The path could not be loaded.</p>
        <Button size="sm" onClick={() => setState(null)}>Try again</Button>
      </div>
    );

  const said = describePath(answer!);
  return (
    <section aria-label="Path">
      <p className="fx-sr-only" aria-live="polite">{said}</p>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <p>{answer!.found ? (answer!.hops.length ? `${answer!.hops.length} ${answer!.hops.length === 1 ? "step" : "steps"}` : "Same page") : said}</p>
        <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
      </div>
      {answer!.found && (
        <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {rows.map((r, i) => (
            <li key={r.page.id} style={{ marginBlockStart: 8 }}>
              {r.via && (
                <p style={{ margin: 0, opacity: 0.7 }}>
                  {r.via.word}
                  {r.via.type ? <> <span className="fx-chip">{r.via.type}</span></> : null}
                </p>
              )}
              <button type="button" className="fx-btn" onClick={() => onFocus(r.page.id)}>
                {i + 1}. {titleOf(r.page.id) || r.page.title}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
