"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy, RenderTask, TextLayer } from "pdfjs-dist";
import { buttonClass } from "@/packages/brand/react/controls";
import { ChevronIcon, ZoomInIcon, ZoomOutIcon } from "@/components/icons";

/**
 * A PDF drawn page by page with PDF.js, bundled, never fetched from a CDN.
 * - Only page 1 is read before anything is drawn; the others are laid out at its size until they are read.
 * - A page is painted within a screen of view and its canvas emptied, which frees the memory, when three
 * screens away. A canvas is capped in pixels: iOS refuses one over 16.7 million.
 * - `pageAside` and `barItems` carry comments. A share or a room never passes either: a thread must never
 * reach them.
 * The legacy build, main thread and worker alike: pdfjs 6's modern build calls ES2026 methods, and a
 * browser without them draws blank pages. Fonts, CMaps, ICC profiles and decoders come from Library
 * (app/api/pdfjs), never from the reader's machine.
 */
const MAX_WIDTH = 820;
const ZOOMS = [1, 1.5, 2, 3];
/** The most pixels one page's canvas holds, whatever its zoom: about two phone screens at 3x. */
const MAX_PIXELS = 8_000_000;
/** How far beyond the screen a page is painted ahead, and how far away it is let go again. */
const NEAR = "100% 0px";
const FAR = "300% 0px";

type Paint = { canvas?: RenderTask; text?: TextLayer };
type Size = { width: number; height: number };

/** `data` is where PDF.js' own data is served: app/api/pdfjs, or a share link's own copy on the rooms' origin. */
function PdfViewer({
  src,
  title,
  data: dataBase = "/api/pdfjs",
  pageAside,
  barItems,
}: {
  src: string;
  title: string;
  data?: string;
  pageAside?: (n: number) => ReactNode;
  barItems?: (current: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const paints = useRef(new Map<number, Paint>());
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
      if (cancelled) return;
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
      paints.current.forEach((_, n) => letGo(n));
      near.current.clear();
      pdf.current = null;
      void loading?.destroy();
    };
  }, [src, dataBase]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setFit(Math.min(el.clientWidth || MAX_WIDTH, MAX_WIDTH));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!count || !width || !el) return;
    paints.current.forEach((_, n) => letGo(n));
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
    const layer = canvas?.parentElement?.querySelector<HTMLElement>(".lib-pdf-text");
    const note = canvas?.parentElement?.querySelector<HTMLElement>(".fx-hint");
    if (!doc || !canvas || !layer || !note || paints.current.has(n)) return;
    // A previous zoom or a page that left and re-entered the viewport can finish late.
    const paint: Paint = {};
    paints.current.set(n, paint);
    const current = () => paints.current.get(n) === paint;
    try {
      const page = await doc.getPage(n);
      if (!current()) return;
      if (!near.current.has(n)) return void paints.current.delete(n);
      const base = page.getViewport({ scale: 1 });
      // Laid out at page 1's size until now: a page of another size takes its own.
      const known = view.current.sizes[n - 1];
      if (known && (Math.abs(known.width - base.width) > 0.5 || Math.abs(known.height - base.height) > 0.5)) {
        setSizes((all) => all.map((s, i) => (i === n - 1 ? { width: base.width, height: base.height } : s)));
      }
      const fitScale = view.current.width / base.width;
      let scale = fitScale * Math.min(window.devicePixelRatio || 1, 3);
      const pixels = base.width * base.height * scale * scale;
      if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const canvasContext = canvas.getContext("2d");
      if (!canvasContext) throw new Error("Cannot draw the PDF page.");
      paint.canvas = page.render({ canvas, canvasContext, viewport });
      await paint.canvas.promise;
      if (!current()) return;
      delete paint.canvas;
      canvas.dataset.painted = "true";

      // The text runs use CSS pixels, independent of the canvas's pixel ratio and memory cap.
      const { TextLayer } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (!current()) return;
      const textViewport = page.getViewport({ scale: fitScale });
      layer.style.setProperty("--total-scale-factor", String(fitScale * page.userUnit));
      paint.text = new TextLayer({ container: layer, viewport: textViewport, textContentSource: page.streamTextContent() });
      await paint.text.render();
      if (!current()) return;
      if (!layer.textContent?.trim()) note.textContent = "No selectable text on this page. It may be a scan.";
      delete paint.text;
      page.cleanup();
    } catch (e) {
      if (!current()) return;
      console.error(e);
      note.textContent = canvas.dataset.painted ? "Text is unavailable on this page." : "This page could not be displayed.";
    }
  }

  /** Release both layers together, including work in progress when the reader zooms or scrolls away. */
  function letGo(n: number) {
    const paint = paints.current.get(n);
    if (!paint) return;
    paints.current.delete(n);
    paint.canvas?.cancel();
    paint.text?.cancel();
    const canvas = canvases.current.get(n);
    if (!canvas) return;
    canvas.parentElement?.querySelector(".lib-pdf-text")?.replaceChildren();
    canvas.parentElement?.querySelector(".fx-hint")?.replaceChildren();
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
                <div data-pdf-page={i + 1} className="lib-pdf-page" style={{ width }} role="group" aria-label={`Page ${i + 1} of ${count}`} tabIndex={0}>
                  <canvas
                    aria-hidden="true"
                    ref={(el) => {
                      if (el) canvases.current.set(i + 1, el);
                      else canvases.current.delete(i + 1);
                    }}
                    style={{ width, height }}
                  />
                  <div className="lib-pdf-text" />
                  <div className="fx-hint" />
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

/** A different file must start with empty layers, even if it has the same number of pages. */
export function PdfPages(props: Parameters<typeof PdfViewer>[0]) {
  return <PdfViewer key={props.src} {...props} />;
}
