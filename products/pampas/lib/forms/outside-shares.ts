import { and, desc, eq, sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import { writeAudit } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { forms, formVersions, users } from "@/lib/db/schema";

export async function readOutsideShares(limit: number): Promise<OutsideSharesRead> {
  const closeAt = sql<string | null>`${formVersions.definition} #>> '{settings,closing,closeAt}'`;
  const rows = await db
    .select({ id: forms.id, name: forms.name, by: users.name, since: formVersions.publishedAt, closeAt, total: sql<number>`count(*) over ()::int` })
    .from(forms)
    .innerJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .leftJoin(users, eq(users.id, forms.createdBy))
    .where(and(eq(forms.status, "published"), sql`${formVersions.withdrawnAt} is null`, sql`(${closeAt} is null or (${closeAt})::timestamptz > now())`))
    .orderBy(desc(formVersions.publishedAt), desc(forms.id))
    .limit(limit);
  const entries: OutsideShare[] = rows.map((row) => ({
    id: row.id,
    kind: "public_form",
    title: row.name.slice(0, 300),
    sharedBy: row.by,
    people: null,
    since: row.since.toISOString(),
    until: row.closeAt ? new Date(row.closeAt).toISOString() : null,
    manage: `/forms/${row.id}/share`,
  }));
  return { entries, total: rows[0]?.total ?? 0 };
}

export async function stopOutsideShare(stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  if (stop.kind !== "public_form") return "refused";
  return db.transaction(async (tx) => {
    const closed = await tx.update(forms).set({ status: "closed", updatedAt: new Date() }).where(and(eq(forms.id, stop.id), eq(forms.status, "published"))).returning({ versionId: forms.publishedVersionId });
    if (!closed.length) return "already";
    const [actor] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${stop.by.email}`).limit(1);
    await writeAudit(tx, { actor: actor ? { type: "user", id: actor.id } : { type: "system" }, action: "form.unpublish", targetType: "form", targetId: stop.id, meta: { versionId: closed[0]!.versionId, via: "codefox-admin" } });
    return "stopped";
  });
}
