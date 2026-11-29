import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db/client";
import { roomItems, versions } from "@/lib/db/schema";
import { publicationsOf } from "./publish";

/**
 * What each room shows (release 1), for `list_rooms`' `pinned`: each live item in its order, with its page and
 * the version it pins, its locked cut (what it shows while locked), whether it is the home and gated, and its last
 * publication (who, which version, when). Read for rooms the caller may already see; never a link, an address or
 * an invitee. An item's version is null once that version has gone (a purge); `withdrawn` says why it is no longer
 * shown (its page moved or was purged), and `reference` names a document another product keeps.
 */
export interface PinnedItem {
  item_id: string;
  title: string;
  page_id: string | null;
  version: number | null;
  locked: { page_id: string; version: number | null } | null;
  home: boolean;
  gated: boolean;
  /** The heading it is listed under on the standard front page (0093), where its owner gave one. */
  section?: string;
  withdrawn?: "moved" | "purged";
  reference?: { app: string; title: string | null };
  last_published: { action: "added" | "published" | "removed"; version: number | null; locked_version: number | null; by: string; at: string } | null;
}

const openV = alias(versions, "open_v");
const lockedV = alias(versions, "locked_v");

/** Each room's pinned items, by room id; a room with none answers an empty list. */
export async function pinnedOf(db: DbOrTx, organisationId: string, roomIds: string[]): Promise<Map<string, PinnedItem[]>> {
  const out = new Map<string, PinnedItem[]>(roomIds.map((id) => [id, []]));
  if (!roomIds.length) return out;
  const items = await db
    .select({ item: roomItems, version: openV.number, lockedVersion: lockedV.number })
    .from(roomItems)
    .leftJoin(openV, eq(openV.id, roomItems.versionId))
    .leftJoin(lockedV, eq(lockedV.id, roomItems.lockedVersionId))
    .where(and(eq(roomItems.organisationId, organisationId), inArray(roomItems.roomId, roomIds), isNull(roomItems.removedAt)))
    .orderBy(asc(roomItems.roomId), asc(roomItems.position));
  const published = await publicationsOf(db, organisationId, items.map((i) => i.item.id));
  for (const { item, version, lockedVersion } of items) {
    const last = published.get(item.id)?.[0];
    out.get(item.roomId)!.push({
      item_id: item.id,
      title: item.title,
      page_id: item.pageId,
      version: version ?? null,
      locked: item.lockedPageId ? { page_id: item.lockedPageId, version: lockedVersion ?? null } : null,
      home: item.isHome,
      gated: item.gated,
      ...(item.section?.trim() ? { section: item.section.trim() } : {}),
      ...(item.withdrawnWhy ? { withdrawn: item.withdrawnWhy } : {}),
      ...(item.refApp ? { reference: { app: item.refApp, title: item.refTitle } } : {}),
      last_published: last ? { action: last.action, version: last.version, locked_version: last.lockedVersion, by: last.by, at: last.at.toISOString() } : null,
    });
  }
  return out;
}
