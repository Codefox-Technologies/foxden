/**
 * Pointer-drawn signature pad over a <canvas>: midpoint-quadratic smoothing, DPR
 * backing store, trimmed and capped export. The caller forwards pointer coordinates.
 */

import { capCanvasEdge, trimCanvasToInk } from "./ink-trim.ts";

export interface Point {
  x: number;
  y: number;
}

export interface SignaturePadOptions {
  ink?: string;
  lineWidth?: number;
  maxDpr?: number;
  /** For environments with no layout (jsdom, a hidden tab). */
  fallbackWidth?: number;
  fallbackHeight?: number;
}

export interface SignaturePad {
  hasInk(): boolean;
  begin(point: Point): void;
  extend(point: Point): void;
  end(): void;
  clear(): void;
  toPngDataUrl(): string | null;
  destroy(): void;
}

/** Byte-identical across products: an uploaded mark must sit beside a drawn one. */
export const INK = "#0A0908";

export function pointIn(element: Element, event: { clientX: number; clientY: number }): Point {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

export function createSignaturePad(
  canvas: HTMLCanvasElement,
  options: SignaturePadOptions = {},
): SignaturePad {
  const {
    ink = INK,
    lineWidth = 2.5,
    maxDpr = 3,
    fallbackWidth = 320,
    fallbackHeight = 160,
  } = options;

  const ctx = canvas.getContext("2d");
  let stroke: { prev: Point; prevMid: Point } | null = null;
  let inked = false;

  // Resizing wipes the bitmap, so refit only while blank (a lazy field can mount mid-collapse).
  function fit(): void {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(
      typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
      maxDpr,
    );
    canvas.width = Math.max(1, Math.round((rect.width || fallbackWidth) * dpr));
    canvas.height = Math.max(1, Math.round((rect.height || fallbackHeight) * dpr));
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
  }
  fit();

  const observer = typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver(() => { if (!inked) fit(); });
  observer?.observe(canvas);

  return {
    hasInk: () => inked,

    begin(point) {
      stroke = { prev: point, prevMid: point };
      if (ctx) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      inked = true;
    },

    extend(point) {
      if (!stroke) return;
      const mid = { x: (stroke.prev.x + point.x) / 2, y: (stroke.prev.y + point.y) / 2 };
      if (ctx) {
        ctx.beginPath();
        ctx.moveTo(stroke.prevMid.x, stroke.prevMid.y);
        ctx.quadraticCurveTo(stroke.prev.x, stroke.prev.y, mid.x, mid.y);
        ctx.stroke();
      }
      stroke = { prev: point, prevMid: mid };
    },

    end() {
      stroke = null;
    },

    clear() {
      stroke = null;
      inked = false;
      // Re-fit rather than clearRect, to pick up a box that changed while inked.
      fit();
    },

    toPngDataUrl() {
      if (!inked) return null;
      return capCanvasEdge(trimCanvasToInk(canvas)).toDataURL("image/png");
    },

    destroy() {
      observer?.disconnect();
    },
  };
}

export function dataUrlToFile(dataUrl: string, name: string): File {
  const comma = dataUrl.indexOf(",");
  const meta = dataUrl.slice(0, comma);
  const type = meta.slice(5, meta.indexOf(";") === -1 ? undefined : meta.indexOf(";")) || "image/png";
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type });
}
