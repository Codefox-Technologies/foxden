import { createHash } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAudienceHeld, adAudiences, contacts, type AdAccountPlatform, type ReleasedAudience } from "@/lib/db/schema";
import { releasedScope } from "./audiences";
import { sameSent, sentFor } from "./hash";
import { ADS_JOINS, adsWhyNot, type AdPlatformKind, liveReach } from "./permission";
import { START_REFUSE } from "./words";

/**
 * People a tool changed: a contact whose latest change was a tool's (`contacts.changed_by_tool`) and who newly
 * matches a live audience's released rules is held, not sent, until a person who can manage Growth lets them in,
 * whatever the hold switch says. The person who released the audience let in everyone matching then
 * (`letInAtRelease`). A let-in row goes when its contact stops matching, so a tool that brings them back later is
 * held again.
 * A person already in the audience is held too when a tool changed what a destination would be sent for them. What
 * was sent goes at the next sync (a removal is never held) and the new details wait. That reads
 * `contacts.details_by_tool_at`, not `changed_by_tool`: a person's unrelated act (a bulk tag, a sign-up) never lets a
 * tool's address go unseen; only a person's edit of those same fields clears it.
 */

export async function allowedByRelease(dbx: DbOrTx, r: ReleasedAudience, platforms: readonly AdPlatformKind[]) {
  const scope = releasedScope(r);
  if ("error" in scope) return scope;
  // A stricter rule than the one released applies at once; a wider one waits for a release.
  const reach = await liveReach(dbx, r);
  const any = platforms.length ? sql.join(platforms.map((p) => sql`(${adsWhyNot(reach, p)}) IS NULL`), sql` OR `) : sql`false`;
  return sql`(${scope}) AND (${any})`;
}

export async function refreshHeld(dbx: DbOrTx, audienceId: string, platforms: readonly AdPlatformKind[], now: Date = new Date()): Promise<number> {
  const [a] = await dbx.select().from(adAudiences).where(eq(adAudiences.id, audienceId)).limit(1);
  if (!a?.released || (a.state !== "live" && a.state !== "paused")) return 0;
  const allowed = await allowedByRelease(dbx, a.released, platforms);
  if ("error" in allowed) return 0;
  const changed = await changedByTool(dbx, audienceId, a.released);
  const inList = sql`EXISTS (SELECT 1 FROM ad_audience_people p WHERE p.audience_id = ${audienceId} AND p.contact_id = c.id)`;
  const candidate = sql`${allowed} AND ((c.changed_by_tool AND NOT ${inList})${changed.length ? sql` OR c.id IN ${changed}` : sql``})`;
  // In contact order, as a release's let-in writes them: a sync and a release can run at once, and two writers of the
  // same keys in different orders deadlock.
  await dbx.execute(sql`
    INSERT INTO ad_audience_held (audience_id, contact_id, held_at)
    SELECT ${audienceId}, c.id, ${now.toISOString()}::timestamptz FROM contacts c ${ADS_JOINS} WHERE ${candidate}
    ORDER BY c.id
    ON CONFLICT DO NOTHING`);
  // Let in before a tool's later change: held again. In a list, `changedByTool` found the change after the let-in; let in
  // and not yet sent (in no list), a tool's write of the details after the let-in is enough.
  await dbx.execute(sql`
    UPDATE ad_audience_held h SET let_in_at = NULL, let_in_by = NULL, held_at = ${now.toISOString()}::timestamptz
    WHERE h.audience_id = ${audienceId} AND h.let_in_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM contacts c ${ADS_JOINS} WHERE c.id = h.contact_id AND ${allowed}
        AND (${changed.length ? sql`c.id IN ${changed}` : sql`false`} OR (c.details_by_tool_at > h.let_in_at AND NOT ${inList})))`);
  // Held, and no longer a tool's change that matches: let go (a person's own edit, a no, leaving the segment). Being in
  // a list does not let anyone go: a person held for a tool's change is still in another destination's list until its
  // own sync takes them out. Let in, and no longer matching at all: forgotten, so a tool that brings them back later is
  // held again.
  await dbx.execute(sql`
    DELETE FROM ad_audience_held h WHERE h.audience_id = ${audienceId} AND (
      (h.let_in_at IS NULL AND NOT EXISTS (SELECT 1 FROM contacts c ${ADS_JOINS} WHERE c.id = h.contact_id AND ${allowed} AND (c.changed_by_tool OR c.details_by_tool_at IS NOT NULL)))
      OR (h.let_in_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contacts c ${ADS_JOINS} WHERE c.id = h.contact_id AND ${allowed})))`);
  return heldCount(dbx, audienceId);
}

/**
 * What a destination would be sent for them now differs from what it was sent, and no person let them in after the
 * change.
 */
