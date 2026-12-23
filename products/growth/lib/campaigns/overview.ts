import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { utcStart } from "@/lib/db/utc";
import type { RecipientState, SuppressionReason, Variant } from "@/lib/db/schema";
import { onlyCampaigns } from "./only";
import type { Figure } from "./results";

/** Read from the recipients' rows, never from the events the daily sweep removes. */

export interface CampaignLine {
  campaignId: string;
  name: string;
  subject: string;
  state: string;
  startedAt: Date | null;
  tracked: boolean;
  sent: number;
  delivered: Figure;
  clicked: Figure;
  unsubscribed: Figure;
  bounced: Figure;
}

const share = (n: number, base: number): number | null => (base > 0 ? n / base : null);

export async function campaignsSideBySide(dbx: DbOrTx, limit = 12): Promise<CampaignLine[]> {
  const rows = (await dbx.execute(sql`
    SELECT c.id, c.name, c.state, c.started_at, c.frozen ->> 'subject' AS subject, (c.frozen -> 'tracking') IS NOT NULL AND c.frozen -> 'tracking' <> 'null'::jsonb AS tracked,
           count(r.contact_id) FILTER (WHERE r.state IN ('sent', 'delivered', 'bounced', 'complained'))::int AS sent,
           count(r.contact_id) FILTER (WHERE r.state IN ('delivered', 'complained'))::int AS delivered,
           count(r.contact_id) FILTER (WHERE r.clicks > 0)::int AS clicked,
           count(r.contact_id) FILTER (WHERE r.unsubscribed_at IS NOT NULL)::int AS unsubscribed,
           count(r.contact_id) FILTER (WHERE r.state = 'bounced')::int AS bounced
    FROM campaigns c LEFT JOIN campaign_recipients r ON r.campaign_id = c.id
    WHERE c.frozen IS NOT NULL AND c.state IN ('sent', 'sending', 'paused', 'cancelled') AND ${onlyCampaigns("c")}
    GROUP BY c.id
    ORDER BY c.started_at DESC NULLS LAST, c.id DESC
    LIMIT ${limit}`)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const sent = Number(r.sent);
    const delivered = Number(r.delivered);
    return {
      campaignId: String(r.id),
      name: String(r.name),
      subject: String(r.subject ?? ""),
      state: String(r.state),
      startedAt: r.started_at ? new Date(String(r.started_at)) : null,
      tracked: Boolean(r.tracked),
      sent,
      delivered: { n: delivered, share: share(delivered, sent), of: "sent" as const },
      clicked: { n: Number(r.clicked), share: share(Number(r.clicked), delivered), of: "delivered" as const },
      unsubscribed: { n: Number(r.unsubscribed), share: share(Number(r.unsubscribed), delivered), of: "delivered" as const },
      bounced: { n: Number(r.bounced), share: share(Number(r.bounced), sent), of: "sent" as const },
    };
  });
}

export interface Weekly {
  /** Each week's first day (Monday, UTC), oldest first. */
  weeks: string[];
  added: number[];
  subscribed: number[];
  unsubscribed: number[];
}

export interface DoNotMailWeekly {
  weeks: string[];
  byReason: Record<SuppressionReason, number[]>;
}

