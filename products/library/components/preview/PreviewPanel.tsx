"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatBytes } from "@codefox/shared/format";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { Drawer } from "@/packages/brand/react/Dialog";
import { PaneHandle } from "@/packages/brand/react/PaneHandle";
import { copyLabel, useCopy } from "@/packages/brand/react/copy";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import type { PagePreview } from "@/lib/pages/preview";
import { CloseIcon, HistoryIcon, LinkIcon } from "@/components/icons";

// The renderers come with the first preview, not with every screen: the panel is mounted on all of them, and a doc's
// renderer carries the editor's schema, the largest script Library has. Until one comes, the panel shows its wait.
const waiting = () => <div className="lib-preview-panel-wait" aria-label="Loading the page" />;
const PageBody = dynamic(() => import("@/components/pages/PageBody").then((m) => m.PageBody), { loading: waiting });
const FilePreview = dynamic(() => import("@/components/files/FilePreview").then((m) => m.FilePreview), { loading: waiting });

/** The shell's own breakpoint (shell.css): under it there is no room for a column, so the panel is a full-screen sheet. */
const NARROW = "(max-width: 899px)";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
const useNarrow = () => useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches, () => false);

type Loaded = { key: string; page: PagePreview } | { key: string; failed: "gone" | "error" };

/**
 * The side panel's page (PreviewProvider): its place, its title, the ways to the full page, and its body,
 * drawn read only by the renderers the page view uses (`PageBody` for a doc, `FilePreview` for a file), with
 * the pages directly inside it. What it shows comes from `/api/pages/<id>/preview`, under the page route's
 * check, so it never holds a page the reader could not open. A column beside the page at a desk, never modal;
 * the suite's `Drawer` as a full-screen sheet on a phone. Esc or Close lets it go.
 */
