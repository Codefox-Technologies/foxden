import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaignLinks, campaigns, journeys } from "@/lib/db/schema";
import { chosenFor, emitGrowthEvent } from "./emit";
import { contactsFor } from "./people";

async function sendOf(dbx: DbOrTx, campaignId: string) {
  const [row] = await dbx
    .select({ name: campaigns.name, journeyId: campaigns.journeyId, journeyName: journeys.name })
    .from(campaigns)
    .leftJoin(journeys, eq(journeys.id, campaigns.journeyId))
    .where(eq(campaigns.id, campaignId))
    .limit(1);
  if (!row) return null;
  return row.journeyId
    ? { subject: { campaign_id: null, journey_id: row.journeyId }, names: { campaign_name: null, journey_name: row.journeyName ?? null } }
    : { subject: { campaign_id: campaignId, journey_id: null }, names: { campaign_name: row.name, journey_name: null } };
}

export async function recipientReported(tx: DbOrTx, r: { campaignId: string; contactId: string; state: "bounced" | "complained"; hard: boolean; at: Date }): Promise<void> {
  if ((await chosenFor(tx, [r.state === "complained" ? "growth.email.complained" : "growth.email.bounced"])).length === 0) return;
  const send = await sendOf(tx, r.campaignId);
  if (!send) return;
  const contact = (await contactsFor(tx, [r.contactId])).get(r.contactId) ?? null;
  if (!contact) return;
  const ref = `rpt:${r.campaignId}:${r.contactId}:${r.state === "complained" ? "complained" : r.hard ? "hard" : "soft"}`;
  if (r.state === "complained") await emitGrowthEvent(tx, "growth.email.complained", { ref, contact, subject: send.subject, data: send.names, now: r.at });
  else await emitGrowthEvent(tx, "growth.email.bounced", { ref, contact, subject: send.subject, data: { hard: r.hard, ...send.names }, now: r.at });
}

/**
 * `email.clicked`: the first click on each link per person per campaign, never one marked as a likely mail scanner's,
 * and only for a campaign.
 */
export async function linkClicked(tx: DbOrTx, c: { campaignId: string; contactId: string; linkId: string; at: Date }): Promise<void> {
  if ((await chosenFor(tx, ["growth.email.clicked"])).length === 0) return;
  const [row] = await tx
    .select({ name: campaigns.name, destination: campaignLinks.destination })
    .from(campaignLinks)
    .innerJoin(campaigns, eq(campaigns.id, campaignLinks.campaignId))
    .where(and(eq(campaignLinks.id, c.linkId), eq(campaigns.id, c.campaignId), sql`${campaigns.journeyId} IS NULL`))
    .limit(1);
  if (!row) return;
  const contact = (await contactsFor(tx, [c.contactId])).get(c.contactId) ?? null;
  if (!contact) return;
  await emitGrowthEvent(tx, "growth.email.clicked", {
    ref: `clk:${c.campaignId}:${c.contactId}:${c.linkId}`,
    contact,
    subject: { campaign_id: c.campaignId, link_id: c.linkId },
    // The company's own link where it is a web address; a mail or phone link is named by its id alone.
    data: { campaign_name: row.name, url: /^https?:\/\//i.test(row.destination) ? row.destination.slice(0, 2000) : null },
    now: c.at,
  });
}
