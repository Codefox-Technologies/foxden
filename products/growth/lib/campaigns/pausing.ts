import { and, eq } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { campaigns, journeys, type PauseReason } from "@/lib/db/schema";
import type { CampaignRow } from "./campaigns";
import { evaluateJourneySelfPause, pauseJourneyForCarrier } from "@/lib/journeys/selfpause";
import { watchedRates } from "./counts";
import { overThreshold, sendingLimits } from "./limits";
import { tellManagers, type CampaignEvent } from "./notify";

/**
 * A paused campaign sends nothing until a person who can manage Growth resumes it. A journey's email (a carrier)
 * pauses its journey and every other email of it, and its self-pause reads them together.
 */

const EVENT: Partial<Record<PauseReason, CampaignEvent>> = {
  bounces: "campaign.paused_bounces",
  complaints: "campaign.paused_complaints",
  provider: "campaign.paused_provider",
  domain: "campaign.paused_domain",
  mail_off: "campaign.paused_mail_off",
};

/** Pause a sending campaign now. Answers the row it paused, or null when it was not sending. */
export async function pauseCampaign(db: Db, id: string, input: { reason: PauseReason; detail?: string | null; by?: User }, now: Date = new Date()): Promise<CampaignRow | null> {
  return db.transaction(async (tx) => {
    // A carrier's journey is locked before the carrier: the one order every path takes.
    const [c] = await tx.select({ journeyId: campaigns.journeyId }).from(campaigns).where(eq(campaigns.id, id)).limit(1);
    if (c?.journeyId) await tx.select({ id: journeys.id }).from(journeys).where(eq(journeys.id, c.journeyId)).for("update");
    const [row] = await tx
      .update(campaigns)
      .set({ state: "paused", pausedAt: now, pauseReason: input.reason, pauseDetail: input.detail ?? null, pausedBy: input.by?.id ?? null, waitingUntil: null, updatedAt: now })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, "sending")))
      .returning();
    if (!row) return null;
    if (row.journeyId) {
      await pauseJourneyForCarrier(tx, row.journeyId, input.reason, input.detail ?? null, now);
      return row;
    }
    await writeAudit(tx, { actor: input.by ? { type: "user", id: input.by.id } : { type: "system" }, action: "campaign.paused", targetType: "campaign", targetId: id, meta: { reason: input.reason } });
    const event = EVENT[input.reason];
    if (event) await tellManagers(tx, row, event);
    return row;
  });
}

export async function evaluateSelfPause(db: Db, id: string, now: Date = new Date()): Promise<PauseReason | null> {
  const [c] = await db.select({ state: campaigns.state, watchFrom: campaigns.watchFrom, journeyId: campaigns.journeyId }).from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (c?.journeyId) return evaluateJourneySelfPause(db, c.journeyId, now);
  if (!c || c.state !== "sending" || !c.watchFrom) return null;
  const rates = await watchedRates(db, id, c.watchFrom);
  const reason: PauseReason | null = overThreshold(rates, await sendingLimits(db));
  if (!reason) return null;
  const share = reason === "bounces" ? rates.hardBounces : rates.complaints;
  const paused = await pauseCampaign(db, id, { reason, detail: `${share} of ${rates.handed}` }, now);
  return paused ? reason : null;
}
