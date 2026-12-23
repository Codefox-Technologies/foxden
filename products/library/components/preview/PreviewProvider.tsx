"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { modalOpen } from "@/packages/brand/react/keys";
import { setPreviewOpener } from "@/lib/links/href";
import type { Followed } from "@/lib/links/follow";
import { PreviewPanel } from "./PreviewPanel";

/**
 * One side panel for the whole signed-in app, mounted once in the app layout. The address names what it
 * shows (`?preview=<id>`, `&pv=<version>`), so any navigation that drops the parameter closes it. Opening
 * it adds a history entry, so Back lands on the list as it was left; reading another page in the open
 * panel replaces the entry.
 * Every plain click on a link to `/p/<id>` reads that page here: one listener on the document. The click
 * is claimed in the capture phase (`next/link` respects a prevented default) and acted on in the bubble
 * phase, so a control inside a link that stops the click still has it to itself. A link opts out with
 * `data-preview-off`, and names a version with `data-preview-page` and `data-preview-version`. A modifier
 * key, a target, a download and a #fragment keep the link's own behaviour.
 */
const PAGE = /^\/p\/([A-Za-z0-9_-]+)\/?$/;
const LINK = /^\/p\/([A-Za-z0-9_-]+)\/link$/;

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
  const opener = useRef<HTMLElement | null>(null);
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

  useEffect(() => {
    if (!pageId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !modalOpen()) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageId, close]);

  useEffect(() => {
    if (pageId && pathname === `/p/${pageId}`) write(null, null);
  }, [pathname, pageId, write]);

  return (
    <>
      {children}
      {pageId && <PreviewPanel pageId={pageId} version={version} onClose={close} onOpen={(id) => open(id)} />}
    </>
  );
}
