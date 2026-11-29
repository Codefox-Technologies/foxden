"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { emitRoom, ROOM_PDF_PAGE, type RoomPdfPageDetail } from "./events";
import styles from "./visitor.module.css";

/**
 * A PDF in a room (design §11.5, §11.9): drawn page by page with PDF.js, fit to the width of the screen,
 * each page painted as it nears the screen (a phone does not hold every page at once), and each page's
 * visibility told to the page as it comes into view and leaves it (`library:room-pdf-page`, ./events.ts),
 * so phase 2's visits work counts reading time per page without editing this file.
 *
 * As the file preview does (components/files/PdfPages.tsx): the legacy build (pdfjs 6's modern build
 * draws blank pages where a browser lacks ES2026 methods), PDF.js' own data from Library (here under the
 * room link's own path, `pdfjs`), range requests so the first page shows before the rest arrives. It
 * draws no toolbar: no print and no download of its own; the room's controls decide those. A file it cannot
 * load says so in the words its item passes (a reference's neutral line), or that it cannot be shown here.
 */
const MAX_WIDTH = 900;
/** In a custom room a document stands as a part of the room, as wide as the window lets a page that is wider than tall be. */
const FILL_WIDTH = 1280;

export function RoomPdf({ src, title, data: dataBase, item, unavailable, fill = false }: { src: string; title: string; data: string; item: string; unavailable?: string; /** Fill the width it is given: a page wider than tall up to 1280 px, an upright one still at a reading width. */ fill?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const tasks = useRef(new Map<number, RenderTask>());
  const painted = useRef(new Set<number>());
  const [bases, setBases] = useState<Array<{ width: number; height: number }>>([]);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loading: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
      const data = (dir: string) => new URL(`${dataBase}/${pdfjs.version}/${dir}/`, window.location.origin).href;
      loading = pdfjs.getDocument({ url: src, withCredentials: true, useSystemFonts: false, standardFontDataUrl: data("standard_fonts"), cMapUrl: data("cmaps"), cMapPacked: true, iccUrl: data("iccs"), wasmUrl: data("wasm") });
      const doc = await loading.promise;
      if (cancelled) return;
      pdf.current = doc;
      const sizes = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
        sizes.push({ width: vp.width, height: vp.height });
      }
      if (!cancelled) setBases(sizes);
    })().catch((e) => {
      if (!cancelled) {
        console.error(e);
        setError(unavailable ?? "This PDF could not be shown here.");
      }
    });
    return () => {
      cancelled = true;
      tasks.current.forEach((t) => t.cancel());
      tasks.current.clear();
      painted.current.clear();
      pdf.current = null;
      void loading?.destroy();
    };
  }, [src, dataBase, unavailable]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const first = bases[0];
    const most = fill && first && first.width > first.height ? FILL_WIDTH : MAX_WIDTH;
    const measure = () => setWidth(Math.min(el.clientWidth || most, most));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fill, bases]);

  // Painting: each page as it nears the screen, again when the width changes (a phone turned).
  useEffect(() => {
    if (!bases.length || !width || !box.current) return;
    tasks.current.forEach((t) => t.cancel());
    tasks.current.clear();
    painted.current.clear();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          io.unobserve(entry.target);
          void paint(Number((entry.target as HTMLElement).dataset.pdfPage));
        }
      },
      { rootMargin: "600px 0px" },
    );
    for (const el of box.current.querySelectorAll("[data-pdf-page]")) io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bases, width]);

  // Visibility: a page counts as on screen while a third of it shows, and says so when that changes.
  useEffect(() => {
    if (!bases.length || !width || !box.current) return;
    const seen = new Set<number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.pdfPage);
          const visible = entry.isIntersecting && entry.intersectionRatio >= 0.33;
          if (visible === seen.has(page)) continue;
          if (visible) seen.add(page);
          else seen.delete(page);
          emitRoom<RoomPdfPageDetail>(ROOM_PDF_PAGE, { item, page, pages: bases.length, visible });
        }
      },
      { threshold: [0, 0.33, 0.66, 1] },
    );
    for (const el of box.current.querySelectorAll("[data-pdf-page]")) io.observe(el);
    return () => {
      io.disconnect();
      for (const page of seen) emitRoom<RoomPdfPageDetail>(ROOM_PDF_PAGE, { item, page, pages: bases.length, visible: false });
    };
  }, [bases, width, item]);

  async function paint(n: number) {
    const doc = pdf.current;
    const canvas = canvases.current.get(n);
    const base = bases[n - 1];
    if (!doc || !canvas || !base || painted.current.has(n)) return;
    painted.current.add(n);
    try {
      const page = await doc.getPage(n);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: (width / base.width) * dpr });
      tasks.current.get(n)?.cancel();
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const canvasContext = canvas.getContext("2d");
      if (!canvasContext) return;
      const task = page.render({ canvas, canvasContext, viewport });
      tasks.current.set(n, task);
      await task.promise;
      tasks.current.delete(n);
      canvas.dataset.painted = "true";
    } catch (e) {
      painted.current.delete(n);
      tasks.current.delete(n);
      if (!(e instanceof Error && e.name === "RenderingCancelledException")) console.error(e);
    }
  }

  return (
    <div ref={box} className={styles.pdf} aria-label={`${title}, ${bases.length ? `${bases.length} page${bases.length === 1 ? "" : "s"}` : "loading"}`} role="document" data-room-pdf={item}>
      {error && <p role="alert">{error}</p>}
      {!error && !bases.length && <p className={styles.pdfCount}>Loading the document…</p>}
      {width > 0 &&
        bases.map((base, i) => {
          const height = Math.round((base.height * width) / base.width);
          return (
            <div key={i + 1} data-pdf-page={i + 1} className={styles.pdfPage} style={{ width, height }}>
              <canvas
                aria-label={`Page ${i + 1} of ${bases.length}`}
                role="img"
                ref={(el) => {
                  if (el) canvases.current.set(i + 1, el);
                  else canvases.current.delete(i + 1);
                }}
                style={{ width, height }}
              />
            </div>
          );
        })}
      {bases.length > 0 && <p className={styles.pdfCount}>{bases.length} page{bases.length === 1 ? "" : "s"}</p>}
    </div>
  );
}
