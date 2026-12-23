import type { CampaignState } from "@/lib/db/schema";
import { stateChip } from "@/lib/campaigns/words";
import { waitingWords } from "@/lib/outward/words";
import { StateMark, type GrowthState } from "@/components/moments/StateMark";

const MARK: Record<CampaignState, GrowthState> = { draft: "draft", waiting: "waiting", scheduled: "scheduled", sending: "sending", paused: "paused", sent: "sent", cancelled: "cancelled" };

/** `decide`: the viewer releases it, so a waiting one says "Waiting for you". */
export function CampaignMark({ campaign, decide = false }: { campaign: Parameters<typeof stateChip>[0]; decide?: boolean }) {
  return <StateMark state={MARK[campaign.state]} label={campaign.state === "waiting" && decide ? waitingWords(true) : stateChip(campaign).label} />;
}
