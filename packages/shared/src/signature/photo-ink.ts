/**
 * Photo of a handwritten signature → trimmed transparent ink PNG, in the browser.
 * A pure pixel function plus logic-free canvas wrappers.
 */

import { trimCanvasToInk } from "./ink-trim.ts";

/** Never SVG (markup, not raster into a canvas). */
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** Mirrors MAX_UPLOAD_BYTES in Corsac's lib/documents/service.ts. */
export const MAX_IMAGE_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Mirrors Corsac's MAX_SIGNATURE_BYTES (copied to keep postgres out of the bundle); photo-ink.test.ts asserts they agree. */
export const MAX_ADOPTION_PNG_BYTES = 200 * 1024;

/** Byte-identical to INK in pad.ts — an uploaded mark must sit beside a drawn one. */
const INK_RGB = [0x0a, 0x09, 0x08] as const;

/** Must equal ALPHA_MIN in ink-trim.ts, or the trim crops around invisible ink. */
const ALPHA_MIN = 8;

/** The least ink, as a share of the frame, that counts as a signature. */
const MIN_INK_RATIO = 0.0008;

export type InkifyFailure = "no-ink" | "too-dark";

export type InkifyResult =
  | { ok: true; inkPixels: number; paper: number; threshold: number }
  | { ok: false; reason: InkifyFailure };

function percentile(hist: Uint32Array, total: number, q: number): number {
  const target = total * q;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v]!;
    if (seen >= target) return v;
  }
  return 255;
}

/** Rewrite RGBA in place to house ink on transparency. Composites over white first. */
export function inkifyPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): InkifyResult {
  const n = width * height;
  const lum = new Uint8Array(n);
  const hist = new Uint32Array(256);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const a = data[p + 3]! / 255;
    const l =
      (0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!) * a + 255 * (1 - a);
    const v = l < 0 ? 0 : l > 255 ? 255 : Math.round(l);
    lum[i] = v;
    hist[v]!++;
  }

  // Median, not mean: ink running off the edge would drag a mean.
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.05));
  const edge = new Uint32Array(256);
  let edgeCount = 0;
  for (let y = 0; y < height; y++) {
    const inVertBand = y < band || y >= height - band;
    for (let x = 0; x < width; x++) {
      if (!inVertBand && x >= band && x < width - band) continue;
      edge[lum[y * width + x]!]!++;
      edgeCount++;
    }
  }
  const paper = percentile(edge, edgeCount, 0.5);
  // Darkest pixels at half the smallest share of ink we accept: a signature
  // often covers under 5% of a photo, and a 5th percentile there is paper.
  const inkLevel = percentile(hist, n, MIN_INK_RATIO / 2);

  if (paper - inkLevel < 40) return { ok: false, reason: "no-ink" };

  // Soft ramp: a binary threshold staircases edges that consumers then magnify.
  const t0 = inkLevel + (paper - inkLevel) * 0.45;
  const t1 = t0 + (paper - t0) * 0.5;
  const span = t1 - t0;

  let inkPixels = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const raw = span <= 0 ? (lum[i]! <= t0 ? 255 : 0) : Math.round((255 * (t1 - lum[i]!)) / span);
    const alpha = raw < 0 ? 0 : raw > 255 ? 255 : raw;
    // Recolour every pixel so fringes vanish and downscaling only moves alpha.
    data[p] = INK_RGB[0];
    data[p + 1] = INK_RGB[1];
    data[p + 2] = INK_RGB[2];
    data[p + 3] = alpha;
    if (alpha >= ALPHA_MIN) inkPixels++;
  }

  inkPixels = despeckle(data, width, height, Math.max(8, Math.round(n * 2e-5)));

  const ratio = inkPixels / n;
  if (ratio < MIN_INK_RATIO) return { ok: false, reason: "no-ink" };
  if (ratio > 0.35) return { ok: false, reason: "too-dark" };

  return { ok: true, inkPixels, paper, threshold: t0 };
}

/** Zero ink blobs under `minSize`. Stack-based: recursion would blow up on a full-frame blob. */
function despeckle(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  minSize: number,
): number {
  const n = width * height;
  const seen = new Uint8Array(n);
  const stack: number[] = [];
  const blob: number[] = [];
  let kept = 0;

  for (let start = 0; start < n; start++) {
    if (seen[start] || data[start * 4 + 3]! < ALPHA_MIN) continue;
    seen[start] = 1;
    stack.length = 0;
    blob.length = 0;
    stack.push(start);

    while (stack.length) {
      const i = stack.pop()!;
      blob.push(i);
      const x = i % width;
      const y = (i / width) | 0;
      if (x > 0) pushIf(i - 1);
      if (x < width - 1) pushIf(i + 1);
      if (y > 0) pushIf(i - width);
      if (y < height - 1) pushIf(i + width);
    }

    if (blob.length < minSize) {
      for (const i of blob) data[i * 4 + 3] = 0;
    } else {
      kept += blob.length;
    }
  }

  function pushIf(j: number): void {
    if (seen[j] || data[j * 4 + 3]! < ALPHA_MIN) return;
    seen[j] = 1;
    stack.push(j);
  }

  return kept;
}

export type ImageAdoptCode =
  | "wrong-type"
  | "too-large"
  | "unreadable"
  | "no-ink"
  | "too-dark"
  | "too-detailed";

export class ImageAdoptError extends Error {
  readonly code: ImageAdoptCode;
  constructor(code: ImageAdoptCode) {
    super(code);
    this.name = "ImageAdoptError";
    this.code = code;
  }
}

export function dataUrlBytes(url: string): number {
  const b64 = url.slice(url.indexOf(",") + 1);
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

async function decodeImageFile(file: File): Promise<CanvasImageSource> {
  try {
    // Explicit: older Chrome defaulted to "none" and sealed portrait photos sideways.
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new ImageAdoptError("unreadable"));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function drawScaled(src: CanvasImageSource, maxEdge: number): HTMLCanvasElement {
  const sw = Number((src as ImageBitmap).width);
  const sh = Number((src as ImageBitmap).height);
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function photoToInkPng(file: File): Promise<string> {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    throw new ImageAdoptError("wrong-type");
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) throw new ImageAdoptError("too-large");

  const src = await decodeImageFile(file);
  const canvas = drawScaled(src, 1600);
  const ctx = canvas.getContext("2d")!;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const result = inkifyPixels(image.data, canvas.width, canvas.height);
  if (!result.ok) throw new ImageAdoptError(result.reason);
  ctx.putImageData(image, 0, 0);

  const trimmed = trimCanvasToInk(canvas);

  // Step down until under the cap rather than discover a 422 server-side.
  for (const s of [1, 0.75, 0.55, 0.4, 0.3]) {
    const out =
      s === 1
        ? trimmed
        : (() => {
            const c = document.createElement("canvas");
            c.width = Math.max(1, Math.round(trimmed.width * s));
            c.height = Math.max(1, Math.round(trimmed.height * s));
            const cx = c.getContext("2d")!;
            cx.imageSmoothingQuality = "high";
            cx.drawImage(trimmed, 0, 0, c.width, c.height);
            return c;
          })();
    const url = out.toDataURL("image/png");
    if (dataUrlBytes(url) <= MAX_ADOPTION_PNG_BYTES) return url;
  }
  throw new ImageAdoptError("too-detailed");
}
