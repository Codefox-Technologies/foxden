import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, outsideSends, roomItems, roomPublications, shares, users, versions } from "@/lib/db/schema";
import { roomFor } from "@/lib/rooms/rooms";
import type { Viewer } from "@/lib/spaces/access";

/**
 * Where each version of a page was sent (release 1: "sent means signed off"), for `page_history`'s `sent`. Every
 * act here is a person's (no MCP tool adds to a room, publishes or shares), so a version a person put in front
 * of someone outside is the version they signed off:
 *
 * - **Rooms:** each add and publish in `room_publications` (a removal sends nothing). An item's open cut is the
 *   sign-off; its locked cut (what the room shows while the item is locked) is listed with `signs_off: false`,
 *   since in a bulk add Library picks it, not the person. A publication keeps the locked cut's version but not
 *   its page, which can change, so the locked cut is read from the publication's own audit row (`room.item_added`,
 *   `room.published`), written in the same transaction.
 * - **Shares:** an email or link share pinned to the version. A link that follows the latest, and a share with a
 *   colleague, send nothing outside and are not listed.
 * - **Sent another way** (0073, lib/history/sent-outside.ts): a send a person recorded, by their own mail, in a
 *   meeting or before Library, with the day it went (`sent_on`; `at` is that day's start) and their note. A withdrawn
 *   record is not listed.
 *
 * Who and when, never a recipient's address. A room the caller may not see (one in a space they may not edit
 * that draws on this page) is named as `room: null`.
 */
export type Sent =
  | { via: "room"; room: { id: string; name: string; item_id: string } | null; action: "added" | "published"; cut: "open" | "locked"; signs_off: boolean; by: string; at: Date }
  | { via: "share"; kind: "email" | "link"; signs_off: true; by: string; at: Date; revoked_at: Date | null }
  | { via: "outside"; id: string; sent_on: string; note: string | null; signs_off: true; by: string; at: Date; recorded_at: Date };

const SOMEONE = "Someone";

/** The sent record of these versions of a page the caller may edit, by number, newest first in each. */
export async function sentRecord(db: DbOrTx, viewer: Viewer, pageId: string, numbers: number[]): Promise<Map<number, Sent[]>> {
  const out = new Map<number, Sent[]>();
  if (!numbers.length) return out;
  const org = viewer.organisationId;
  const wanted = new Set(numbers);

  const open = await db
    .select({ roomId: roomPublications.roomId, itemId: roomPublications.itemId, action: roomPublications.action, version: roomPublications.version, by: users.name, at: roomPublications.publishedAt })
    .from(roomPublications)
    .innerJoin(roomItems, and(eq(roomItems.organisationId, roomPublications.organisationId), eq(roomItems.id, roomPublications.itemId)))
    .leftJoin(users, and(eq(users.organisationId, roomPublications.organisationId), eq(users.id, roomPublications.publishedBy)))
    .where(and(eq(roomItems.organisationId, org), eq(roomItems.pageId, pageId), inArray(roomPublications.action, ["added", "published"]), inArray(roomPublications.version, numbers)));

  const locked = (
    await db
      .select({ roomId: audit.subjectId, detail: audit.detail, action: audit.action, by: users.name, at: audit.createdAt })
      .from(audit)
      .leftJoin(users, and(eq(users.organisationId, audit.organisationId), eq(users.id, audit.actorId)))
      .where(and(eq(audit.organisationId, org), inArray(audit.action, ["room.item_added", "room.published"]), sql`(${audit.detail} ->> 'lockedPageId') = ${pageId}`))
  ).flatMap((r) => {
    const d = r.detail as { itemId?: unknown; lockedVersion?: unknown };
    return typeof d.itemId === "string" && typeof d.lockedVersion === "number" && wanted.has(d.lockedVersion)
      ? [{ roomId: r.roomId, itemId: d.itemId, action: r.action === "room.item_added" ? ("added" as const) : ("published" as const), version: d.lockedVersion, by: r.by, at: r.at }]
      : [];
  });

  const ids = await db.select({ id: versions.id, number: versions.number }).from(versions).where(and(eq(versions.organisationId, org), eq(versions.pageId, pageId), inArray(versions.number, numbers)));
  const numberOf = new Map(ids.map((v) => [v.id, v.number]));
  const shared = ids.length
    ? await db
        .select({ kind: shares.kind, versionId: shares.versionId, by: users.name, at: shares.createdAt, revokedAt: shares.revokedAt })
        .from(shares)
        .leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
        .where(and(eq(shares.organisationId, org), eq(shares.pageId, pageId), inArray(shares.kind, ["email", "link"]), eq(shares.followsLatest, false), inArray(shares.versionId, ids.map((v) => v.id))))
    : [];
  const outside = ids.length
    ? await db
        .select({ id: outsideSends.id, versionId: outsideSends.versionId, sentOn: outsideSends.sentOn, note: outsideSends.note, by: users.name, recordedAt: outsideSends.recordedAt })
        .from(outsideSends)
        .leftJoin(users, and(eq(users.organisationId, outsideSends.organisationId), eq(users.id, outsideSends.recordedBy)))
        .where(and(eq(outsideSends.organisationId, org), eq(outsideSends.pageId, pageId), isNull(outsideSends.withdrawnAt), inArray(outsideSends.versionId, ids.map((v) => v.id))))
    : [];

  // A room is named only to someone who may see it (`roomFor`: its owner, or an editor of its space), a deleted one too.
  const rooms = new Map<string, string | null>();
  for (const roomId of new Set([...open, ...locked].map((r) => r.roomId))) rooms.set(roomId, (await roomFor(db, viewer, roomId, { deleted: true }))?.room.name ?? null);

  const add = (n: number, s: Sent) => out.set(n, [...(out.get(n) ?? []), s]);
  for (const [cut, rows] of [["open", open], ["locked", locked]] as const) {
    for (const r of rows) {
      const name = rooms.get(r.roomId) ?? null;
      add(r.version!, { via: "room", room: name === null ? null : { id: r.roomId, name, item_id: r.itemId }, action: r.action as "added" | "published", cut, signs_off: cut === "open", by: r.by ?? SOMEONE, at: r.at });
    }
  }
  for (const s of shared) add(numberOf.get(s.versionId!)!, { via: "share", kind: s.kind as "email" | "link", signs_off: true, by: s.by ?? SOMEONE, at: s.at, revoked_at: s.revokedAt });
  for (const o of outside) add(numberOf.get(o.versionId)!, { via: "outside", id: o.id, sent_on: o.sentOn, note: o.note, signs_off: true, by: o.by ?? SOMEONE, at: dayStart(o.sentOn), recorded_at: o.recordedAt });
  for (const list of out.values()) list.sort((a, b) => b.at.getTime() - a.at.getTime());
  return out;
}

/** A recorded send's day as the instant it starts (UTC), for ordering it among the sends that carry a time. */
export const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** A sent entry as MCP answers it. */
export const sentJson = (s: Sent) =>
  s.via === "room"
    ? { ...s, at: s.at.toISOString() }
    : s.via === "share"
      ? { ...s, at: s.at.toISOString(), revoked_at: s.revoked_at?.toISOString() ?? null }
      : { ...s, at: s.at.toISOString(), recorded_at: s.recorded_at.toISOString() };
