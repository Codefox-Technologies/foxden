import { and, eq, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { watchedRatesWhere } from "@/lib/campaigns/counts";
import { overThreshold, sendingLimits } from "@/lib/campaigns/limits";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaigns, journeys, type JourneyPauseReason } from "@/lib/db/schema";
import { tellPaused } from "./notify";

/**
 * A journey stops by itself over all its emails together: when the send pauses one of its carriers, or when hard
 * bounces or complaints pass the instance's settings. The campaigns' `pausing.ts` calls this, so it imports nothing
 * that imports that.
 */

/** A journey never ends: its self-pause reads at most this far back, so a bad week is not diluted by months of good. */
export const WATCH_DAYS = 30;

/** In the caller's transaction. A journey already paused or archived changes nothing. */
export async function pauseJourneyForCarrier(tx: DbOrTx, journeyId: string, reason: JourneyPauseReason, detail: string | null, now: Date = new Date()): Promise<boolean> {
  const [j] = await tx
    .update(journeys)
    .set({ state: "paused", pauseReason: reason, pauseDetail: detail, pausedAt: now, pausedBy: null, updatedAt: now })
    .where(and(eq(journeys.id, journeyId), eq(journeys.state, "live")))
    .returning({ id: journeys.id, name: journeys.name });
  await tx
    .update(campaigns)
    .set({ state: "paused", pausedAt: now, pauseReason: reason, pauseDetail: detail, waitingUntil: null, updatedAt: now })
    .where(and(eq(campaigns.journeyId, journeyId), eq(campaigns.state, "sending")));
  if (!j) return false;
  await writeAudit(tx, { actor: { type: "system" }, action: "journey.paused", targetType: "journey", targetId: journeyId, meta: { reason } });
  await tellPaused(tx, j, reason, detail);
  return true;
}

export async function evaluateJourneySelfPause(db: Db, journeyId: string, now: Date = new Date()): Promise<"bounces" | "complaints" | null> {
  const [j] = await db.select({ state: journeys.state, watchFrom: journeys.watchFrom, startedAt: journeys.startedAt }).from(journeys).where(eq(journeys.id, journeyId)).limit(1);
  if (!j || j.state !== "live") return null;
  const window = now.getTime() - WATCH_DAYS * 86_400_000;
  const from = new Date(Math.max(window, (j.watchFrom ?? j.startedAt ?? now).getTime()));
  const rates = await watchedRatesWhere(db, sql`campaign_id IN (SELECT c.id FROM campaigns c WHERE c.journey_id = ${journeyId})`, from);
  const reason = overThreshold(rates, await sendingLimits(db));
  if (!reason) return null;
  const share = reason === "bounces" ? rates.hardBounces : rates.complaints;
  const paused = await db.transaction((tx) => pauseJourneyForCarrier(tx, journeyId, reason, `${share} of ${rates.handed}`, now));
  return paused ? reason : null;
}
