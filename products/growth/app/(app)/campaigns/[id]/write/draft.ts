import { notFound, redirect } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { viewCampaign, type CampaignView } from "@/lib/campaigns/campaigns";
import { getDb } from "@/lib/db/client";

export async function draftFor(id: string): Promise<{ user: User; campaign: CampaignView }> {
  const user = await requirePageUser();
  const campaign = await viewCampaign(getDb(), id);
  if (!campaign) notFound();
  if (campaign.state !== "draft") redirect(`/campaigns/${id}`);
  return { user, campaign };
}
