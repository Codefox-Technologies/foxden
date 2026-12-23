import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  GROWTH_TIMELINE_MAX_EVENTS,
  type GrowthCampaignEvent,
  type GrowthUnsubscribeReason,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";
import { askFennec, tellFennec, type FennecTrouble } from "./client";
import { contactAllowEmail, contactRefuseEmail } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { linked, linkState } from "./state";
import { reportAnswers } from "@/lib/feedback/fennec";
import { reportDownloads } from "@/lib/guides/fennec";

/**
 * Each is tried again until Fennec takes it, and marked once taken; Fennec writes each event once (per
 * campaign, contact and kind).
 * Only what means "stop all mail to this address" crosses (CROSSES_TO_FENNEC): a topic left on its own
 * is Growth's alone, and an import never writes to Fennec. Unsubscribes, complaints and bounces go
 * whenever they happened; the timeline only has what was sent after the link was first on.
 * An unsubscribe taken back names the entry by the time Fennec was told it happened (`fennec_lift_of`),
 * so an ask that arrives late or twice never lifts a newer no. The mirror takes a `fennec` entry off
 * when it reads the cleared flag, never on the answer itself. A Fennec without that door answers 404,
 * and one entry asks again each run.
 * A click within a minute of the message going is likely a mail scanner's and is left out.
 */

/** How many rows of each kind one pass reads. */
const BATCH = GROWTH_TIMELINE_MAX_EVENTS;
/** One run makes at most this many; Fennec takes 60 timeline batches a minute from one address. */
const MAX_REQUESTS = 40;

/** After `tx` commits: one run, whatever is waiting. */
export async function nudgeFennec(tx: DbOrTx, why: string): Promise<void> {
  if (!linked()) return;
  await enqueueJob(tx, "fennec.report", { once: true }, { idempotencyKey: `fennec.report:${why}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}` });
}

const REASONS: Record<string, GrowthUnsubscribeReason> = { unsubscribed: "unsubscribed", complained: "complained", bounced: "bounced", manual: "manual" };

export type ReportOutcome = { state: "off" } | { state: "done" | "more"; told: number; events: number } | { state: "trouble"; why: FennecTrouble; told: number; events: number };

