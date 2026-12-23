import { and, eq, isNull, sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import type { Db } from "@/db/client";
import { partners, partnerSessions, partnerUsers, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { kindEarnsSql } from "@/modules/settings/option-lists";

/**
 * One entry per active partner whose people can sign in or hold an invitation that works, for Foxden
 * Admin's page. Counts and dates only: nobody's name or address.
 */
export async function readOutsideShares(db: Db, limit: number): Promise<OutsideSharesRead> {
  // The portal's own three gates (`modules/portal/auth`), which must match: the person is not switched off,
  // the partnership is active and its kind earns. An invited person counts while the invitation works.
  const rows = await db.execute<{ id: string; name: string; people: number; since: Date; last: Date | null; total: number }>(sql`
    SELECT ${partners.id} AS id, ${partners.name} AS name, count(*)::int AS people, min(${partnerUsers.createdAt}) AS since,
           max(${partnerUsers.lastLoginAt}) AS last, count(*) OVER ()::int AS total
      FROM ${partnerUsers}
      JOIN ${partners} ON ${partners.id} = ${partnerUsers.partnerId}
     WHERE ${partnerUsers.disabledAt} IS NULL
       AND (${partnerUsers.passwordHash} IS NOT NULL OR (${partnerUsers.inviteTokenHash} IS NOT NULL AND ${partnerUsers.inviteExpiresAt} > now()))
       AND ${partners.status} = 'active'
       AND ${kindEarnsSql(partners.kind)}
     GROUP BY ${partners.id}, ${partners.name}
     ORDER BY min(${partnerUsers.createdAt}) DESC, ${partners.id}
     LIMIT ${limit}`);
  const list = [...rows];
  const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
  const entries: OutsideShare[] = list.map((row) => ({
    id: row.id,
    kind: "partner_access",
    title: row.name.slice(0, 300),
    sharedBy: null,
    people: row.people,
    since: iso(row.since),
    until: null,
    lastOpenedAt: iso(row.last),
    manage: `/partners/${row.id}`,
  }));
  return { entries, total: list[0]?.total ?? 0 };
}

/**
 * Every person of that partner who could sign in is switched off and signed out at once
 * (`setPortalAccountDisabled`), audited as the Owner's Fennec account when they have one. The partnership,
 * its referrals and its commission are untouched.
 */
export async function stopOutsideShare(db: Db, stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  if (stop.kind !== "partner_access") return "refused";
  return db.transaction(async (tx) => {
    const disabledAt = new Date();
    const off = await tx
      .update(partnerUsers)
      .set({ disabledAt, updatedAt: disabledAt })
      .where(and(eq(partnerUsers.partnerId, stop.id), isNull(partnerUsers.disabledAt)))
      .returning({ id: partnerUsers.id });
    if (!off.length) return "already";
    const [actor] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${stop.by.email}`).limit(1);
    for (const { id } of off) {
      await tx.delete(partnerSessions).where(eq(partnerSessions.partnerUserId, id));
      await writeAudit(tx, { actorUserId: actor?.id ?? null, action: "portal.access_revoked", entityType: "partner_user", entityId: id, before: { disabledAt: null }, after: { disabledAt, via: "codefox-admin" } });
    }
    return "stopped";
  });
}
