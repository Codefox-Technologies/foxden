"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { modalOpen } from "@/packages/brand/react/keys";
import { setPreviewOpener } from "@/lib/links/href";
import type { Followed } from "@/lib/links/follow";
import { PreviewPanel } from "./PreviewPanel";

/**
 * One side panel for the whole signed-in app: a page read beside whatever is on screen, so a list, a
 * search, the tree or a doc's own links never take the reader away from where they were. Mounted once
 * in the app layout; the palette is not one of its ways in (a page picked there opens in full); the address names what it shows (`?preview=<id>`, `&pv=<version>`), so a reload or a
 * shared link opens it again and any navigation that drops the parameter closes it. Opening it from a list adds an
 * entry rather than replacing the list's (H3): Back from the full page lands on the preview, and Back again on the
 * list as it was left (its words are in its own address, PageList). Reading another page in the open panel replaces
 * the entry, and closing the panel it opened goes back to the list's entry rather than writing a second one.
 *
 * Every plain click on a link to `/p/<id>` (or `/p/<id>?v=<n>`, a file's version) reads that page here
 * instead of going there: one listener on the document, so a list needs no wiring of its own. The click is
 * claimed in the capture phase (its default prevented, which `next/link` respects) and acted on in the
 * bubble phase, so a control inside a link that stops the click (the tree's twisty) still has it to itself.
 * A link opts out with `data-preview-off`, and opts in to a version with `data-preview-page` and
 * `data-preview-version`. Cmd/Ctrl, Shift, Alt, the middle button, a target, a download and a #fragment
 * keep the link's own behaviour; so does a link to the page already open, or to one of its versions. What is not a link (a `[[link]]`
 * in a doc, the small graphs) comes through `openInPreview` (lib/links/href.ts).
 */
interface Preview {
  pageId: string | null;
  version: number | null;
  open: (pageId: string, version?: number | null) => void;
  close: () => void;
}

const PreviewContext = createContext<Preview | null>(null);

/** The side panel, from anywhere inside the signed-in app. */
export function usePreview(): Preview {
  const preview = useContext(PreviewContext);
  if (!preview) throw new Error("usePreview needs the app's PreviewProvider");
  return preview;
}

const PAGE = /^\/p\/([A-Za-z0-9_-]+)\/?$/;
const LINK = /^\/p\/([A-Za-z0-9_-]+)\/link$/;

/** What an in-app href reads in the panel: a page and maybe a version, a `[[link]]` to resolve, or nothing. */
function readOf(url: URL): { page: string; version: number | null } | { from: string; to: string } | null {
  const link = LINK.exec(url.pathname);
  if (link) return { from: link[1]!, to: url.searchParams.get("to") ?? "" };
  const page = PAGE.exec(url.pathname);
  if (!page || [...url.searchParams.keys()].some((k) => k !== "v")) return null;
  return { page: page[1]!, version: Number(url.searchParams.get("v")) || null };
}