async function changedByTool(dbx: DbOrTx, audienceId: string, r: ReleasedAudience): Promise<string[]> {
  if (r.kind !== "people") return [];
  const rows = (await dbx.execute(sql`
    SELECT p.contact_id, p.sent, acc.platform, c.normalized_email AS email, c.first_name, c.last_name, c.details_by_tool_at, h.let_in_at
    FROM ad_audience_people p
    JOIN contacts c ON c.id = p.contact_id
    JOIN ad_accounts acc ON acc.id = p.account_id
    LEFT JOIN ad_audience_held h ON h.audience_id = p.audience_id AND h.contact_id = p.contact_id
    WHERE p.audience_id = ${audienceId} AND c.details_by_tool_at IS NOT NULL AND NOT p.removing`)) as unknown as Array<{
    contact_id: string;
    sent: Record<string, string>;
    platform: AdAccountPlatform;
    email: string;
    first_name: string | null;
    last_name: string | null;
    details_by_tool_at: string | Date;
    let_in_at: string | Date | null;
  }>;
  const out = new Set<string>();
  for (const row of rows) {
    if (row.let_in_at && new Date(row.let_in_at) >= new Date(row.details_by_tool_at)) continue;
    if (!sameSent(row.sent, sentFor(row.platform, r.sendNames, row))) out.add(row.contact_id);
  }
  return [...out].sort();
}

/** In the release's transaction. Anyone already held stays held: their own Let them in is still a person's. */
export async function letInAtRelease(tx: DbOrTx, audienceId: string, r: ReleasedAudience, platforms: readonly AdPlatformKind[], by: string, now: Date): Promise<void> {
  const allowed = await allowedByRelease(tx, r, platforms);
  if ("error" in allowed) return;
  await tx.execute(sql`
    INSERT INTO ad_audience_held (audience_id, contact_id, held_at, let_in_at, let_in_by)
    SELECT ${audienceId}, c.id, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, ${by} FROM contacts c ${ADS_JOINS}
    WHERE ${allowed} AND c.changed_by_tool
    ORDER BY c.id
    ON CONFLICT DO NOTHING`);
}

export async function heldCount(dbx: DbOrTx, audienceId: string): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM ad_audience_held WHERE audience_id = ${audienceId} AND let_in_at IS NULL`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

/**
 * A digest of who the held people are, the longest held first, and of when a tool last wrote each one's details, so a
 * tool's change after the look makes it stale.
 */
export interface HeldLook {
  count: number;
  digest: string;
}

const digestOf = (rows: ReadonlyArray<{ contactId: string; details: Date | null }>): string =>
  createHash("sha256")
    .update(rows.map((r) => `${r.contactId}:${r.details?.toISOString() ?? ""}`).join(","))
    .digest("base64url")
    .slice(0, 22);

export async function heldLook(dbx: DbOrTx, audienceId: string): Promise<HeldLook> {
  const rows = await dbx
    .select({ contactId: adAudienceHeld.contactId, details: contacts.detailsByToolAt })
    .from(adAudienceHeld)
    .innerJoin(contacts, eq(contacts.id, adAudienceHeld.contactId))
    .where(and(eq(adAudienceHeld.audienceId, audienceId), isNull(adAudienceHeld.letInAt)))
    .orderBy(asc(adAudienceHeld.heldAt), asc(adAudienceHeld.contactId));
  return { count: rows.length, digest: digestOf(rows) };
}

/**
 * Exactly the people counted when they looked, bound to who they were (`heldLook`): if one went and another was held
 * in their place, nothing is let in and they look again.
 */
export async function letInHeld(db: Db, by: User, audienceId: string, look: unknown, now: Date = new Date()): Promise<Refused | { letIn: number; stillHeld: number }> {
  if (by.kind === "agent" || !canManage(by)) return { error: START_REFUSE.letIn };
  const seen = (look ?? {}) as { count?: unknown; digest?: unknown };
  const n = Number(seen.count);
  if (!Number.isInteger(n) || n < 1) return { error: START_REFUSE.noneHeld };
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ contactId: adAudienceHeld.contactId, details: contacts.detailsByToolAt })
      .from(adAudienceHeld)
      .innerJoin(contacts, eq(contacts.id, adAudienceHeld.contactId))
      .where(and(eq(adAudienceHeld.audienceId, audienceId), isNull(adAudienceHeld.letInAt)))
      .orderBy(asc(adAudienceHeld.heldAt), asc(adAudienceHeld.contactId))
      .limit(n)
      .for("update", { of: adAudienceHeld });
    if (!rows.length) return { error: START_REFUSE.noneHeld };
    if (rows.length !== n || digestOf(rows) !== seen.digest) return { error: START_REFUSE.heldChanged };
    for (const r of rows) await tx.update(adAudienceHeld).set({ letInAt: now, letInBy: by.id }).where(and(eq(adAudienceHeld.audienceId, audienceId), eq(adAudienceHeld.contactId, r.contactId)));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.people_let_in", targetType: "ad_audience", targetId: audienceId, meta: { count: rows.length } });
    return { letIn: rows.length, stillHeld: await heldCount(tx, audienceId) };
  });
}