/** The unsubscribes first, then the timeline, until nothing waits or the run's requests are spent. */
export async function reportToFennec(db: Db, now: () => Date = () => new Date()): Promise<ReportOutcome> {
  if (!linked()) return { state: "off" };
  let requests = 0;
  let told = 0;
  let events = 0;

  for (;;) {
    if (requests >= MAX_REQUESTS) return { state: "more", told, events };
    const rows = (await db.execute(sql`
      SELECT s.normalized_email AS email, s.reason, s.created_at, c.fennec_contact_id
      FROM suppressions s
      LEFT JOIN contacts c ON c.normalized_email = s.normalized_email
      WHERE s.fennec_told_at IS NULL AND s.removed_at IS NULL
        AND ((s.reason = 'unsubscribed' AND s.source = 'contact') OR (s.reason IN ('complained', 'bounced') AND s.source = 'provider')
          OR (s.reason = 'manual' AND s.source IN ('member', 'outreach')) OR (s.reason IN ('unsubscribed', 'bounced') AND s.source = 'outreach'))
      ORDER BY s.created_at, s.normalized_email
      LIMIT 20`)) as unknown as Array<{ email: string; reason: string; created_at: string; fennec_contact_id: string | null }>;
    if (rows.length === 0) break;
    for (const r of rows) {
      requests++;
      const asked = await askFennec(contactRefuseEmail, { contactId: r.fennec_contact_id, email: r.email, reason: REASONS[r.reason]!, at: new Date(r.created_at).toISOString() });
      // Taken off while this was on its way, answered or not: Fennec may have taken it after it was asked to
      // take it back, so it is asked again.
      await db.execute(sql`
        UPDATE suppressions SET fennec_lift_answer = NULL
        WHERE normalized_email = ${r.email} AND fennec_lift_of = ${r.created_at}::timestamptz AND fennec_lift_answer IS NOT NULL`);
      if (!asked.ok) return { state: "trouble", why: asked.why, told, events };
      // Marked only while it is still the same row: one lifted, or put back on, since is news again.
      await db.execute(sql`
        UPDATE suppressions SET fennec_told_at = ${now().toISOString()}
        WHERE normalized_email = ${r.email} AND fennec_told_at IS NULL AND created_at = ${r.created_at}::timestamptz`);
      told++;
    }
  }

  for (;;) {
    if (requests >= MAX_REQUESTS) return { state: "more", told, events };
    const rows = (await db.execute(sql`
      SELECT normalized_email AS email, fennec_lift_of AS of, fennec_lift_at AS at, fennec_lift_by AS by FROM suppressions
      WHERE fennec_lift_of IS NOT NULL AND (fennec_lift_answer IS NULL OR fennec_lift_answer = 'older')
        AND (removed_at IS NOT NULL OR reason = 'fennec')
      ORDER BY fennec_lift_of, normalized_email
      LIMIT 1`)) as unknown as Array<{ email: string; of: string; at: string; by: string | null }>;
    const r = rows[0];
    if (!r) break;
    requests++;
    const asked = await askFennec(contactAllowEmail, { email: r.email, at: new Date(r.of).toISOString(), liftedAt: new Date(r.at).toISOString(), liftedBy: r.by });
    if (!asked.ok && asked.status === 404) {
      await db.execute(sql`UPDATE suppressions SET fennec_lift_answer = 'older' WHERE fennec_lift_of IS NOT NULL AND fennec_lift_answer IS NULL`);
      break;
    }
    if (!asked.ok) return { state: "trouble", why: asked.why, told, events };
    // Kept only while it is still the same ask: a new no since has called it off.
    await db.execute(sql`
      UPDATE suppressions SET fennec_lift_answer = ${asked.data.state}
      WHERE normalized_email = ${r.email} AND fennec_lift_of = ${r.of}::timestamptz`);
    // Read soon, past the moment Fennec holds a fresh change back for, so an entry held as Fennec's comes
    // off now.
    if (asked.data.state === "allowed") {
      const at = now().getTime();
      await enqueueJob(db, "fennec.mirror", { once: true }, { runAt: new Date(at + 5_000), idempotencyKey: `fennec.mirror:lift:${Math.floor(at / 60_000)}` });
    }
  }

  // Sends, then first clicks a person made, since the link was first on.
  const state = await linkState(db);
  if (!state.linkedSince) return { state: "done", told, events };
  const since = state.linkedSince.toISOString();
  for (const kind of ["sent", "clicked"] as const) {
    for (;;) {
      if (requests >= MAX_REQUESTS) return { state: "more", told, events };
      const rows = await timelineRows(db, kind, since);
      if (rows.length === 0) break;
      const batch: GrowthCampaignEvent[] = rows
        .filter((r) => r.fennec_contact_id)
        .map((r) => ({
          kind,
          contactId: r.fennec_contact_id!,
          campaignId: r.campaign_id,
          campaignName: (r.name ?? "").trim() || "An email",
          campaignUrl: `${env().BASE_URL}/campaigns/${encodeURIComponent(r.campaign_id)}`,
          at: new Date(r.at).toISOString(),
        }));
      if (batch.length) {
        requests++;
        const batchId = `gtl_${createHash("sha256").update(batch.map((e) => `${e.kind}|${e.campaignId}|${e.contactId}`).join("\n")).digest("hex").slice(0, 40)}`;
        const asked = await tellFennec({ batchId, events: batch });
        if (!asked.ok) return { state: "trouble", why: asked.why, told, events };
        events += batch.length;
      }
      // Taken, or a contact Fennec does not have (passed over): marked, so the next pass reads on.
      const column = kind === "sent" ? sql`fennec_sent_at` : sql`fennec_click_at`;
      await db.execute(sql`
        UPDATE campaign_recipients SET ${column} = ${now().toISOString()}
        WHERE (campaign_id, contact_id) IN (${sql.join(rows.map((r) => sql`(${r.campaign_id}, ${r.contact_id})`), sql`, `)})`);
    }
  }
  // In batches of their own, after sends and clicks.
  const answered = await reportAnswers(db, since, now, MAX_REQUESTS - requests);
  events += answered.events;
  if (answered.trouble) return { state: "trouble", why: answered.trouble, told, events };
  if (answered.more) return { state: "more", told, events };
  // In batches of their own, last: a Fennec that refuses downloads holds back nothing above.
  const downloaded = await reportDownloads(db, since, now, MAX_REQUESTS - requests - answered.requests);
  events += downloaded.events;
  if (downloaded.trouble) return { state: "trouble", why: downloaded.trouble, told, events };
  if (downloaded.more) return { state: "more", told, events };
  return { state: "done", told, events };
}

interface TimelineRow {
  campaign_id: string;
  contact_id: string;
  name: string | null;
  fennec_contact_id: string | null;
  at: string;
}

async function timelineRows(db: Db, kind: "sent" | "clicked", since: string): Promise<TimelineRow[]> {
  if (kind === "sent") {
    return (await db.execute(sql`
      SELECT r.campaign_id, r.contact_id, cp.name, c.fennec_contact_id, r.sent_at AS at
      FROM campaign_recipients r
      JOIN campaigns cp ON cp.id = r.campaign_id
      LEFT JOIN contacts c ON c.id = r.contact_id
      WHERE r.fennec_sent_at IS NULL AND r.sent_at IS NOT NULL AND r.sent_at >= ${since}::timestamptz
      ORDER BY r.sent_at, r.campaign_id, r.contact_id
      LIMIT ${BATCH}`)) as unknown as TimelineRow[];
  }
  // The earliest click not marked as a likely mail scanner's (its time, while the instance keeps the
  // click; else the recipient's first click on record).
  return (await db.execute(sql`
    SELECT r.campaign_id, r.contact_id, cp.name, c.fennec_contact_id,
      coalesce((SELECT min(e.at) FROM email_events e
                WHERE e.campaign_id = r.campaign_id AND e.contact_id = r.contact_id AND e.type = 'click' AND NOT e.automatic),
               r.first_clicked_at) AS at
    FROM campaign_recipients r
    JOIN campaigns cp ON cp.id = r.campaign_id
    LEFT JOIN contacts c ON c.id = r.contact_id
    WHERE r.fennec_click_at IS NULL AND r.clicks > r.auto_clicks AND r.first_clicked_at >= ${since}::timestamptz
    ORDER BY r.first_clicked_at, r.campaign_id, r.contact_id
    LIMIT ${BATCH}`)) as unknown as TimelineRow[];
}