export function PreviewProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const pageId = params.get("preview");
  const version = Number(params.get("pv")) || null;
  // Where the reader was when it opened, to hand the focus back on close.
  const opener = useRef<HTMLElement | null>(null);
  // The entry the panel added on opening (its address), while the reader is still on it.
  const pushed = useRef<string | null>(null);

  const write = useCallback((id: string | null, v: number | null, push = false) => {
    const ours = push || pushed.current === window.location.href;
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("preview", id);
    else url.searchParams.delete("preview");
    if (id && v) url.searchParams.set("pv", String(v));
    else url.searchParams.delete("pv");
    // No state of our own: Next copies its own in and syncs useSearchParams, which it skips for a state already carrying its markers.
    if (push) window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
    pushed.current = id && ours ? url.href : null;
  }, []);

  const open = useCallback(
    (id: string, v: number | null = null) => {
      const first = !new URL(window.location.href).searchParams.get("preview");
      if (first) {
        const active = document.activeElement;
        opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      }
      write(id, v, first);
    },
    [write],
  );
  const close = useCallback(() => {
    // Back to the entry it was opened over, when the reader is still on the one it added.
    if (pushed.current === window.location.href) window.history.back();
    else write(null, null);
    pushed.current = null;
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, [write]);

  /** Reads `href` in the panel when it is a page (or a `[[link]]` to one); false for anything else. */
  const take = useCallback(
    (href: string): boolean => {
      const url = new URL(href, window.location.href);
      if (url.origin !== window.location.origin || url.hash) return false;
      const read = readOf(url);
      if (!read) return false;
      if ("page" in read) {
        // The page already open is not previewed beside itself, nor is one of its versions: the page shows its own
        // (a file's `?v=`), and the panel would close at once, its page being the one on screen.
        if (window.location.pathname === `/p/${read.page}`) return false;
        open(read.page, read.version);
        return true;
      }
      apiFetch<Followed>(`/api/pages/${encodeURIComponent(read.from)}/link?to=${encodeURIComponent(read.to)}`).then(
        // A link to a section opens its page there (lib/doc/anchors.ts): the panel shows a page from its top.
        (followed) =>
          "page" in followed
            ? followed.anchor
              ? window.location.assign(`/p/${followed.page}#${followed.anchor}`)
              : open(followed.page)
            : router.push(`/search?q=${encodeURIComponent(followed.missing)}${followed.writeIn ? `&write=${encodeURIComponent(followed.writeIn)}` : ""}`),
        () => window.location.assign(href),
      );
      return true;
    },
    [open, router],
  );

  useEffect(() => {
    setPreviewOpener(take);
    return () => setPreviewOpener(null);
  }, [take]);

  // Plain clicks on page links: claimed on the way down, read on the way up (see above).
  useEffect(() => {
    let claimed: { event: MouseEvent; href: string; anchor: HTMLAnchorElement } | null = null;
    const claim = (e: MouseEvent) => {
      claimed = null;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download") || anchor.closest("[data-preview-off], [contenteditable='true']")) return;
      const forced = anchor.dataset.previewPage;
      const url = new URL(anchor.href, window.location.href);
      if (!forced && (url.origin !== window.location.origin || url.hash || !readOf(url) || LINK.test(url.pathname))) return;
      if (!forced && window.location.pathname === url.pathname) return;
      e.preventDefault();
      claimed = { event: e, href: anchor.href, anchor };
    };
    const act = (e: MouseEvent) => {
      if (!claimed || claimed.event !== e) return;
      const { anchor, href } = claimed;
      claimed = null;
      const forced = anchor.dataset.previewPage;
      if (forced) open(forced, Number(anchor.dataset.previewVersion) || null);
      else take(href);
    };
    document.addEventListener("click", claim, true);
    document.addEventListener("click", act);
    return () => {
      document.removeEventListener("click", claim, true);
      document.removeEventListener("click", act);
    };
  }, [open, take]);

  // Esc closes it wherever nothing else claims the key (a dialog, the graph's stage, a field that clears).
  useEffect(() => {
    if (!pageId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !modalOpen()) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageId, close]);

  // Arriving at the page being read beside it: the full page has it now.
  useEffect(() => {
    if (pageId && pathname === `/p/${pageId}`) write(null, null);
  }, [pathname, pageId, write]);

  // Letting go is not abrupt: the panel is kept for the length of its exit (graph.css) and then dropped.
  const [leaving, setLeaving] = useState<{ pageId: string; version: number | null } | null>(null);
  const last = useRef<{ pageId: string; version: number | null } | null>(null);
  useEffect(() => {
    if (pageId) {
      last.current = { pageId, version };
      setLeaving(null);
      return;
    }
    const gone = last.current;
    last.current = null;
    if (!gone || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setLeaving(gone);
    const t = setTimeout(() => setLeaving(null), 200);
    return () => clearTimeout(t);
  }, [pageId, version]);

  const value = useMemo(() => ({ pageId, version, open, close }), [pageId, version, open, close]);
  return (
    <PreviewContext.Provider value={value}>
      {children}
      {pageId ? (
        <PreviewPanel pageId={pageId} version={version} onClose={close} onOpen={(id) => open(id)} />
      ) : (
        leaving && <PreviewPanel pageId={leaving.pageId} version={leaving.version} leaving onClose={close} onOpen={(id) => open(id)} />
      )}
    </PreviewContext.Provider>
  );
}
