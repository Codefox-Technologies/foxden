"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { usePreview } from "@/components/preview/PreviewProvider";
import { Button } from "@/packages/brand/react/controls";
import { toastError } from "@/packages/brand/react/Toaster";
import type { Suggestion } from "@/lib/graph/suggestions";

/**
 * Tend's queue (graph rework): pages whose title is written in another page with no link between
 * them, from `GET /api/graph/suggestions`. Each target lists the pages that mention it with the
 * sentence it appears in; Review opens the mentioning page in the side panel (and tells the graph to
 * focus it) so the reader can add the link there. Nothing is edited from here.
 */
export function TendPanel({ space, onFocus }: { space?: string; onFocus?: (pageId: string) => void }) {
  const preview = usePreview();
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setItems(null);
    setFailed(false);
    const url = `/api/graph/suggestions${space ? `?space=${encodeURIComponent(space)}` : ""}`;
    apiFetch<{ items: Suggestion[] }>(url, { signal: abort.signal })
      .then((r) => setItems(r.items))
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        setFailed(true);
        // The first read is the panel's own (its line says so); a Retry pressed is the person's, so it is said.
        if (tries > 0) toastError("Could not load the suggestions", error);
      });
    return () => abort.abort();
  }, [space, tries]);

  // Said in a line inside the card, never a card of its own over the map.
  if (failed)
    return (
      <p className="lib-graph-card-status" role="alert">
        Couldn&rsquo;t load.{" "}
        <button type="button" className="lib-graph-card-retry" onClick={() => setTries((n) => n + 1)}>
          Retry
        </button>
      </p>
    );
  if (!items)
    return (
      <p className="lib-graph-card-status" role="status">
        Loading
      </p>
    );
  if (!items.length)
    return (
      <p className="lib-graph-card-status">
        <b>Nothing to tend.</b> No page is named in another page without a link.
      </p>
    );

  const review = (id: string) => {
    onFocus?.(id);
    preview.open(id);
  };
  return (
    <ul aria-label="Unlinked mentions" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "var(--fx-space-4)" }}>
      {items.map((s) => (
        <li key={s.target.id}>
          <h3 style={{ margin: 0, fontSize: "var(--fx-text-sm)", fontWeight: "var(--fx-weight-label)", color: "var(--fx-ink)" }}>
            {s.target.title} <span style={{ color: "var(--fx-muted)" }}>named in {s.mentions.length} {s.mentions.length === 1 ? "page" : "pages"}</span>
          </h3>
          <ul style={{ listStyle: "none", margin: "var(--fx-space-2) 0 0", padding: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "var(--fx-space-2)" }}>
            {s.mentions.map((m) => (
              <li key={m.id} style={{ display: "flex", gap: "var(--fx-space-3)", alignItems: "flex-start", justifyContent: "space-between" }}>
                {/* The panel's width, never its longest word's: a long name in a snippet wraps, and Review stays in view. */}
                <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  <div>{m.title}</div>
                  <div style={{ color: "var(--fx-muted)", fontSize: "var(--fx-text-sm)" }}>{m.snippet}</div>
                </div>
                <Button size="sm" onClick={() => review(m.id)} aria-label={`Review ${m.title}, which names ${s.target.title}`}>
                  Review
                </Button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
