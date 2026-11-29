"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { formatBytes } from "@codefox/shared/format";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { buttonClass } from "@/packages/brand/react/controls";
import { DocIcon, DownloadIcon, ImageIcon, PdfIcon, WordIcon } from "@/components/icons";
import { fileView } from "@/lib/files/types";
import { HtmlView } from "./HtmlView";
import { TextView } from "./TextView";

const PdfPages = dynamic(() => import("./PdfPages").then((m) => m.PdfPages), { ssr: false });

/**
 * A file version shown in place (design §5.4), drawn by what it is (`fileView`, lib/files/types.ts): a PDF
 * page by page, an image or an SVG as an image (an `<img>` never runs an SVG's script), video and sound
 * with the browser's own controls, HTML in a sandboxed frame with its source a click away, and Markdown,
 * CSV, JSON and other text read as text. Anything else is the file's card with its download. On a phone
 * each fills the screen's width (reading.css), and a video plays in the page (`playsInline`).
 */
export function FilePreview({ src, contentType, name, size, pdfData }: { src: string; contentType: string; name: string; size?: number; pdfData?: string }) {
  const view = fileView(contentType, name);
  switch (view) {
    case "pdf":
      return <PdfPages src={src} title={name} data={pdfData} />;
    case "image":
    case "svg":
      return <ImageView src={src} name={name} />;
    case "video":
      return (
        <div className="lib-preview">
          <video className="lib-preview-video" src={src} controls playsInline preload="metadata" aria-label={name} />
        </div>
      );
    case "audio":
      return (
        <div className="lib-preview lib-view-audio">
          <audio src={src} controls preload="metadata" aria-label={name} />
        </div>
      );
    case "html":
      return <HtmlView src={src} name={name} />;
    case "card":
      return <FileCard src={src} name={name} size={size} contentType={contentType} />;
    default:
      return <TextView src={src} name={name} size={size} kind={view} />;
  }
}

/** An image fitted to the column; a click shows it at its own size, scrolling inside its box, and back. */
function ImageView({ src, name }: { src: string; name: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [zoomed, setZoomed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  // An image the cache had may finish before React listens for it.
  useEffect(() => {
    if (img.current?.complete) setState(img.current.naturalWidth ? "ready" : "failed");
  }, []);
  if (state === "failed") return <p className="lib-muted">This image could not be drawn. Download it to open it.</p>;
  return (
    <div className="lib-preview lib-view-image" data-zoomed={zoomed ? "" : undefined}>
      {state === "loading" && <Skeleton className="lib-view-wait" height={240} />}
      <button type="button" className="lib-view-zoom" aria-pressed={zoomed} aria-label={zoomed ? "Fit the image" : "Show the image at its own size"} hidden={state !== "ready"} onClick={() => setZoomed(!zoomed)}>
        <img ref={img} className="lib-preview-image" src={src} alt={name} onLoad={() => setState("ready")} onError={() => setState("failed")} />
      </button>
    </div>
  );
}

const ICONS: Record<string, typeof DocIcon> = { doc: WordIcon, docx: WordIcon, odt: WordIcon, rtf: WordIcon, pdf: PdfIcon, heic: ImageIcon, tif: ImageIcon, tiff: ImageIcon, psd: ImageIcon };

/** A file with no viewer: what it is, how big, and its download. */
function FileCard({ src, name, size, contentType }: { src: string; name: string; size?: number; contentType: string }) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  const Icon = ICONS[ext] ?? DocIcon;
  return (
    <div className="lib-view-card">
      <span className="lib-view-card-icon" aria-hidden="true">
        <Icon size={28} />
      </span>
      <div className="lib-view-card-text">
        <strong>{name}</strong>
        <span className="lib-muted">
          {[ext ? ext.toUpperCase() : contentType, size === undefined ? null : formatBytes(size)].filter(Boolean).join(" · ")}
        </span>
        <span className="lib-muted">There is no preview for this kind of file.</span>
      </div>
      <a className={buttonClass({ variant: "primary", size: "sm" })} href={`${src}?download=1`} download={name}>
        <DownloadIcon size={14} />
        Download
      </a>
    </div>
  );
}
