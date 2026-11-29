"use client";

import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { PdfPages as LibraryPdfPages, type PdfDocument, type PdfPageLoader } from "@/packages/brand/react/PdfPages";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

/**
 * Corsac's half of the suite's one PDF viewer (`packages/brand/react/PdfPages`,
 * which began as this file): Corsac owns pdfjs and the document's lifecycle,
 * the library sizes every page before paint (so overlays and scroll targets
 * are correct first), paints each page as it nears the screen, at the
 * device's pixel ratio, and follows the frame's width. `flow` lays the pages
 * in the page's own scroll, because in the builder and the ceremony the
 * document IS the surface, not a framed reader.
 *
 * Worker: the recommended Next.js pattern — `new URL("pdfjs-dist/legacy/
 * build/pdf.worker.min.mjs", import.meta.url)` — lets the bundler emit the
 * worker as a static asset; nothing is copied to public/.
 *
 * Legacy build, both halves: pdfjs 6's modern build calls ES2026 methods
 * (`Map`/`WeakMap#getOrInsertComputed`, `Math.sumPrecise`,
 * `Uint8Array.fromBase64`…) on the main thread AND in the worker, and a
 * browser without them (Chromium 141, older Safari/iOS) renders every page
 * blank. The legacy build carries its own polyfills in each file, so the
 * worker — a separate global no page-side polyfill can reach — is covered
 * too. Main and worker must come from the same build.
 */

export interface PageViewport {
  /** CSS pixels — overlay coordinates are `fraction × width/height`. */
  width: number;
  height: number;
  scale: number;
}

interface Props {
  pdfUrl: string;
  /** Reported once per page (1-based), as soon as geometry is known. */
  onViewport?: (pageNumber: number, vp: PageViewport) => void;
  /** Fired once, after the first page's canvas has painted. */
  onFirstPagePainted?: () => void;
  /** Absolutely-positioned layer rendered inside each page container. */
  overlay?: (pageNumber: number, vp: PageViewport) => ReactNode;
  /** The document's name for assistive technology. */
  label?: string;
  /** false: the library's framed reader (toolbar, zoom, thumbnails) for a page
   *  that previews the document rather than being it. Defaults to true. */
  flow?: boolean;
}

export default function PdfPages({ pdfUrl, onViewport, onFirstPagePainted, overlay, label = "Document", flow = true }: Props) {
  const [document, setDocument] = useState<PdfDocument | null>(null);
  const [loadPage, setLoadPage] = useState<{ load: PdfPageLoader } | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    setDocument(null);
    setError(undefined);
    (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      // pdf.js makes the address absolute before it fetches, so the base path shim never sees it.
      loadingTask = pdfjs.getDocument({ url: withBasePath(pdfUrl) });
      const pdf = await loadingTask.promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const base = (await pdf.getPage(i)).getViewport({ scale: 1 });
        pages.push({ width: base.width, height: base.height });
      }
      if (cancelled) return;
      // Each paint is its own pdfjs RenderTask on the library's private
      // canvas, cancelled by the library when a resize or unmount supersedes
      // it — two renders interleaving on one canvas was the intermittent
      // "upside-down page" (#1046), and the library never lets that happen.
      setLoadPage({
        load: async (index) => {
          const page = await pdf.getPage(index + 1);
          const base = page.getViewport({ scale: 1 });
          return {
            width: base.width,
            height: base.height,
            render: (canvas, scale) => {
              const canvasContext = canvas.getContext("2d");
              if (!canvasContext) throw new Error("Canvas unavailable");
              return page.render({ canvas, canvasContext, viewport: page.getViewport({ scale }) });
            },
          };
        },
      });
      setDocument({ id: pdfUrl, pages });
    })().catch((e) => {
      if (!cancelled) {
        console.error(e);
        setError("The document cannot be shown right now. Try again in a few minutes.");
      }
    });
    return () => {
      cancelled = true;
      loadingTask?.destroy();
    };
  }, [pdfUrl]);

  return (
    <LibraryPdfPages
      flow={flow}
      label={label}
      document={loadPage ? document : null}
      loadPage={loadPage?.load ?? noPage}
      error={error}
      overlay={overlay}
      onViewport={onViewport}
      onFirstPagePainted={onFirstPagePainted}
    />
  );
}

const noPage: PdfPageLoader = () => Promise.reject(new Error("The document is still loading"));
