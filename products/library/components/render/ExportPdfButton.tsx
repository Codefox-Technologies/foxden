"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { DownloadIcon } from "@/components/icons";

interface RenderView {
  id: string;
  status: "queued" | "done" | "failed";
  message: string | null;
  sourceVersion: number;
  output: { pageId: string; title: string; version: number } | null;
}

const POLL_MS = 2_000;

/** One line about the page's latest PDF: being made, made (and where), or why not. */
function Status({ render }: { render: RenderView | null }) {
  if (!render) return null;
  if (render.status === "queued") return <span className="fx-hint">Making a PDF of version {render.sourceVersion}…</span>;
  if (render.status === "failed") return <span className="fx-hint" role="status">The PDF of version {render.sourceVersion} was not made: {render.message}</span>;
  return render.output ? (
    <span className="fx-hint">
      PDF of version {render.sourceVersion}: <Link href={`/p/${render.output.pageId}?v=${render.output.version}`}>{render.output.title}</Link>
    </span>
  ) : (
    <span className="fx-hint">A PDF of version {render.sourceVersion} was made.</span>
  );
}

/**
 * The page's "Export to PDF": asks for the latest version's PDF (a live doc's session is saved as a
 * version first), says it is being made, and links the PDF's page when it is ready. Looks again every
 * two seconds only while one is being made.
 */
export function ExportPdfButton({ pageId, title }: { pageId: string; title: string }) {
  const [latest, setLatest] = useState<RenderView | null>(null);
  const [asking, setAsking] = useState(false);
  const router = useRouter();
  // The render asked for on this visit: only its outcome is announced.
  const watching = useRef<string | null>(null);

  /** The newest render; null when there is none or it could not be read (the first read is passive, so quiet). */
  const load = async (): Promise<RenderView | null> => {
    try {
      const res = await fetch(`/api/pages/${pageId}/pdf`, { cache: "no-store" });
      if (!res.ok) return null;
      return ((await res.json()) as { renders: RenderView[] }).renders[0] ?? null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    let live = true;
    void load().then((r) => live && setLatest(r));
    return () => void (live = false);
  }, [pageId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (latest?.status !== "queued") return;
    const timer = window.setTimeout(async () => {
      const next = await load();
      if (!next) {
        // A PDF this person asked for is still being made: say the check failed, once, and keep checking.
        if (watching.current) toastError("Could not check on the PDF", new Error("Vulpes keeps checking; the toast comes when it is ready."), { id: "lib-pdf-check" });
        setLatest((was) => was && { ...was });
        return;
      }
      setLatest(next);
      if (next.id === watching.current && next.status !== "queued") {
        watching.current = null;
        const made = next.output;
        if (next.status === "done") toast(`${made?.title ?? `${title}.pdf`} is ready`, { tone: "success", action: made ? { label: "Open", onClick: () => router.push(`/p/${made.pageId}?v=${made.version}`) } : undefined });
        else toast("The PDF was not made", { tone: "danger", description: next.message ?? undefined });
      }
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [latest]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async () => {
    setAsking(true);
    try {
      const res = await fetch(`/api/pages/${pageId}/pdf`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { render?: RenderView; message?: string };
      if (!res.ok || !body.render) return void toast(body.message ?? "The PDF could not be asked for.", { tone: "danger" });
      watching.current = body.render.id;
      setLatest(body.render);
    } catch {
      toast("Vulpes could not be reached. Try again in a moment.", { tone: "danger" });
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="lib-export" aria-live="polite">
      <Button onClick={ask} disabled={asking || latest?.status === "queued"} data-page-action="export" aria-keyshortcuts="E">
        <DownloadIcon />
        Export to PDF
      </Button>
      <Status render={latest} />
    </div>
  );
}
