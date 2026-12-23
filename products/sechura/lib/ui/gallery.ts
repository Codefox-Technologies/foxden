import type { Actor } from "@/lib/access/actor";
import { DomainError } from "@/lib/core/errors";
import { groupCounts, listRecords, type ListResult } from "@/lib/core/query/list";
import type { BoardRow, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { BoardView, GallerySettings } from "@/lib/core/views/types";
import type { Tx } from "@/lib/db/tx";
import { context, listOn, tableQuery, withLinks } from "./board-data";
import { coversFor, type Cover } from "./covers";
import { loadSections, sectionQuery, type Section } from "./sections";
import type { Params, ViewState } from "./view-state";

/** The same query as the table, so a card exists only for a row the viewer could see there. */
export interface GalleryData {
  settings: GallerySettings;
  rows: RecordRow[];
  nextCursor: string | null;
  total: number;
  /** Null when ungrouped. */
  sections: Section[] | null;
  covers: Record<Id, Cover>;
}

export const settingsOf = (view: BoardView): GallerySettings => view.definition.gallery ?? { coverField: null, size: "m", fit: "crop" };

export async function loadGallery(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, view: BoardView, state: ViewState): Promise<GalleryData> {
  const settings = settingsOf(view);
  const q = tableQuery(board, state);
  if (state.groupBy) {
    // A gallery section's header is its value and count.
    const sections = await loadSections(tx, actor, board, defs, state, [], q);
    const shown = sections.flatMap((s) => s.rows);
    return { settings, rows: [], nextCursor: null, total: sections.reduce((n, s) => n + s.count, 0), sections, covers: await coversFor(tx, defs, shown, settings.coverField) };
  }
  const page = await listRecords(tx, actor, q);
  const total = (await groupCounts(tx, actor, q, { attr: "archived" })).reduce((n, g) => n + g.count, 0);
  return { settings, ...page, total, sections: null, covers: await coversFor(tx, defs, page.rows, settings.coverField) };
}

/**
 * `groupKey` undefined: ungrouped. It comes from the browser, so it is only ever a value ANDed with the
 * view's filter and the access predicate.
 */
export async function loadGalleryPage(tx: Tx, actor: Actor, key: string, params: Params, cursor: string | null, groupKey?: unknown, want?: number): Promise<ListResult & { covers: Record<Id, Cover> }> {
  const { board, defs, view, state } = await context(tx, actor, key, params);
  if (view.kind !== "gallery") throw new DomainError("validation", "That view isn't a gallery.");
  let page: ListResult;
  if (groupKey !== undefined) {
    if (!state.groupBy) throw new DomainError("validation", "That gallery isn't grouped.");
    page = await listOn(tx, actor, sectionQuery(board, defs, state, groupKey, cursor), want);
  } else {
    if (!cursor) throw new DomainError("validation", "Which page?");
    page = await listOn(tx, actor, tableQuery(board, state, cursor), want);
  }
  await withLinks(tx, actor, defs, view, state, page);
  return { ...page, covers: await coversFor(tx, defs, page.rows, settingsOf(view).coverField) };
}
