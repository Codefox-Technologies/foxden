import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema";
import { audienceSplit, viewCampaign, type AudienceSplit, type CampaignView } from "./campaigns";
import { onlyCampaigns } from "./only";

export interface WaitingCampaign {
  campaign: CampaignView;
  split: AudienceSplit | { error: string };
}

export async function listWaiting(dbx: DbOrTx, limit = 50): Promise<WaitingCampaign[]> {
  const ids = await dbx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.state, "waiting"), onlyCampaigns())).orderBy(asc(campaigns.askedAt), asc(campaigns.id)).limit(limit);
  const out: WaitingCampaign[] = [];
  for (const { id } of ids) {
    const campaign = await viewCampaign(dbx, id);
    if (campaign) out.push({ campaign, split: await audienceSplit(dbx, campaign) });
  }
  return out;
}
