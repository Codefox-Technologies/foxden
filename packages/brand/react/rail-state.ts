/**
 * The rail's stored state and arithmetic (storage keys, defensive reads, width
 * clamping and keyboard steps, group folding, roving focus), React-free so it
 * is testable without a DOM. Used by `Rail.tsx` and `PaneHandle.tsx`.
 */
import { logicalKey, type LocaleDirection } from "./locale-defaults.ts";

/** The rail's widths, in px. 72 is the collapsed icon column (shell.css). The minimum is the widest lockup's
 * (Corsac's CORSAC · SIGN, 155px at 26px) plus the switcher's chevron and the head's padding, so no product's
 * logo is ever scaled down to fit (Daily). */
export const RAIL_WIDTH = { min: 224, max: 360, initial: 248, collapsed: 72 } as const;

/** How far past the minimum a drag goes before a collapsible pane snaps shut. */
export const SNAP = 48;

/** `<prefix>-collapsed` is the key products already wrote: keep it so stored preferences survive. */
export function railKeys(prefix: string) {
  return {
    collapsed: `${prefix}-collapsed`,
    width: `${prefix}-width`,
    closed: `${prefix}-closed`,
    pinned: `${prefix}-pinned`,
  };
}

/*
 * Stored values, parsed defensively. Reading and writing go through
 * `storage.ts`'s `safeLocal` (the suite's one never-throwing store); these only
 * turn what it hands back into the rail's shapes.
 */

export const parseFlag = (raw: string | null): boolean => raw === "1";

/** A positive stored number, or null. */
export function parseNumber(raw: string | null): number | null {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** A stored JSON list of strings, tolerating anything else as empty. */
export function parseList(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export const clamp = (width: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, width)));

/** Add `id` if absent, remove it if present — order of insertion kept. */
export function toggleIn(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/**
 * In the icon column every group is forced open: a folded one would hide rows
 * behind a header with no label to click. For `defaultClosed` groups the stored
 * list names the ones opened.
 */
export function isGroupOpen(
  closed: readonly string[],
  id: string,
  { collapsed = false, defaultClosed = false }: { collapsed?: boolean; defaultClosed?: boolean } = {},
): boolean {
  if (collapsed) return true;
  const listed = closed.includes(id);
  return defaultClosed ? listed : !listed;
}

export type PaneBounds = { min: number; max: number; initial: number };

/** A resize handle's keyboard answer; `null` means the key is not the handle's. */
export function paneKeyStep(
  key: string,
  { width, shift = false, collapsed = false, collapsible = false }: {
    width: number;
    shift?: boolean;
    collapsed?: boolean;
    collapsible?: boolean;
  },
  { min, max }: PaneBounds,
): { width?: number; toggle?: true } | null {
  const step = shift ? 48 : 16;
  switch (key) {
    case "ArrowLeft":
      if (collapsed) return {};
      if (collapsible && width - step < min) return { toggle: true };
      return { width: clamp(width - step, min, max) };
    case "ArrowRight":
      if (collapsed) return { toggle: true };
      return { width: clamp(width + step, min, max) };
    case "Home":
      return { width: min };
    case "End":
      return { width: max };
    case "Enter":
    case " ":
      return collapsible ? { toggle: true } : null;
    default:
      return null;
  }
}

/** Which way a pane's free edge moves on screen as the pane widens: right (1)
 * for a start pane read left to right, left (-1) for an end pane, and the
 * other way round under rtl, where the start side is on the right. */
export function paneGrowth(side: "start" | "end" | undefined, direction: LocaleDirection): 1 | -1 {
  return (side === "end") === (direction === "rtl") ? 1 : -1;
}

/** An arrow as the pane means it: ArrowRight widens a pane that grows
 * rightwards, so one that grows leftwards swaps the two arrows. */
export function paneArrow(key: string, growth: 1 | -1): string {
  return growth === 1 ? key : logicalKey(key, "rtl");
}

/** Where a drag has taken a pane: shut (past the snap) or a clamped width. */
export function paneDrag(raw: number, { min, max }: PaneBounds, collapsible: boolean) {
  return collapsible && raw < min - SNAP ? { shut: true as const } : { shut: false as const, width: clamp(raw, min, max) };
}

/** Boundary-aware: `/forms` lights on `/forms/x`, never on `/forms-export`. */
export function isPathActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** The most specific match: `/settings/people` lights People, not also `/settings`. */
export function pickActive(pathname: string, hrefs: readonly string[]): string | null {
  let best: string | null = null;
  for (const h of hrefs) {
    if (isPathActive(pathname, h) && (!best || h.length > best.length)) best = h;
  }
  return best;
}
