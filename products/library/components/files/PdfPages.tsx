"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { buttonClass } from "@/packages/brand/react/controls";
import { ChevronIcon, ZoomInIcon, ZoomOutIcon } from "@/components/icons";

/**
 * A PDF drawn page by page in the browser with PDF.js (design §5.4: a PDF shows as pages, on a phone
 * too), pinned in package.json and bundled, never fetched from a CDN. After Corsac's `PdfPages`, cut
 * to what a preview needs, and made to read on a phone:
 *
 * - **The first page first.** Only page 1 is read before anything is drawn; every other page is laid
 *   out at page 1's size and takes its own when it is read, as it nears the screen.
 * - **Lazy, both ways.** A page is painted to its canvas when it comes within a screen of view, and let
 *   go (its canvas emptied, which is what frees the memory) when it is three screens away, so a long
 *   PDF on an older phone holds a handful of pages, never all of them. A canvas is also capped in
 *   pixels, which a zoomed page would otherwise blow through (iOS refuses a canvas over 16.7 million).
 * - **Fit to width, then zoom.** Pages are drawn to the column's width (on a phone, the screen's) and
 *   redrawn when it changes (a phone turned). Zoom is the page bar's, in steps; a zoomed page scrolls
 *   sideways inside the viewer, never the page around it. Pinching still zooms the whole screen.
 * - **Where you are.** The page bar floats at the foot of the screen while the PDF is on it: the page
 *   you are on, the one before and after, and the zoom.
 *
 * - **Comments** (design §6.8), when the page that draws it says so: `pageAside(n)` is
 *   drawn under page n (its threads), and `barItems(current)` in the page bar (Comment on the page you are
 *   on). A share or a room never passes either: a thread never reaches them (§8.4).
 *
 * The legacy build, main thread and worker alike (Corsac's finding): pdfjs 6's modern build calls
 * ES2026 methods a browser without them renders as blank pages, and only a polyfill inside the worker
 * file reaches the worker. PDF.js reads the file with range requests (app/api/files serves them), so a
 * long PDF's first page shows before the rest arrives.
 *
 * Its own data comes from Library too (app/api/pdfjs): a font a PDF names without embedding is drawn
 * from PDF.js' standard fonts, never from whatever the reader's machine has installed, and the CMaps,
 * ICC profiles and image decoders are there for the PDFs that need them.
 */
const MAX_WIDTH = 820;
const ZOOMS = [1, 1.5, 2, 3];
/** The most pixels one page's canvas holds, whatever its zoom: about two phone screens at 3x. */
const MAX_PIXELS = 8_000_000;
/** How far beyond the screen a page is painted ahead, and how far away it is let go again. */
const NEAR = "100% 0px";
const FAR = "300% 0px";

type Size = { width: number; height: number };