/** The last `weeks` weeks, Monday to Sunday in UTC, ending with this one. */
function weeksTo(now: Date, weeks: number): string[] {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
  return Array.from({ length: weeks }, (_, i) => new Date(monday.getTime() - (weeks - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10));
}

export async function audienceByWeek(dbx: DbOrTx, now: Date = new Date(), count = 12): Promise<Weekly> {
  const weeks = weeksTo(now, count);
  const from = weeks[0]!;
  const rows = (await dbx.execute(sql`
    SELECT 'added' AS kind, to_char(date_trunc('week', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week, count(*)::int AS n
    FROM contacts WHERE created_at >= ${utcStart(from)} GROUP BY 2
    UNION ALL
    SELECT kind, to_char(date_trunc('week', at AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), count(DISTINCT contact_id)::int
    FROM consent_events WHERE kind IN ('subscribed', 'unsubscribed') AND at >= ${utcStart(from)} GROUP BY 1, 2`)) as unknown as Array<{ kind: "added" | "subscribed" | "unsubscribed"; week: string; n: number }>;
  const out: Weekly = { weeks, added: weeks.map(() => 0), subscribed: weeks.map(() => 0), unsubscribed: weeks.map(() => 0) };
  for (const r of rows) {
    const at = weeks.indexOf(r.week);
    if (at >= 0) out[r.kind][at]! += r.n;
  }
  return out;
}

const REASONS: SuppressionReason[] = ["unsubscribed", "bounced", "complained", "manual", "fennec"];

export async function doNotMailByWeek(dbx: DbOrTx, now: Date = new Date(), count = 12): Promise<DoNotMailWeekly> {
  const weeks = weeksTo(now, count);
  const rows = (await dbx.execute(sql`
    SELECT reason, to_char(date_trunc('week', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week, count(*)::int AS n
    FROM suppressions WHERE created_at >= ${utcStart(weeks[0]!)} GROUP BY 1, 2`)) as unknown as Array<{ reason: SuppressionReason; week: string; n: number }>;
  const byReason = Object.fromEntries(REASONS.map((r) => [r, weeks.map(() => 0)])) as Record<SuppressionReason, number[]>;
  for (const r of rows) {
    const at = weeks.indexOf(r.week);
    if (at >= 0 && byReason[r.reason]) byReason[r.reason][at]! += r.n;
  }
  return { weeks, byReason };
}

export interface ContactEmail {
  campaignId: string;
  name: string;
  subject: string;
  variant: Variant | null;
  state: RecipientState;
  skipReason: string | null;
  tracked: boolean;
  sentAt: Date | null;
  deliveredAt: Date | null;
  opens: number;
  firstOpenedAt: Date | null;
  clicks: number;
  autoClicks: number;
  firstClickedAt: Date | null;
  links: Array<{ destination: string; words: string }>;
  unsubscribedAt: Date | null;
  heldUntil: Date | null;
  queuedAt: Date;
}

const when = (v: unknown): Date | null => (v ? new Date(String(v)) : null);

export async function contactEmails(dbx: DbOrTx, contactId: string, limit = 50): Promise<ContactEmail[]> {
  const rows = (await dbx.execute(sql`
    SELECT r.campaign_id, c.name, r.variant, r.state, r.skip_reason, r.sent_at, r.queued_at,
           CASE WHEN r.state = 'queued' AND r.capped_at IS NOT NULL THEN r.next_attempt_at END AS held_until, r.delivered_at, r.opens, r.first_opened_at, r.clicks, r.auto_clicks,
           r.first_clicked_at, r.unsubscribed_at, c.frozen ->> 'subject' AS subject, c.frozen -> 'subjectTest' ->> 'subject' AS subject_b,
           (c.frozen -> 'tracking') IS NOT NULL AND c.frozen -> 'tracking' <> 'null'::jsonb AS tracked,
           (SELECT coalesce(json_agg(json_build_object('destination', l.destination, 'words', l.words) ORDER BY l.position), '[]'::json)
              FROM campaign_links l WHERE l.id = ANY(r.clicked_links)) AS links
    FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
    WHERE r.contact_id = ${contactId}
    ORDER BY coalesce(r.sent_at, r.queued_at) DESC, r.campaign_id DESC
    LIMIT ${limit}`)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    campaignId: String(r.campaign_id),
    name: String(r.name),
    subject: String((r.variant === "b" ? r.subject_b : r.subject) ?? ""),
    variant: (r.variant as Variant | null) ?? null,
    state: r.state as RecipientState,
    skipReason: (r.skip_reason as string | null) ?? null,
    tracked: Boolean(r.tracked),
    sentAt: when(r.sent_at),
    deliveredAt: when(r.delivered_at),
    opens: Number(r.opens),
    firstOpenedAt: when(r.first_opened_at),
    clicks: Number(r.clicks),
    autoClicks: Number(r.auto_clicks),
    firstClickedAt: when(r.first_clicked_at),
    links: (r.links as Array<{ destination: string; words: string }>) ?? [],
    unsubscribedAt: when(r.unsubscribed_at),
    heldUntil: when(r.held_until),
    queuedAt: new Date(String(r.queued_at)),
  }));
}
