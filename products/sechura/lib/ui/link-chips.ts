import type { LinkCell, LinkChip } from "@/lib/core/records/links";
import type { RecordRow } from "@/lib/core/types";

/** Client-safe. */
export type { LinkCell, LinkChip };

export const isLinkCell = (v: unknown): v is LinkCell =>
  !!v && typeof v === "object" && Array.isArray((v as LinkCell).items) && typeof (v as LinkCell).total === "number";

/** A card draws a few more. */
export const CELL_CHIPS = 2;
export const CARD_CHIPS = 3;

/**
 * A row a write handed back carries no link cells: keep those the board shows. A link edit answers with
 * its own cell, which wins.
 */
export function keepLinkCells(prev: RecordRow, next: RecordRow): RecordRow {
  if (prev === next) return next;
  let values: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(prev.values))
    if (isLinkCell(v) && !(k in next.values)) (values ??= { ...next.values })[k] = v;
  return values ? { ...next, values } : next;
}
