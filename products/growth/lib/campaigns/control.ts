import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { enqueueJob } from "@/lib/jobs/service";
import { UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { BACK_TO_DRAFT, frozenAudienceWhere, getCampaign, senderDomainStatus, type CampaignRow } from "./campaigns";
import { countsOf, refreshCounts } from "./counts";
import { pauseCampaign } from "./pausing";
import { beginPaused } from "./release";
import { CAMPAIGN_REFUSE, HOLD_REFUSE } from "./words";
import { carrierRefusal } from "@/lib/journeys/carrier-refusal";
import type { Tx } from "@/lib/db/client";

/**
 * Stopping is never held, and Pause is for anyone who can use Growth. Resuming is mail going out again, so while the
 * hold is on a tool's resume is refused. Nothing already handed to the mail service can be called back.
 */

export async function pauseByPerson(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { campaign: CampaignRow; changed: boolean }> {
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  if (campaign.state === "paused") return { campaign, changed: false };
  if (campaign.state !== "sending") return { error: campaign.state === "scheduled" ? "It has not started yet: cancel it, or let it start and then pause it." : "Only an email that is sending can be paused." };
  const paused = await pauseCampaign(db, id, { reason: "person", by }, now);
  return paused ? { campaign: paused, changed: true } : { error: "It stopped sending a moment ago. Look at it again." };
}

/**
 * What paused it must be put right first. A campaign that paused itself on bounces or complaints is watched afresh
 * from now. One that could not start at its time is checked in full and frozen now.
 */
export async function resumeCampaign(db: Db, by: User, id: string, via: Via, now: Date = new Date()): Promise<Refused | CampaignRow> {
  if (!canManage(by)) return { error: CAMPAIGN_REFUSE.control };
  if (await mustAsk(db, by, via)) return { error: HOLD_REFUSE.resume };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  if (campaign.state !== "paused") return { error: campaign.state === "sending" ? "It is sending already." : "Only a paused email can be resumed." };
  if (!campaign.frozen) return beginPaused(db, by, campaign, now);
  // Its audience is still being read, and its frozen rules no longer read: going on would pause it again every minute.
  if (!campaign.fanoutDone) {
    const where = frozenAudienceWhere(campaign.frozen);
    if ("error" in where) return { error: `${where.error} It cannot go on as it was released: cancel it, then duplicate it and choose its audience again.` };
  }
  if (!(await mailConfigured())) return { error: MAIL_OFF };
  const counts = countsOf(campaign.counts);
  if (counts.total - counts.skipped > UNCHECKED_RECIPIENTS) {
    // Every version's sender's domain, as the send's domain watch reads them.
    for (const sender of [campaign.frozen.sender, ...(campaign.frozen.versions ?? []).map((v) => v.sender)]) {
      const domain = await senderDomainStatus(db, sender.domainId);
      if (!domain || domain.removed || domain.status !== "passing") {
        return { error: `${sender.domain} does not pass its checks, so it may carry mail to at most ${UNCHECKED_RECIPIENTS} people. Fix its records on Settings, Sending and check it again, then resume.` };
      }
    }
  }
  const fresh = campaign.pauseReason === "bounces" || campaign.pauseReason === "complaints";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({
        state: "sending",
        pausedAt: null,
        pauseReason: null,
        pauseDetail: null,
        pausedBy: null,
        sendChain: sql`${campaigns.sendChain} + 1`,
        ...(fresh ? { watchFrom: now } : {}),
        updatedAt: now,
      })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, "paused")))
      .returning();
    if (!row) return { error: "It changed a moment ago. Look at it again." };
    // The fan-out goes on by itself; once it is done, a new chain of send jobs (an older chain's job stops).
    if (row.fanoutDone) await enqueueJob(tx, "campaign.send_batch", { campaignId: id, chain: row.sendChain }, { idempotencyKey: `campaign.send:${id}:${row.sendChain}:first` });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.resumed", targetType: "campaign", targetId: id });
    return row;
  });
}

/** What the release recorded is dropped, and its time's job finds a draft and does nothing. */
export async function unscheduleCampaign(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | CampaignRow> {
  if (!canManage(by)) return { error: CAMPAIGN_REFUSE.control };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ ...BACK_TO_DRAFT, scheduledAt: null, releasedBy: null, releasedByAgent: false, releasedTranslations: null, approvedBy: null, approvedAt: null, fennecWaitSince: null, fennecWaitReason: null, updatedAt: now })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, "scheduled")))
      .returning();
    if (!row) return { error: "Only a scheduled email can go back to draft. Look at it again." };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: id, meta: { why: "unscheduled" } });
    return row;
  });
}

/** What the mail service already took stays sent. */
export async function cancelCampaign(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { campaign: CampaignRow; notSent: number }> {
  if (!canManage(by)) return { error: CAMPAIGN_REFUSE.control };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  if (campaign.state === "draft") return { error: "A draft has not been sent: there is nothing to cancel." };
  if (campaign.state === "waiting") return { error: "It is waiting for a person and nothing has gone: send it back to draft on its page instead." };
  if (campaign.state === "sent" || campaign.state === "cancelled") return { error: `It is ${campaign.state === "sent" ? "sent" : "cancelled"} already. Nothing that went can be called back.` };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ state: "cancelled", finishedAt: now, waitingUntil: null, updatedAt: now })
      .where(and(eq(campaigns.id, id), inArray(campaigns.state, ["scheduled", "sending", "paused"])))
      .returning();
    if (!row) return { error: "It changed a moment ago. Look at it again." };
    const skipped = await cancelRows(tx, id, now);
    await refreshCounts(tx, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.cancelled", targetType: "campaign", targetId: id, meta: { count: skipped.length } });
    return { campaign: row, notSent: skipped.length };
  });
}

/** One a worker is handing over now settles itself. In the caller's transaction. */
export async function cancelRows(tx: Tx, campaignId: string, now: Date): Promise<unknown[]> {
  return (await tx.execute(sql`
    UPDATE campaign_recipients SET state = 'skipped', skip_reason = 'cancelled', next_attempt_at = NULL, updated_at = ${now.toISOString()}
    WHERE campaign_id = ${campaignId} AND state = 'queued'
    RETURNING contact_id`)) as unknown as unknown[];
}