export function PreviewPanel({ pageId, version, leaving, onClose, onOpen }: { pageId: string; version: number | null; /** Closed, and playing its exit. */ leaving?: boolean; onClose: () => void; onOpen: (pageId: string) => void }) {
  const key = `${pageId}@${version ?? ""}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const narrow = useNarrow();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    let live = true;
    apiFetch<PagePreview>(`/api/pages/${encodeURIComponent(pageId)}/preview${version ? `?v=${version}` : ""}`).then(
      (page) => live && setLoaded({ key, page }),
      (err: { status?: number }) => live && setLoaded({ key, failed: err?.status === 404 ? "gone" : "error" }),
    );
    return () => {
      live = false;
    };
  }, [key, pageId, version]);
  // Opened, the reader's focus goes with it; swapping what it shows leaves focus where it is.
  useEffect(() => {
    if (!narrow) panel.current?.focus({ preventScroll: true });
  }, [narrow]);
  // A swap keeps the last page until the next comes, so the column does not flash empty.
  const current = loaded?.key === key ? loaded : null;
  const page = loaded && "page" in loaded ? loaded.page : null;
  const gone = !!current && "failed" in current && current.failed === "gone";

  const body = (
    <>
      <PreviewHead pageId={pageId} page={current ? page : null} gone={gone} onClose={onClose} onOpen={onOpen} />
      <div className="lib-preview-panel-body" aria-busy={!current || undefined}>
        {current && "failed" in current ? (
          <p className="lib-preview-panel-note" role="status">
            {gone ? "This page is gone, or it is not yours to open." : "The page did not load. Close this and try again."}
          </p>
        ) : !page ? (
          <div className="lib-preview-panel-wait" aria-label="Loading the page" />
        ) : (
          <PreviewBody page={page} onOpen={onOpen} />
        )}
      </div>
    </>
  );

  if (narrow && leaving) return null;
  if (narrow)
    return (
      <Drawer open onClose={onClose} aria-label="Page preview" className="lib-preview-sheet">
        {body}
      </Drawer>
    );
  return (
    <aside
      ref={panel}
      className="lib-preview-panel"
      data-leaving={leaving || undefined}
      // Closed, it is only the picture of its exit: no key, pointer or screen reader reaches a second copy of its page.
      inert={leaving || undefined}
      aria-hidden={leaving || undefined}
      aria-label={page ? `Preview of ${page.title}` : "Page preview"}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
    >
      {/* Its width is the reader's: drag the left edge, or focus it and use the arrow keys; the width is kept (`--lib-preview-w`). */}
      <PaneHandle
        className="lib-preview-grip"
        variable="--lib-preview-w"
        storageKey="library:preview-width"
        min={340}
        max={960}
        initial={520}
        side="end"
        label="Resize the page preview"
        target={() => panel.current}
      />
      {body}
    </aside>
  );
}

/** Where "Open full page" goes: the page, or, for an older version, the version itself (a doc's in history, a file's `?v=`). */
function fullHref(pageId: string, page: PagePreview | null): string {
  const v = page?.version;
  if (!v || v.latest) return `/p/${pageId}`;
  return page.kind === "file" ? `/p/${pageId}?v=${v.number}` : `/p/${pageId}/history/compare?from=${v.number}&to=${v.number}`;
}

function PreviewHead({ pageId, page, gone, onClose, onOpen }: { pageId: string; page: PagePreview | null; gone: boolean; onClose: () => void; onOpen: (pageId: string) => void }) {
  const { status, copy } = useCopy();
  const href = `/p/${pageId}`;
  // An icon button's label is only its tooltip: the toast is what the person sees.
  const copyLink = async (link: string) => {
    if (await copy(link)) toast("Link copied.", { tone: "success" });
    else toastError("The link was not copied", new Error("Open the full page and copy it from the address bar."));
  };
  return (
    // Its links go where they say: the panel never previews from its own head.
    <header className="lib-preview-panel-head" data-preview-off>
      {/* Named apart from the page's own trail beside it, so a screen reader's landmarks tell the two apart. */}
      <nav aria-label="Preview breadcrumbs">
        <ol className="lib-preview-panel-path">
          {page && (
            <>
              <li>
                <Link href={`/s/${page.space.slug}`}>{page.space.name}</Link>
              </li>
              {page.crumbs.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onOpen(c.id)}>
                    {c.title}
                  </button>
                </li>
              ))}
            </>
          )}
        </ol>
      </nav>
      <h2 className="lib-preview-panel-title">
        {page?.title ?? " "}
        {page?.version && !page.version.latest && <span className="lib-preview-panel-version"> Version {page.version.number}</span>}
      </h2>
      <div className="lib-preview-panel-actions">
        {/* A page they cannot open has no way to it worth offering. */}
        {!gone && (
          <>
            <Link className="fx-btn fx-btn-sm fx-btn-primary" href={fullHref(pageId, page)}>
              Open full page
            </Link>
            <Action label={copyLabel(status, "Copy link")} onClick={() => void copyLink(new URL(href, window.location.origin).toString())}>
              <LinkIcon size={15} />
            </Action>
            <Action label="History" href={`${href}/history`}>
              <HistoryIcon size={15} />
            </Action>
            <span className="fx-sr-only" aria-live="polite">
              {status === "idle" ? "" : copyLabel(status, "Copy link")}
            </span>
          </>
        )}
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm lib-preview-panel-close" aria-label="Close preview" title="Close (Esc)" onClick={onClose}>
          <CloseIcon size={15} />
        </button>
      </div>
    </header>
  );
}

function Action({ label, href, onClick, children }: { label: string; href?: string; onClick?: () => void; children: ReactNode }) {
  const className = "fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm";
  if (href)
    return (
      <Link className={className} href={href} aria-label={label} title={label}>
        {children}
      </Link>
    );
  return (
    <button type="button" className={className} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function PreviewBody({ page, onOpen }: { page: PagePreview; onOpen: (pageId: string) => void }) {
  const fileSrc = page.file && page.version ? `/api/files/${page.id}/${page.version.number}` : null;
  return (
    <>
      {page.trashed && (
        <p className="lib-preview-panel-note" role="status">
          This page is in the trash.
        </p>
      )}
      {page.kind === "artifact" ? (
        <p className="lib-preview-panel-note">This is an interactive page: it runs on the full page.</p>
      ) : page.kind === "file" ? (
        page.file && fileSrc ? (
          <>
            <p className="lib-preview-panel-note">
              {page.file.name} · {formatBytes(page.file.size)} ·{" "}
              <a href={`${fileSrc}?download=1`} download={page.file.name}>
                Download
              </a>
            </p>
            <FilePreview key={fileSrc} src={fileSrc} contentType={page.file.contentType} name={page.file.name} size={page.file.size} />
          </>
        ) : (
          !page.trashed && <p className="lib-preview-panel-note">No file to show here. The full page says why.</p>
        )
      ) : !page.folder ? (
        <PageBody key={page.version?.number} markdown={page.markdown ?? ""} linksFrom={page.id} title={page.title} />
      ) : null}
      {page.inside.length > 0 && (
        <section className="lib-preview-panel-inside" aria-label="Pages inside">
          <h3>Pages inside</h3>
          <ul>
            {page.inside.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => onOpen(p.id)}>
                  {p.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {page.kind === "doc" && page.version && <p className="lib-preview-panel-foot">Version {page.version.number}{page.version.latest ? ", the newest" : ""}</p>}
    </>
  );
}
