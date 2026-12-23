"use client";

import { useCallback, useEffect, useState } from "react";
import type { Id } from "@/lib/core/types";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { Select } from "@/components/ui/Select";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { FileText } from "lucide-react";
import { ICON } from "@/components/ui/icons";

/**
 * Rendering runs on the worker as the viewer, so the list refreshes a few times after a request rather than
 * waiting on it.
 */
interface DocRow { id: Id; name: string; templateName: string; templateVersion: number; pageCount: number; renderedByName: string; createdAt: string }
interface TemplateRow { id: Id; name: string }
/** The viewer's own last request, while it is being made or if it failed (lib/documents/render.ts). */
interface RequestRow { id: string; template: string; state: "waiting" | "failed"; why: string | null }

export function DocumentsSection({ recordId, archived }: { recordId: Id; archived: boolean }) {
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [pick, setPick] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [request, setRequest] = useState<RequestRow | null>(null);
  // Still being made a minute on.
  const [late, setLate] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    void fetch(`/api/records/${recordId}/documents`).then(async (res) => {
      if (!live) return;
      const j = await res.json().catch(() => null);
      if (!res.ok || !j) return setError(j?.error?.message ?? "Couldn't load documents.");
      setDocs(j.documents);
      setTemplates(j.templates ?? []);
      setRequest(j.request ?? null);
      setError(null);
    }).catch(() => live && setError("Couldn't load documents."));
    return () => { live = false; };
  }, [recordId, tick]);

  const rendering = request?.state === "waiting" ? request.id : null;
  useEffect(() => {
    if (!rendering || late) return;
    const timers = [2000, 5000, 12000, 30000, 60000].map((ms) => setTimeout(refresh, ms));
    timers.push(setTimeout(() => setLate(true), 62000));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [rendering, late, refresh]);

  async function render() {
    // The select shows templates[0] until one is picked, so that is what an unpicked render uses.
    const template = templates.some((t) => t.id === pick) ? pick : templates[0]?.id;
    if (!template) return;
    setLate(false);
    setRequestError(null);
    setBusy(true);
    const res = await fetch(`/api/records/${recordId}/documents`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ template }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const msg = await res?.json().then((j: { error?: { message?: string } }) => j.error?.message).catch(() => undefined);
      return setRequestError(msg ?? "Couldn't request the document. Try again.");
    }
    refresh();
  }

  if (!docs) {
    if (error) return <div className="sx-docs"><LoadFailed what="Documents" why={error === "Couldn't load documents." ? null : error} onRetry={refresh} /></div>;
    return <div className="sx-docs" role="status" aria-label="Loading documents"><Skeleton height={48} /></div>;
  }
  return (
    <div className="sx-docs">
      {docs.length ? (
        <ul className="sx-docs-list">
          {docs.map((d) => (
            <li key={d.id} className="sx-doc">
              <span className="sx-doc-icon" aria-hidden><FileText {...ICON} /></span>
              <span className="sx-doc-main">
                <a href={`/api/documents/${d.id}`} download={d.name}>{d.name}</a>
                <span className="sx-doc-meta">{d.templateName} v{d.templateVersion} · {d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {d.renderedByName} · {formatDateTime(new Date(d.createdAt))}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="sx-docs-none">No documents yet.</p>}
      {!archived && templates.length > 0 && (
        <div className="sx-docs-render">
          {templates.length > 1 && (
            <Select label="Document template" value={templates.some((t) => t.id === pick) ? pick : templates[0]!.id} onChange={setPick}
              options={templates.map((t) => ({ id: t.id, label: t.name }))} />
          )}
          <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void render()}>
            {busy ? "Requesting…" : templates.length > 1 ? "Render" : `Render ${templates[0]!.name}`}
          </button>
        </div>
      )}
      {requestError && <Alert tone="danger" size="sm" live="assertive">{requestError}</Alert>}
      {request?.state === "failed" && !requestError && <Alert tone="danger" size="sm">{request.template} wasn't made. {request.why}</Alert>}
      {rendering && late && (
        <Alert tone="warning" size="sm" action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => { setLate(false); refresh(); }}>Check again</button>}>
          The document is taking longer than usual. It will appear here when it is ready.
        </Alert>
      )}
      {rendering && !late && <p className="sx-docs-none" role="status">Rendering… it will appear here in a moment.</p>}
    </div>
  );
}