/** `data` is where PDF.js' own data is served: app/api/pdfjs, or a share link's own copy on the rooms' origin. */
export function PdfPages({
  src,
  title,
  data: dataBase = "/api/pdfjs",
  pageAside,
  barItems,
}: {
  src: string;
  title: string;
  data?: string;
  /** Drawn under page n (1-based). */
  pageAside?: (n: number) => ReactNode;
  /** Drawn at the end of the page bar, given the page you are on. */
  barItems?: (current: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const tasks = useRef(new Map<number, RenderTask>());
  const painted = useRef(new Set<number>());
  /** The pages within a screen of view: painted, and kept painted. */
  const near = useRef(new Set<number>());
  const [sizes, setSizes] = useState<Size[]>([]);
  const [fit, setFit] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [current, setCurrent] = useState(1);
  const [error, setError] = useState<string | null>(null);
  /** The page to bring back into view once a zoom has laid the pages out again. */
  const keep = useRef<number | null>(null);
  const width = Math.round(fit * ZOOMS[zoom]!);
  const count = sizes.length;
  const view = useRef({ width, sizes });
  view.current = { width, sizes };

  useEffect(() => {
    let cancelled = false;
    let loading: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
      // Absolute: the worker fetches these, and a relative address would resolve against its script.
      const data = (dir: string) => new URL(`${dataBase}/${pdfjs.version}/${dir}/`, window.location.origin).href;
      loading = pdfjs.getDocument({
        url: src,
        withCredentials: true,
        useSystemFonts: false,
        standardFontDataUrl: data("standard_fonts"),
        cMapUrl: data("cmaps"),
        cMapPacked: true,
        iccUrl: data("iccs"),
        wasmUrl: data("wasm"),
      });
      const doc = await loading.promise;
      if (cancelled) return;
      pdf.current = doc;
      // Page 1's size stands in for every page until each is read (most PDFs are one size throughout).
      const first = (await doc.getPage(1)).getViewport({ scale: 1 });
      if (!cancelled) setSizes(Array.from({ length: doc.numPages }, () => ({ width: first.width, height: first.height })));
    })().catch((e) => {
      if (!cancelled) {
        console.error(e);
        setError("This PDF could not be shown. Download it to open it.");
      }
    });
    return () => {
      cancelled = true;
      tasks.current.forEach((t) => t.cancel());
      tasks.current.clear();
      painted.current.clear();
      near.current.clear();
      pdf.current = null;
      void loading?.destroy();
    };
  }, [src, dataBase]);

  // The column's width: pages are drawn to it, and redrawn when it changes (a phone turned).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setFit(Math.min(el.clientWidth || MAX_WIDTH, MAX_WIDTH));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Paint what nears the screen, let go of what is far from it. A new width repaints what is near.
  useEffect(() => {
    const el = box.current;
    if (!count || !width || !el) return;
    tasks.current.forEach((t) => t.cancel());
    tasks.current.clear();
    painted.current.clear();
    const pageOf = (target: Element) => Number((target as HTMLElement).dataset.pdfPage);
    const nearby = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = pageOf(entry.target);
          if (entry.isIntersecting) {
            near.current.add(n);
            void paint(n);
          } else near.current.delete(n);
        }
      },
      { rootMargin: NEAR },
    );
    const faraway = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (!entry.isIntersecting) letGo(pageOf(entry.target));
      },
      { rootMargin: FAR },
    );
    for (const page of el.querySelectorAll("[data-pdf-page]")) {
      nearby.observe(page);
      faraway.observe(page);
    }
    if (keep.current !== null) {
      el.querySelector(`[data-pdf-page="${keep.current}"]`)?.scrollIntoView({ block: "start" });
      keep.current = null;
    }
    return () => {
      nearby.disconnect();
      faraway.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, width]);

  // The page you are on: the one across the middle of the screen.
  useEffect(() => {
    const el = box.current;
    if (!count || !el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const middle = window.innerHeight / 2;
      for (const page of el.querySelectorAll<HTMLElement>("[data-pdf-page]")) {
        if (page.getBoundingClientRect().bottom >= middle) return setCurrent(Number(page.dataset.pdfPage));
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [count]);

  async function paint(n: number) {
    const doc = pdf.current;
    const canvas = canvases.current.get(n);
    if (!doc || !canvas || painted.current.has(n)) return;
    painted.current.add(n);
    try {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      // Laid out at page 1's size until now: a page of another size takes its own.
      const known = view.current.sizes[n - 1];
      if (known && (Math.abs(known.width - base.width) > 0.5 || Math.abs(known.height - base.height) > 0.5)) {
        setSizes((all) => all.map((s, i) => (i === n - 1 ? { width: base.width, height: base.height } : s)));
      }
      if (!near.current.has(n) || !painted.current.has(n)) return void painted.current.delete(n);
      let scale = (view.current.width / base.width) * Math.min(window.devicePixelRatio || 1, 3);
      const pixels = base.width * base.height * scale * scale;
      if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
      const viewport = page.getViewport({ scale });
      tasks.current.get(n)?.cancel();
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const canvasContext = canvas.getContext("2d");
      if (!canvasContext) return;
      const task = page.render({ canvas, canvasContext, viewport });
      tasks.current.set(n, task);
      await task.promise;
      tasks.current.delete(n);
      page.cleanup();
      canvas.dataset.painted = "true";
    } catch (e) {
      painted.current.delete(n);
      tasks.current.delete(n);
      if (!(e instanceof Error && e.name === "RenderingCancelledException")) console.error(e);
    }
  }

  /** Empties a far page's canvas: a zero-sized canvas is how a browser gives its memory back. */
  function letGo(n: number) {
    const canvas = canvases.current.get(n);
    tasks.current.get(n)?.cancel();
    tasks.current.delete(n);
    painted.current.delete(n);
    if (!canvas || !canvas.dataset.painted) return;
    canvas.width = 0;
    canvas.height = 0;
    delete canvas.dataset.painted;
  }

  const go = (n: number) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.current?.querySelector(`[data-pdf-page="${n}"]`)?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  };
  const zoomTo = (z: number) => {
    keep.current = current;
    setZoom(z);
  };
  const icon = buttonClass({ variant: "ghost", className: "fx-btn-icon" });

  return (
    <div ref={box} className="lib-pdf" data-zoomed={zoom > 0 ? "" : undefined} aria-label={`${title}, ${count ? `${count} page${count === 1 ? "" : "s"}` : "loading"}`} role="document">
      {error && <p role="alert">{error}</p>}
      {!error && !count && <p className="lib-muted lib-pdf-wait">Loading the document…</p>}
      {width > 0 && count > 0 && (
        // Zoomed, the pages scroll sideways in here: a keyboard reaches that scroll as it reaches the page's.
        <div className="lib-pdf-pages" {...(zoom > 0 ? { tabIndex: 0, role: "region", "aria-label": "Pages, zoomed" } : {})}>
          {sizes.map((base, i) => {
            const height = Math.round((base.height * width) / base.width);
            return (
              <Fragment key={i + 1}>
                <div data-pdf-page={i + 1} className="lib-pdf-page" style={{ width, height }}>
                  <canvas
                    aria-label={`Page ${i + 1} of ${count}`}
                    role="img"
                    ref={(el) => {
                      if (el) canvases.current.set(i + 1, el);
                      else canvases.current.delete(i + 1);
                    }}
                    style={{ width, height }}
                  />
                </div>
                {pageAside?.(i + 1)}
              </Fragment>
            );
          })}
        </div>
      )}
      {count > 0 && (
        // After the pages, so it rides the foot of the screen while the PDF is on it and rests under the last page.
        <div className="lib-pdf-bar" role="toolbar" aria-label="Pages and zoom">
          <button type="button" className={`${icon} lib-pdf-prev`} aria-label="Previous page" disabled={current <= 1} onClick={() => go(current - 1)}>
            <ChevronIcon size={18} />
          </button>
          <span className="lib-pdf-where">
            <span aria-hidden>
              {current} / {count}
            </span>
            <span className="fx-sr-only">
              Page {current} of {count}
            </span>
          </span>
          <button type="button" className={icon} aria-label="Next page" disabled={current >= count} onClick={() => go(current + 1)}>
            <ChevronIcon size={18} />
          </button>
          <span className="lib-pdf-rule" aria-hidden />
          <button type="button" className={icon} aria-label="Zoom out" disabled={zoom === 0} onClick={() => zoomTo(zoom - 1)}>
            <ZoomOutIcon size={18} />
          </button>
          <button type="button" className={buttonClass({ variant: "ghost", className: "lib-pdf-fit" })} aria-label={zoom === 0 ? "Fit to width" : `${Math.round(ZOOMS[zoom]! * 100)}%, fit to width`} disabled={zoom === 0} onClick={() => zoomTo(0)}>
            {zoom === 0 ? "Fit" : `${Math.round(ZOOMS[zoom]! * 100)}%`}
          </button>
          <button type="button" className={icon} aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => zoomTo(zoom + 1)}>
            <ZoomInIcon size={18} />
          </button>
          {barItems?.(current)}
        </div>
      )}
    </div>
  );
}
