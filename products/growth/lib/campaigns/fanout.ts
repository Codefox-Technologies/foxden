import { eq, sql } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { isEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { campaignRecipients, campaigns, type SkipReason, type SuppressionReason, type Variant } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { frozenAudienceWhere, WHY_LEFT_OUT } from "./campaigns";
import { refreshCounts } from "./counts";
import { tellManagers } from "./notify";
import { startScheduled } from "./release";
import { splitForTest } from "./subject-test";
import { otherKeys, readTest, versionOf } from "./versions";
import { metColumns } from "@/lib/design/conditions-server";
import { audienceHour, planSendHours } from "./send-hour";

/**
 * It reads the audience the campaign froze when it started, never the segment or the topic as they are now. Each page
 * is one transaction: the rows, the cursor (`fanout_after`) and the next page's job, so a worker that dies mid-page
 * leaves nothing of it. The rows are keyed (campaign, contact) with ON CONFLICT DO NOTHING, so nothing is ever
 * written twice.
 */
export const FANOUT_PAGE = 1000;

export async function runCampaignStart(db: Db, campaignId: string, now: Date = new Date()): Promise<void> {
  const [c] = await db.select({ state: campaigns.state, fanoutDone: campaigns.fanoutDone }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!c) return;
  if (c.state === "scheduled") {
    if ((await startScheduled(db, campaignId, now)) !== "started") return;
  } else if (c.fanoutDone || (c.state !== "sending" && c.state !== "paused")) {
    return;
  }
  await fanoutPage(db, campaignId);
}

export async function fanoutPage(db: Db, campaignId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).for("update").limit(1);
    if (!c || c.fanoutDone || !c.frozen || (c.state !== "sending" && c.state !== "paused")) return true;
    const where = frozenAudienceWhere(c.frozen);
    if ("error" in where) {
      // The frozen rules no longer compile (a field the rules named is gone): stop and say so, never guess.
      await tx.update(campaigns).set({ state: "paused", pausedAt: new Date(), pauseReason: "blocked", pauseDetail: where.error, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
      await writeAudit(tx, { actor: { type: "system" }, action: "campaign.paused", targetType: "campaign", targetId: c.id, meta: { reason: "blocked" } });
      await tellManagers(tx, c, "campaign.blocked");
      return true;
    }
    // Every version a row may be given: the split comes after, so each is decided now.
    const keys: Variant[] = ["a", ...(c.frozen.subjectTest ? otherKeys(readTest(c.frozen.subjectTest)!) : [])];
    const met = await metColumns(tx, keys.map((key) => ({ key, document: versionOf(c.frozen!, key).document })), new Date(c.frozen.at));
    const rows = (await tx.execute(sql`
      SELECT c.id, c.email, sup.reason AS suppression, ${WHY_LEFT_OUT} AS why${met.columns}
      FROM contacts c ${MAILABILITY_JOINS(c.frozen.topic.id)}
      WHERE ${where}${c.fanoutAfter ? sql` AND c.id > ${c.fanoutAfter}` : sql``}
      ORDER BY c.id
      LIMIT ${FANOUT_PAGE + 1}`)) as unknown as Array<{ id: string; email: string; suppression: SuppressionReason | null; why: SkipReason | null } & Record<string, unknown>>;
    const page = rows.slice(0, FANOUT_PAGE);
    const spread = c.frozen.sendHours;
    const hours = spread && page.length ? await planSendHours(tx, c.id, page.map((r) => r.id), new Date(c.frozen.at), spread.windowHours, await audienceHour(tx)) : null;
    if (page.length) {
      await tx
        .insert(campaignRecipients)
        .values(
          page.map((r) => {
            const why: SkipReason | null = r.why ?? (isEmail(r.email) ? null : "no_address");
            const plan = why ? undefined : hours?.get(r.id);
            return {
              ...(plan ? { sendAt: plan.sendAt, ownHour: plan.ownHour } : {}),
              campaignId: c.id,
              contactId: r.id,
              email: r.email,
              state: why ? ("skipped" as const) : ("queued" as const),
              skipReason: why,
              suppression: why === "suppressed" ? r.suppression : null,
              conditionsMet: why ? [] : met.read(r),
            };
          }),
        )
        .onConflictDoNothing();
    }
    const done = rows.length <= FANOUT_PAGE;
    const last = page.at(-1)?.id ?? c.fanoutAfter;
    await tx.update(campaigns).set({ fanoutAfter: last, fanoutDone: done }).where(eq(campaigns.id, c.id));
    if (!done) {
      await enqueueJob(tx, "campaign.start", { campaignId: c.id }, { idempotencyKey: `campaign.start:${c.id}:after:${last}` });
      return false;
    }
    // The test share is chosen now, with the audience whole and before anything is sent.
    if (c.frozen.subjectTest) await splitForTest(tx, c.id, c.frozen.subjectTest);
    await refreshCounts(tx, c.id);
    await enqueueJob(tx, "campaign.send_batch", { campaignId: c.id, chain: c.sendChain }, { idempotencyKey: `campaign.send:${c.id}:${c.sendChain}:first` });
    return true;
  });
}
