"use client";

import { useEffect, useState } from "react";
import { PdfPages, type PdfDocument, type PdfPageLoader } from "@/packages/brand/react/PdfPages";

/**
 * Loaded only through `next/dynamic`, so no other screen carries pdfjs. The legacy build, page and
 * worker alike: pdfjs 6's modern build draws blank pages in a browser without the methods it calls.
 * Nothing is fetched from anywhere but this server.
 */
export default function GuidePdf({ src, label }: { src: string; label: string }) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [loader, setLoader] = useState<{ load: PdfPageLoader } | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    let loading: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    setDoc(null);
    setError(undefined);
    (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
      loading = pdfjs.getDocument({ url: new URL(src, window.location.origin).href, withCredentials: true, useSystemFonts: false });
      const pdf = await loading.promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const base = (await pdf.getPage(i)).getViewport({ scale: 1 });
        pages.push({ width: base.width, height: base.height });
      }
      if (cancelled) return;
      setLoader({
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
      setDoc({ id: src, pages });
    })().catch((e) => {
      if (!cancelled) {
        console.error(e);
        setError("This PDF could not be shown here. Download it to open it.");
      }
    });
    return () => {
      cancelled = true;
      void loading?.destroy();
    };
  }, [src]);

  return <PdfPages label={label} document={loader ? doc : null} loadPage={loader?.load ?? noPage} error={error} thumbnails={false} />;
}

const noPage: PdfPageLoader = () => Promise.reject(new Error("The document is still loading"));
