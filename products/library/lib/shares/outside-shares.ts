import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import type { Db } from "@/lib/db/client";
import { audit, doorPeople, invitees, pages, rooms, shares, shareViews, spaces, users } from "@/lib/db/schema";
import { shutOutFromAdmin } from "@/lib/door/people";
import { newId } from "@/lib/ids";
import { liveShare } from "./share";

/**
 * A page or room in a private space is listed with no title and no address, since Admin's Owner may not
 * see that space; they can still stop it. No token, hash or email address is selected.
 */
export async function readOutsideShares(db: Db, limit: number, now = new Date()): Promise<OutsideSharesRead> {
  const total = sql<number>`count(*) over ()::int`;
  const hidden = sql<boolean>`${spaces.visibility} = 'private'`;
  const asDate = (value: string | null) => (value ? new Date(value) : null);
  const [links, open, door] = await Promise.all([
    db
      .select({
        id: shares.id, kind: shares.kind, pageId: shares.pageId, title: pages.title, hidden, by: users.name, since: shares.createdAt, until: shares.expiresAt, total,
        lastOpenedAt: sql<Date | null>`(select max(${shareViews.viewedAt}) from ${shareViews} where ${shareViews.shareId} = ${shares.id})`.mapWith(asDate),
      })
      .from(shares)
      .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
      .innerJoin(spaces, and(eq(spaces.organisationId, pages.organisationId), eq(spaces.id, pages.spaceId)))
      .leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
      .where(and(inArray(shares.kind, ["email", "link"]), liveShare(now)))
      .orderBy(desc(shares.createdAt), desc(shares.id))
      .limit(limit),
    db
      .select({
        id: rooms.id, name: rooms.name, hidden, by: users.name, publishedAt: rooms.publishedAt, createdAt: rooms.createdAt, until: rooms.expiresAt, anyone: sql<boolean>`coalesce(${rooms.openLink}, false) or ${rooms.selfInvite}`, total,
        people: sql<number>`(select count(*)::int from ${invitees} where ${invitees.roomId} = ${rooms.id} and ${invitees.revokedAt} is null)`,
        lastOpenedAt: sql<Date | null>`(select max(${invitees.lastSeenAt}) from ${invitees} where ${invitees.roomId} = ${rooms.id})`.mapWith(asDate),
      })
      .from(rooms)
      .innerJoin(spaces, and(eq(spaces.organisationId, rooms.organisationId), eq(spaces.id, rooms.spaceId)))
      .leftJoin(users, and(eq(users.organisationId, rooms.organisationId), eq(users.id, sql`coalesce(${rooms.publishedBy}, ${rooms.ownerId})`)))
      // `roomIsOut` (lib/rooms/rooms.ts), as a clause: not held, and published or from before publishing was a step.
      .where(and(isNull(rooms.deletedAt), isNull(spaces.deletedAt), sql`${rooms.held} is not true`, sql`(${rooms.publishedAt} is not null or ${rooms.opensOnPublish} is not true)`, or(isNull(rooms.expiresAt), gt(rooms.expiresAt, now))))
      .orderBy(desc(sql`coalesce(${rooms.publishedAt}, ${rooms.createdAt})`), desc(rooms.id))
      .limit(limit),
    db.select({ id: doorPeople.id, name: doorPeople.name, company: doorPeople.companyName, by: doorPeople.letInBy, since: doorPeople.letInAt, lastOpenedAt: doorPeople.lastInAt, total }).from(doorPeople).where(isNull(doorPeople.shutOutAt)).orderBy(desc(doorPeople.letInAt), desc(doorPeople.id)).limit(limit),
  ]);
  const entries: OutsideShare[] = [
    ...door.map((person): OutsideShare => ({
      id: person.id, kind: "client_door", title: `${person.name}, ${person.company}`.slice(0, 300), sharedBy: person.by, people: 1,
      since: person.since.toISOString(), until: null, lastOpenedAt: person.lastOpenedAt?.toISOString() ?? null, manage: null,
    })),
    ...open.map((room): OutsideShare => ({
      id: room.id, kind: "room", title: room.hidden ? null : room.name.slice(0, 300), sharedBy: room.by, people: room.anyone ? null : room.people,
      since: (room.publishedAt ?? room.createdAt).toISOString(), until: room.until?.toISOString() ?? null, lastOpenedAt: room.lastOpenedAt?.toISOString() ?? null,
      manage: room.hidden ? null : `/rooms/${room.id}`,
    })),
    ...links.map((share): OutsideShare => ({
      id: share.id, kind: "page_link", title: share.hidden ? null : share.title.slice(0, 300), sharedBy: share.by, people: share.kind === "email" ? 1 : null,
      since: share.since.toISOString(), until: share.until?.toISOString() ?? null, lastOpenedAt: share.lastOpenedAt?.toISOString() ?? null,
      manage: share.hidden ? null : `/p/${share.pageId}`,
    })),
  ];
  return { entries: entries.slice(0, limit), total: (open[0]?.total ?? 0) + (links[0]?.total ?? 0) + (door[0]?.total ?? 0) };
}

/**
 * With no actor when the Owner has no Library account in that organisation, which the activity log reads
 * as Admin's act.
 */
export async function stopOutsideShare(db: Db, stop: OutsideShareStop, now = new Date()): Promise<OutsideShareOutcome> {
  if (stop.kind === "client_door") return db.transaction(async (tx) => ((await shutOutFromAdmin(tx, stop.id, stop.by, now)) ? "stopped" : "already"));
  if (stop.kind !== "page_link" && stop.kind !== "room") return "refused";
  return db.transaction(async (tx) => {
    const record = async (organisationId: string, action: string, subjectKind: string, detail: Record<string, unknown>) => {
      const [actor] = await tx.select({ id: users.id }).from(users).where(and(eq(users.organisationId, organisationId), sql`lower(${users.email}) = ${stop.by.email}`, eq(users.kind, "person"))).limit(1);
      await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: actor?.id ?? null, action, subjectKind, subjectId: stop.id, detail: { ...detail, via: "codefox-admin" } });
    };
    if (stop.kind === "page_link") {
      const [done] = await tx
        .update(shares)
        .set({ revokedAt: now, revokedWhy: "revoked" })
        .where(and(eq(shares.id, stop.id), inArray(shares.kind, ["email", "link"]), isNull(shares.revokedAt)))
        .returning({ organisationId: shares.organisationId, pageId: shares.pageId });
      if (!done) return "already";
      await record(done.organisationId, "share.revoked", "share", { pageId: done.pageId });
      return "stopped";
    }
    const [done] = await tx
      .update(rooms)
      .set({ expiresAt: now, updatedAt: now })
      .where(and(eq(rooms.id, stop.id), isNull(rooms.deletedAt), or(isNull(rooms.expiresAt), gt(rooms.expiresAt, now))))
      .returning({ organisationId: rooms.organisationId });
    if (!done) return "already";
    await record(done.organisationId, "room.unpublished", "room", {});
    return "stopped";
  });
}
