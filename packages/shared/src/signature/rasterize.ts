/**
 * A typed signature as the same trimmed transparent PNG the pad and photo paths make. The font-family is passed in
 * (next/font names are hashed), read via `fontFamilyOf`.
 */

import { trimCanvasToInk } from "./ink-trim.ts";
import { INK } from "./pad.ts";
import { initialsOf as initials } from "../format/index.ts";

export function fontFamilyOf(element: Element): string {
  return getComputedStyle(element).fontFamily;
}

export interface RasterizeOptions {
  ink?: string;
  fontPx?: number;
  scale?: number;
}

export async function rasterizeTypedSignature(
  text: string,
  fontFamily: string,
  options: RasterizeOptions = {},
): Promise<string> {
  const { ink = INK, fontPx = 64, scale = 3 } = options;
  const font = `${fontPx}px ${fontFamily}`;

  try {
    await document.fonts.load(font, text);
    await document.fonts.ready;
  } catch {
    /* the live preview already forced the load */
  }

  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) throw new Error("Canvas is unavailable in this browser");
  probe.font = font;
  const textWidth = Math.ceil(probe.measureText(text).width);
  const width = Math.max(textWidth + 32, 160);
  const height = Math.round(fontPx * 1.6);

  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable in this browser");
  ctx.scale(scale, scale);
  ctx.font = font;
  ctx.fillStyle = ink;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 16, height / 2);

  return trimCanvasToInk(canvas).toDataURL("image/png");
}

/** A signature's initials keep every word, and an empty name types nothing. */
export const initialsOf = (name: string): string => (name.trim() ? initials(name, Infinity) : "");
