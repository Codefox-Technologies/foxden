import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaignNames } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { cleanTag } from "./collect";
import { TAG_REFUSE } from "./words";

/**
 * One list, so the tags a person, a tool, the email redirect and the composer write stay one campaign. Archiving
 * keeps the name's tag on what already used it.
 */

export type CampaignNameRow = typeof campaignNames.$inferSelect;

export function slugOf(raw: unknown): string | null {
  const s = cleanTag(typeof raw === "string" ? raw : "");
  return s && s !== "direct" ? s : null;
}

export async function listCampaignNames(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<CampaignNameRow[]> {
  return dbx.select().from(campaignNames).where(opts.archived ? undefined : isNull(campaignNames.archivedAt)).orderBy(asc(campaignNames.slug));
}

export async function addCampaignName(db: Db, by: User, input: { slug?: unknown; label?: unknown }): Promise<Refused | CampaignNameRow> {
  if (!canManage(by)) return { error: TAG_REFUSE.manage };
  const label = typeof input.label === "string" && input.label.trim() ? input.label.trim().slice(0, 80) : null;
  const slug = slugOf(input.slug ?? label);
  if (!slug) return { error: TAG_REFUSE.slug };
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(campaignNames).values({ id: newId("cpn"), slug, label: label ?? slug, createdBy: by.id }).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign_name.added", targetType: "campaign_name", targetId: row!.id });
      await enqueueJob(tx, "paid.spend_costs", {}, { idempotencyKey: `paid.spend_costs:name:${row!.id}` });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: TAG_REFUSE.taken(slug) };
    throw err;
  }
}

export async function archiveCampaignName(db: Db, by: User, id: string): Promise<Refused | CampaignNameRow> {
  if (!canManage(by)) return { error: TAG_REFUSE.manage };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(campaignNames).where(eq(campaignNames.id, id)).for("update").limit(1);
    if (!row) return { error: TAG_REFUSE.notFound(id) };
    if (row.archivedAt) return row;
    const [saved] = await tx.update(campaignNames).set({ archivedAt: new Date() }).where(and(eq(campaignNames.id, id))).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign_name.archived", targetType: "campaign_name", targetId: id });
    return saved!;
  });
}
