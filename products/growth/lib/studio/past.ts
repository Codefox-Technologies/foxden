import { and, desc, eq } from "drizzle-orm";
import { onlyCampaigns } from "@/lib/campaigns/only";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema";
import { emailText } from "./text";

/** Each as it went (its frozen design and subject). Only campaigns a person made. */
export async function sentCampaigns(dbx: DbOrTx, limit = 10): Promise<Array<{ id: string; name: string; subject: string; finishedAt: Date | null; text: string; topicId: string | null }>> {
  const rows = await dbx
    .select({ id: campaigns.id, name: campaigns.name, subject: campaigns.subject, document: campaigns.document, frozen: campaigns.frozen, finishedAt: campaigns.finishedAt, topicId: campaigns.topicId })
    .from(campaigns)
    .where(and(eq(campaigns.state, "sent"), onlyCampaigns()))
    .orderBy(desc(campaigns.finishedAt))
    .limit(limit);
  return rows.map((r) => {
    const document = r.frozen?.document ?? r.document;
    return { id: r.id, name: r.name, subject: r.frozen?.subject ?? r.subject, finishedAt: r.finishedAt, topicId: r.topicId, text: emailText(document) };
  });
}
