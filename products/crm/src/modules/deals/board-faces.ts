import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, companies, contacts, pipelineStages } from "@/db/schema";
import { companyLogo } from "@/modules/brand-kit/logo";
import { personAvatar } from "@/modules/contacts/avatar";

/**
 * What the Opportunities list draws beside the rows `listBoardDeals` returns:
 * each company's logo, each contact's photo, and the stage a lost deal was in
 * when it was lost. Read apart from the board query so `list_deals` over MCP
 * and the CSV export, which share that query, do not carry logo images.
 */
export async function boardFaces(
  db: DbOrTx,
  rows: ReadonlyArray<{ id: string; companyId: string | null; contactId: string; status: string }>,
): Promise<{ logos: Map<string, string>; photos: Map<string, string>; lostFrom: Map<string, string> }> {
  const companyIds = [...new Set(rows.flatMap((r) => (r.companyId ? [r.companyId] : [])))];
  const contactIds = [...new Set(rows.map((r) => r.contactId))];
  const lostIds = rows.filter((r) => r.status === "lost").map((r) => r.id);
  const [kits, people, losses] = await Promise.all([
    companyIds.length
      ? db.select({ id: companies.id, kit: companies.brandKit }).from(companies).where(inArray(companies.id, companyIds))
      : [],
    contactIds.length
      ? db
          .select({ id: contacts.id, photo: contacts.avatarUrl, email: contacts.email })
          .from(contacts)
          .where(inArray(contacts.id, contactIds))
      : [],
    // The latest move into a lost stage, as Overview's "Where deals were lost"
    // reads it: the stage the deal left is the one it was lost at.
    lostIds.length
      ? db
          .selectDistinctOn([auditEvents.entityId], { id: auditEvents.entityId, stage: pipelineStages.name })
          .from(auditEvents)
          .innerJoin(pipelineStages, eq(pipelineStages.id, sql`${auditEvents.before}->>'stageId'`))
          .where(
            and(
              eq(auditEvents.entityType, "deal"),
              eq(auditEvents.action, "deal.stage_changed"),
              sql`${auditEvents.after}->>'status' = 'lost'`,
              inArray(auditEvents.entityId, lostIds),
            ),
          )
          .orderBy(auditEvents.entityId, desc(auditEvents.createdAt), desc(auditEvents.id))
      : [],
  ]);
  const logos = new Map<string, string>();
  for (const row of kits) {
    const logo = companyLogo(row.kit);
    if (logo) logos.set(row.id, logo);
  }
  const photos = new Map<string, string>();
  for (const row of people) {
    const photo = personAvatar(row.photo, row.email);
    if (photo) photos.set(row.id, photo);
  }
  return { logos, photos, lostFrom: new Map(losses.map((row) => [row.id, row.stage])) };
}
