"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { usePageAction } from "@/components/pages/page-commands";
import { saveTyped } from "@/components/live/typed";
import { buttonClass } from "@/packages/brand/react/controls";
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

function Status({ render }: { render: RenderView | null }) {
  if (!render) return null;
  if (render.status === "queued") return <>Making a PDF of version {render.sourceVersion}…</>;
  if (render.status === "failed") return <>Could not export version {render.sourceVersion} to PDF. {render.message}</>;
  return render.output ? (
    <Link className="lib-touch-link" href={`/p/${render.output.pageId}?v=${render.output.version}`} title={render.output.title}>
      Open PDF · v{render.sourceVersion}
    </Link>
  ) : (
    <>A PDF of version {render.sourceVersion} was made.</>
  );
}

/**
 * A live doc's session is saved as a version first. It looks again every two seconds only while a PDF is
 * being made.
 */
export function ExportPdfButton({ pageId, title, pdf, markdown }: { pageId: string; title: string; pdf: boolean; markdown: boolean }) {
  const confirm = useConfirm();
  const [available, setAvailable] = useState<RenderView | null>(null);
  const [latest, setLatest] = useState<RenderView | null>(null);
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);
  const router = useRouter();
  const watching = useRef<string | null>(null);

  // A slow first read must never overwrite a later export, even after it has finished.
  const requested = useRef(false);
  const load = async (id?: string): Promise<RenderView[]> => {
    try {
      const res = await fetch(`/api/pages/${pageId}/pdf${id ? `?id=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
      if (!res.ok) return [];
      const { renders } = (await res.json()) as { renders: RenderView[] };
      return renders;
    } catch {
      return [];
    }
  };

  useEffect(() => {
    if (!pdf) return;
    setStatusSlot(document.getElementById("lib-pdf-status"));
    let live = true;
    requested.current = false;
    watching.current = null;
    setLatest(null);
    void load().then((renders) => {
      if (!live || requested.current) return;
      setLatest(renders[0] ?? null);
      setAvailable(renders.find((r) => r.status === "done" && r.output) ?? null);
    });
    return () => void (live = false);
  }, [pageId, pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pdf || latest?.status !== "queued") return;
    let live = true;
    const timer = window.setTimeout(async () => {
      const next = (await load(latest.id)).find((r) => r.id === latest.id);
      if (!live) return;
      if (!next) {
        // A PDF this person asked for is still being made: say the check failed, once, and keep checking.
        if (watching.current) toastError("Could not check on the PDF", new Error("Still checking; the toast comes when it is ready."), { id: "lib-pdf-check" });
        setLatest((was) => was && { ...was });
        return;
      }
      setLatest(next);
      if (next.status === "done" && next.output) setAvailable(next);
      if (next.id === watching.current && next.status !== "queued") {
        watching.current = null;
        const made = next.output;
        if (next.status === "done") toast(`${made?.title ?? `${title}.pdf`} is ready`, { tone: "success", action: made ? { label: "Open", onClick: () => router.push(`/p/${made.pageId}?v=${made.version}`) } : undefined });
        else toast("The PDF was not made", { tone: "danger", description: next.message ?? undefined });
      }
    }, POLL_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [latest, pageId, pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async () => {
    setAsking(true);
    try {
      const res = await fetch(`/api/pages/${pageId}/pdf`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { render?: RenderView; message?: string };
      if (!res.ok || !body.render) return void toast(body.message ?? "The PDF could not be asked for.", { tone: "danger" });
      requested.current = true;
      watching.current = body.render.id;
      setLatest(body.render);
    } catch {
      toast("The server could not be reached. Try again in a moment.", { tone: "danger" });
    } finally {
      setAsking(false);
    }
  };

  // The page as it reads now: what was typed since the last version is made one first, and that is the one downloaded.
  const downloadMarkdown = () =>
    void saveTyped(confirm).then((cut) => {
      if (cut === null) return;
      if (typeof cut === "number") router.refresh();
      window.location.assign(`/p/${pageId}/history/download?v=${cut}`);
    });

  const busy = asking || latest?.status === "queued";
  usePageAction("export", ask, pdf && !busy);
  return (
    <Menu>
      <MenuTrigger className={buttonClass({})} aria-label="Export" data-page-action={pdf ? "export" : undefined}>
        <DownloadIcon />
        <span className="lib-wide-label">Export</span>
      </MenuTrigger>
      <MenuContent align="end">
        {pdf && (
          <MenuItem disabled={busy} onSelect={ask} aria-keyshortcuts="E">
            {busy ? "Exporting PDF…" : "Export to PDF"}
          </MenuItem>
        )}
        {markdown && <MenuItem onSelect={downloadMarkdown}>Download as Markdown</MenuItem>}
      </MenuContent>
      {pdf && statusSlot && createPortal(
        <>
          {!latest?.output && available && <><Status render={available} />{" "}</>}
          <Status render={latest} />
        </>,
        statusSlot,
      )}
    </Menu>
  );
}
