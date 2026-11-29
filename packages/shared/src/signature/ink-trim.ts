/**
 * Ink-tight cropping for adopted rasters, so aspect-fit consumers (overlay,
 * certificate, sealer) scale ink rather than transparent margin.
 */

export type InkBBox = { left: number; top: number; right: number; bottom: number };

/** Must equal ALPHA_MIN in photo-ink.ts. */
const ALPHA_MIN = 8;

/** `right`/`bottom` are inclusive; null for a blank image. */
export function inkBBox(data: Uint8ClampedArray, width: number, height: number): InkBBox | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3]! < ALPHA_MIN) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

export function trimCanvasToInk(canvas: HTMLCanvasElement, pad = 12): HTMLCanvasElement {
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const box = inkBBox(data, canvas.width, canvas.height);
  if (!box) return canvas;
  const left = Math.max(0, box.left - pad);
  const top = Math.max(0, box.top - pad);
  const w = Math.min(canvas.width, box.right + 1 + pad) - left;
  const h = Math.min(canvas.height, box.bottom + 1 + pad) - top;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.drawImage(canvas, left, top, w, h, 0, 0, w, h);
  return out;
}

const MAX_EXPORT_EDGE = 1200;

/** Downscale only, to stay under the server's byte cap on high-DPR canvases. */
export function capCanvasEdge(canvas: HTMLCanvasElement, maxEdge = MAX_EXPORT_EDGE): HTMLCanvasElement {
  const longEdge = Math.max(canvas.width, canvas.height);
  if (longEdge <= maxEdge) return canvas;
  const scale = maxEdge / longEdge;
  const out = document.createElement("canvas");
  out.width = Math.round(canvas.width * scale);
  out.height = Math.round(canvas.height * scale);
  out.getContext("2d")!.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}
