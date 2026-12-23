import type { DbOrTx } from "@/lib/db/client";
import { tell } from "@/lib/notifications/service";
import { managerIds } from "@/lib/notifications/tell";

export type CampaignEvent =
  | "campaign.paused_bounces"
  | "campaign.paused_complaints"
  | "campaign.paused_provider"
  | "campaign.paused_domain"
  | "campaign.paused_mail_off"
  | "campaign.blocked"
  | "campaign.test_ready"
  | "campaign.sent"
  | "campaign.waiting"
  | "campaign.approved"
  | "campaign.sent_back";

const about = (campaign: { id: string; name: string }) => ({ id: campaign.id, name: campaign.name, href: `/campaigns/${campaign.id}` });

export async function tellManagers(tx: DbOrTx, campaign: { id: string; name: string }, event: CampaignEvent): Promise<void> {
  await tell(tx, await managerIds(tx), event, about(campaign));
}

export async function tellPerson(tx: DbOrTx, userId: string | null, campaign: { id: string; name: string }, event: CampaignEvent): Promise<void> {
  await tell(tx, [userId], event, about(campaign));
}
