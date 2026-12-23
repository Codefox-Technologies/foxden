/**
 * One shape, placed by its centre and size on a picture of known pixels. Size 1 is the largest frame the picture
 * holds; larger sizes are smaller frames. Every answer stays inside the picture.
 */

/** One shape a frame can take: `ratio` is width over height (1 square, 0.8 for 4:5, 1.91 for 1.91:1). */
export type CropShape = { id: string; label: string; ratio: number };
/** Where the frame is: its centre as fractions of the picture's width and height, and its zoom (1 to `CROP_ZOOM_MAX`). */
export type CropPlace = { cx: number; cy: number; zoom: number };
/** The part of the picture kept, as fractions of its width and height. */
export type CropArea = { x: number; y: number; width: number; height: number };

export const CROP_ZOOM_MAX = 4;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

/** The frame's area on a picture `w` by `h` pixels, inside it whatever the place says. */
export function cropArea(w: number, h: number, ratio: number, place: CropPlace): CropArea {
  const zoom = clamp(place.zoom, 1, CROP_ZOOM_MAX);
  const fitW = w / h > ratio ? h * ratio : w;
  const fitH = w / h > ratio ? h : w / ratio;
  const fw = fitW / zoom;
  const fh = fitH / zoom;
  const x = clamp(place.cx * w - fw / 2, 0, w - fw);
  const y = clamp(place.cy * h - fh / 2, 0, h - fh);
  return { x: x / w, y: y / h, width: fw / w, height: fh / h };
}

/** The place as the frame really sits (its centre pulled inside the picture), so a move never drifts past an edge. */
export function settle(w: number, h: number, ratio: number, place: CropPlace): CropPlace {
  const a = cropArea(w, h, ratio, place);
  return { cx: a.x + a.width / 2, cy: a.y + a.height / 2, zoom: clamp(place.zoom, 1, CROP_ZOOM_MAX) };
}

/** Moved by fractions of the picture (a drag, or a key), and settled. */
export function moveBy(w: number, h: number, ratio: number, place: CropPlace, dx: number, dy: number): CropPlace {
  const at = settle(w, h, ratio, place);
  return settle(w, h, ratio, { ...at, cx: at.cx + dx, cy: at.cy + dy });
}

/**
 * Arrows move it by a fiftieth of the picture (a tenth with Shift), `+` and `-` change its size, Home centres it
 * at its largest. Null for any other key.
 */
export function cropKey(w: number, h: number, ratio: number, place: CropPlace, key: string, shift = false): CropPlace | null {
  const step = shift ? 0.1 : 0.02;
  if (key === 'ArrowLeft') return moveBy(w, h, ratio, place, -step, 0);
  if (key === 'ArrowRight') return moveBy(w, h, ratio, place, step, 0);
  if (key === 'ArrowUp') return moveBy(w, h, ratio, place, 0, -step);
  if (key === 'ArrowDown') return moveBy(w, h, ratio, place, 0, step);
  if (key === '+' || key === '=') return settle(w, h, ratio, { ...place, zoom: place.zoom + 0.1 });
  if (key === '-' || key === '_') return settle(w, h, ratio, { ...place, zoom: place.zoom - 0.1 });
  if (key === 'Home') return { cx: 0.5, cy: 0.5, zoom: 1 };
  return null;
}

/** The area in whole pixels of a picture `w` by `h`, at least one pixel and never past its edges: what a server cuts. */
export function pixelArea(area: CropArea, w: number, h: number): { left: number; top: number; width: number; height: number } {
  const left = clamp(Math.round(area.x * w), 0, w - 1);
  const top = clamp(Math.round(area.y * h), 0, h - 1);
  return { left, top, width: clamp(Math.round(area.width * w), 1, w - left), height: clamp(Math.round(area.height * h), 1, h - top) };
}
