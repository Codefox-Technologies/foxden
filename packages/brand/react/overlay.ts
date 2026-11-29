/**
 * The arithmetic under the suite's overlays, React-free so a test can call it
 * without a DOM. `place` is Arctic's positioner: it flips on overflow AND
 * clamps a tall card back inside the viewport.
 */
import type { LocaleDirection } from "./locale-defaults.ts";

export type Side = "top" | "bottom" | "left" | "right";
export type Align = "start" | "center" | "end";
export type Rect = { top: number; left: number; bottom: number; right: number; width: number; height: number };
export type Size = { width: number; height: number };

const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/**
 * Where a panel of `panel` size goes against `anchor`: on `side` if it fits,
 * on the opposite side if that fits instead, and in every case clamped inside
 * the viewport with a `gutter` so it never touches the edge.
 */
export function place(
  anchor: Rect,
  panel: Size,
  viewport: Size,
  { side = "bottom", align = "start", offset = 8, gutter = 8 }: { side?: Side; align?: Align; offset?: number; gutter?: number } = {},
): { top: number; left: number; side: Side } {
  const at = (s: Side) => {
    if (s === "bottom") return anchor.bottom + offset;
    if (s === "top") return anchor.top - offset - panel.height;
    if (s === "right") return anchor.right + offset;
    return anchor.left - offset - panel.width;
  };
  const fits = (s: Side) => {
    const v = at(s);
    if (s === "bottom") return v + panel.height <= viewport.height - gutter;
    if (s === "top") return v >= gutter;
    if (s === "right") return v + panel.width <= viewport.width - gutter;
    return v >= gutter;
  };
  const chosen = fits(side) || !fits(OPPOSITE[side]) ? side : OPPOSITE[side];
  const vertical = chosen === "top" || chosen === "bottom";

  const cross = (start: number, length: number, size: number) =>
    align === "center" ? start + length / 2 - size / 2 : align === "end" ? start + length - size : start;
  const clamp = (value: number, size: number, room: number) =>
    Math.max(gutter, Math.min(value, Math.max(gutter, room - gutter - size)));

  const top = vertical ? at(chosen) : cross(anchor.top, anchor.height, panel.height);
  const left = vertical ? cross(anchor.left, anchor.width, panel.width) : at(chosen);
  return {
    top: clamp(top, panel.height, viewport.height),
    left: clamp(left, panel.width, viewport.width),
    side: chosen,
  };
}

/**
 * The backdrop test. A modal `<dialog>` is the click target for its
 * `::backdrop` and for its own padding alike, so only geometry tells them apart.
 */
export function outside(rect: Rect, x: number, y: number): boolean {
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
}

/**
 * Roving focus for a menu, a listbox or the rail: the index a key moves to
 * among `count` items, or null for a key that is not movement. Home/PageUp
 * and End/PageDown jump to the ends (Radix's map). `wrap: false` clamps
 * instead, for a rail, where wrapping from the bottom to the top reads as a jump.
 */
export function rove(key: string, count: number, current: number, wrap = true): number | null {
  if (count === 0) return null;
  const last = count - 1;
  if (key === "ArrowDown") return current < 0 ? 0 : current < last ? current + 1 : wrap ? 0 : last;
  if (key === "ArrowUp") return current < 0 ? last : current > 0 ? current - 1 : wrap ? last : 0;
  if (key === "Home" || key === "PageUp") return 0;
  if (key === "End" || key === "PageDown") return last;
  return null;
}

/** A placement as the reading direction means it. Under rtl the page is
 * mirrored, so a panel set beside its trigger on the right (a submenu) opens
 * on the left, and one aligned to its trigger's start lines up with the
 * trigger's right edge. Above and below stay where they are. */
export function logicalPlacement(side: Side, align: Align, direction: LocaleDirection = "ltr"): { side: Side; align: Align } {
  if (direction !== "rtl") return { side, align };
  if (side === "left" || side === "right") return { side: side === "left" ? "right" : "left", align };
  return { side, align: align === "start" ? "end" : align === "end" ? "start" : align };
}

/** Typeahead: the next item after `current` whose label starts with `char`. */
export function menuSeek(labels: readonly string[], current: number, char: string): number | null {
  const c = char.toLowerCase();
  for (let i = 1; i <= labels.length; i++) {
    const at = (current + i) % labels.length;
    if (labels[at]!.trim().toLowerCase().startsWith(c)) return at;
  }
  return null;
}

export type ConfirmTone = "danger" | "primary";

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** The verb on the button. Name the action ("Delete", "Revoke"), never "OK". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` (the default) for anything that takes something away. */
  tone?: ConfirmTone;
}

/**
 * `window.confirm(text)`'s replacement: a one-string prompt splits at its
 * first question mark into a title and a message, not a paragraph in a heading.
 */
export function confirmOptions(prompt: string | ConfirmOptions): ConfirmOptions {
  if (typeof prompt !== "string") return prompt;
  const text = prompt.trim();
  const at = text.search(/\?(\s|$)/);
  if (at === -1) return { title: text };
  const message = text.slice(at + 1).trim();
  return message ? { title: text.slice(0, at + 1), message } : { title: text };
}

export type MenuSearch = { text: string; at: number };
/** Multi-letter search keeps the current match; repeated letters cycle matches.
 * A 700ms pause starts a new search. The clock is supplied by the event owner.
 */
export function menuTypeahead(labels: readonly string[], current: number, key: string, previous: MenuSearch, now: number): MenuSearch & { index: number | null } {
  const text = (now - previous.at < 700 ? previous.text : "") + key.toLowerCase();
  const repeated = [...text].every(char => char === text[0]);
  const prefix = repeated ? text[0]! : text;
  const index = !repeated && current >= 0 && labels[current]?.trim().toLowerCase().startsWith(prefix)
    ? current : menuSeek(labels, current, prefix);
  return { text, at: now, index };
}

export type MenuChoiceValue = string | boolean | undefined;
/** Capture an uncontrolled default once, even when its first value is unset. */
export function menuChoiceDefault(defaults: Map<string, MenuChoiceValue>, key: string, fallback: MenuChoiceValue): MenuChoiceValue {
  if (!defaults.has(key)) defaults.set(key, fallback);
  return defaults.get(key);
}
