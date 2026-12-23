import { closeCall } from "./close-call";
import { otherKeys, readTest, versionOf } from "./versions";
import { sql, type SQL } from "drizzle-orm";
import { csvLine } from "@codefox/shared/files/csv.ts";
import type { Refused } from "@/lib/access/manage";
import { createSegment } from "@/lib/audience/segments";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { Untracked, Variant } from "@/lib/db/schema";
import type { RuleGroup } from "@/lib/audience/rules/tree";
import { OPENED_AT_LEAST, SENT_WITH, TRACKING_COPY } from "@/lib/tracking/words";
import { getCampaign, type CampaignRow } from "./campaigns";
import { CAMPAIGN_REFUSE } from "./words";

/**
 * Read from the recipients' rows and the links' rows, never from the events, which the daily sweep removes. Delivered
 * and bounced are shares of what was sent; everything a reader did is a share of what was delivered. A mail service
 * that reports no deliveries (an SMTP relay) leaves those shares unknown, and they say so rather than divide by what
 * was sent.
 */

export interface Figure {
  n: number;
  /** n of `of`, 0 to 1, or null when there is nothing to divide by. */
  share: number | null;
  of: "sent" | "delivered";
}

export interface ClickFigures extends Figure {
  /** Every click, a person's second and third included. */
  total: number;
  /** People with at least one click that came later than a minute after their message went: likely a person. */
  byPerson: number;
  /** People whose every click came within that minute: likely a mail scanner. */
  onlyAutomatic: number;
  /** Clicks, less those within that minute. */
  totalByPerson: number;
}

export interface Outcomes {
  sent: number;
  delivered: Figure;
  bounced: Figure;
  spam: Figure;
  unsubscribed: Figure;
  clicked: ClickFigures;
  /** Opened, at least: an open is counted when the email's image is fetched, which some mail apps do unread. */
  opened: Figure & { total: number };
  /** Sent, with no click and no recorded open. Never "did not open". */
  neither: number;
}

export interface LinkResult {
  linkId: string;
  position: number;
  destination: string;
  words: string;
  untracked: Untracked | null;
  clicks: number;
  people: number;
  /** This link's share of every click on the email's links. */
  share: number | null;
}

export interface Timeline {
  hours: number[];
  /** People who had clicked by each bucket's end (by their first click): a count that only grows. */
  clicked: number[];
  /** People whose open had been recorded by each bucket's end (by their first recorded open). */
  opened: number[];
}

export interface VariantResult {
  variant: Variant;
  subject: string;
  label: string;
  outcomes: Outcomes;
}

export interface WhoSaw {
  id: string;
  name: string;
  version?: "a" | "b" | "c";
  matched: number;
  other: number;
}

export interface CampaignResults {
  campaignId: string;
  tracked: boolean;
  sentWith: string;
  outcomes: Outcomes;
  links: LinkResult[];
  timeline: Timeline | null;
  /** A test: each test group's outcomes. Null for a campaign with no test. */
  variants: VariantResult[] | null;
  /** The words change; the pick does not. */
  chance: string | null;
  whoSawWhat: WhoSaw[] | null;
  notes: { opens: string; automatic: string };
  capped: number;
}

const HANDED = sql`('sent', 'delivered', 'bounced', 'complained')`;

const share = (n: number, base: number): number | null => (base > 0 ? n / base : null);

/** A share as the screens say it: "12.5%", or null. */
export function percent(s: number | null): string | null {
  if (s === null) return null;
  const p = s * 100;
  return `${p >= 10 || p === 0 ? Math.round(p * 10) / 10 : Math.round(p * 100) / 100}%`;
}

export async function outcomesWhere(dbx: DbOrTx, where: SQL): Promise<Outcomes> {
  const [r] = (await dbx.execute(sql`
    SELECT
      count(*) FILTER (WHERE state IN ${HANDED})::int AS sent,
      count(*) FILTER (WHERE state IN ('delivered', 'complained'))::int AS delivered,
      count(*) FILTER (WHERE state = 'bounced')::int AS bounced,
      count(*) FILTER (WHERE state = 'complained')::int AS spam,
      count(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed,
      count(*) FILTER (WHERE clicks > 0)::int AS clickers,
      count(*) FILTER (WHERE clicks > auto_clicks)::int AS clickers_by_person,
      count(*) FILTER (WHERE clicks > 0 AND clicks = auto_clicks)::int AS only_automatic,
      coalesce(sum(clicks), 0)::int AS clicks,
      coalesce(sum(clicks - auto_clicks), 0)::int AS clicks_by_person,
      count(*) FILTER (WHERE opens > 0)::int AS openers,
      coalesce(sum(opens), 0)::int AS opens,
      count(*) FILTER (WHERE state IN ${HANDED} AND clicks = 0 AND opens = 0)::int AS neither
    FROM campaign_recipients WHERE ${where}`)) as unknown as Array<Record<string, number>>;
  const v = (k: string) => r?.[k] ?? 0;
  const delivered = v("delivered");
  return {
    sent: v("sent"),
    delivered: { n: delivered, share: share(delivered, v("sent")), of: "sent" },
    bounced: { n: v("bounced"), share: share(v("bounced"), v("sent")), of: "sent" },
    spam: { n: v("spam"), share: share(v("spam"), delivered), of: "delivered" },
    unsubscribed: { n: v("unsubscribed"), share: share(v("unsubscribed"), delivered), of: "delivered" },
    clicked: {
      n: v("clickers"),
      share: share(v("clickers"), delivered),
      of: "delivered",
      total: v("clicks"),
      byPerson: v("clickers_by_person"),
      onlyAutomatic: v("only_automatic"),
      totalByPerson: v("clicks_by_person"),
    },
    opened: { n: v("openers"), share: share(v("openers"), delivered), of: "delivered", total: v("opens") },
    neither: v("neither"),
  };
}

export async function linkResults(dbx: DbOrTx, campaignId: string): Promise<LinkResult[]> {
  const rows = (await dbx.execute(sql`
    SELECT id, position, destination, words, untracked, clicks, people FROM campaign_links WHERE campaign_id = ${campaignId} ORDER BY position`)) as unknown as Array<{
    id: string;
    position: number;
    destination: string;
    words: string;
    untracked: Untracked | null;
    clicks: number;
    people: number;
  }>;
  const all = rows.reduce((sum, r) => sum + r.clicks, 0);
  return rows.map((r) => ({ linkId: r.id, position: r.position, destination: r.destination, words: r.words, untracked: r.untracked, clicks: r.clicks, people: r.people, share: r.untracked ? null : share(r.clicks, all) }));
}

/** Six-hour buckets over the first seven days after the send started (fewer while it is younger). */
export const TIMELINE = { stepHours: 6, days: 7 } as const;

async function timelineOf(dbx: DbOrTx, campaign: CampaignRow, now: Date): Promise<Timeline | null> {
  if (!campaign.startedAt) return null;
  const step = TIMELINE.stepHours * 3_600_000;
  const span = Math.min(TIMELINE.days * 24 * 3_600_000, Math.max(4 * step, now.getTime() - campaign.startedAt.getTime()));
  const buckets = Math.ceil(span / step);
  const rows = (await dbx.execute(sql`
    SELECT kind, floor(extract(epoch FROM at - ${campaign.startedAt.toISOString()}::timestamptz) * 1000 / ${step})::int AS bucket, count(*)::int AS n
    FROM (
      SELECT 'clicked' AS kind, first_clicked_at AS at FROM campaign_recipients WHERE campaign_id = ${campaign.id} AND first_clicked_at IS NOT NULL
      UNION ALL
      SELECT 'opened', first_opened_at FROM campaign_recipients WHERE campaign_id = ${campaign.id} AND first_opened_at IS NOT NULL
    ) e
    GROUP BY 1, 2`)) as unknown as Array<{ kind: "clicked" | "opened"; bucket: number; n: number }>;
  const clicked = Array.from({ length: buckets }, () => 0);
  const opened = Array.from({ length: buckets }, () => 0);
  for (const r of rows) {
    const at = Math.max(0, r.bucket);
    if (at >= buckets) continue;
    (r.kind === "clicked" ? clicked : opened)[at]! += r.n;
  }
  for (let i = 1; i < buckets; i++) {
    clicked[i]! += clicked[i - 1]!;
    opened[i]! += opened[i - 1]!;
  }
  return { hours: Array.from({ length: buckets }, (_, i) => (i + 1) * TIMELINE.stepHours), clicked, opened };
}

export const wasTracked = (c: Pick<CampaignRow, "frozen">): boolean => Boolean(c.frozen?.tracking);

/** One campaign's results, or null for a campaign that has not started. */
export async function campaignResults(dbx: DbOrTx, campaign: CampaignRow, now: Date = new Date()): Promise<CampaignResults | null> {
  if (!campaign.frozen) return null;
  const tracked = wasTracked(campaign);
  const outcomes = await outcomesWhere(dbx, sql`campaign_id = ${campaign.id}`);
  const test = readTest(campaign.frozen.subjectTest);
  const variants: VariantResult[] | null = test
    ? await Promise.all(
        (["a", ...otherKeys(test)] as Variant[]).map(async (variant) => {
          const version = versionOf(campaign.frozen!, variant);
          const label = test.what === "body" ? (variant === "a" ? "The email as written" : `Version ${variant.toUpperCase()}'s email`) : test.what === "sender" ? `${version.sender.name} (${version.sender.email})` : version.subject;
          // A reader who was sent a translation got its words, not this version's: left out.
          return { variant, subject: version.subject, label, outcomes: await outcomesWhere(dbx, sql`campaign_id = ${campaign.id} AND in_test AND variant = ${variant} AND language IS NULL`) };
        }),
      )
    : null;
  let chance: string | null = null;
  if (variants && campaign.testWinner && campaign.testDecision !== "no_clicks") {
    const winner = variants.find((v) => v.variant === campaign.testWinner);
    const others = variants.filter((v) => v.variant !== campaign.testWinner).sort((x, y) => y.outcomes.clicked.byPerson - x.outcomes.clicked.byPerson);
    if (winner && others[0]) chance = closeCall({ clicked: winner.outcomes.clicked.byPerson, of: winner.outcomes.sent }, { clicked: others[0].outcomes.clicked.byPerson, of: others[0].outcomes.sent }).words;
  }
  // Read from what each reader's row kept when the send started, never from the rules again.
  const bodyTest = campaign.frozen.subjectTest?.what === "body" && Boolean(campaign.frozen.versions?.length);
  const keys: Array<"a" | "b" | "c"> = bodyTest ? ["a", ...campaign.frozen.versions!.map((v) => v.key)] : ["a"];
  const listed = keys.flatMap((key) =>
    ((versionOf(campaign.frozen!, bodyTest ? key : null).document.settings.conditions ?? []) as Array<{ id: string; name: string }>).map((k) => ({ key, k })),
  );
  const whoSawWhat: WhoSaw[] | null = listed.length
    ? await Promise.all(
        listed.map(async ({ key, k }) => {
          const [row] = (await dbx.execute(sql`
            SELECT count(*) FILTER (WHERE (coalesce(variant, 'a') || ':' || ${k.id}) = ANY(conditions_met))::int AS matched, count(*)::int AS handed
            FROM campaign_recipients WHERE campaign_id = ${campaign.id} AND state IN ${HANDED}${bodyTest ? sql` AND coalesce(variant, 'a') = ${key}` : sql``}`)) as unknown as Array<{ matched: number; handed: number }>;
          const counts = { matched: row?.matched ?? 0, other: (row?.handed ?? 0) - (row?.matched ?? 0) };
          return bodyTest ? { id: k.id, name: `Version ${key.toUpperCase()}: ${k.name}`, version: key, ...counts } : { id: k.id, name: k.name, ...counts };
        }),
      )
    : null;
  return {
    campaignId: campaign.id,
    tracked,
    sentWith: tracked ? SENT_WITH.tracked : SENT_WITH.untracked,
    outcomes,
    links: tracked ? await linkResults(dbx, campaign.id) : [],
    timeline: tracked ? await timelineOf(dbx, campaign, now) : null,
    variants,
    chance,
    whoSawWhat,
    notes: { opens: TRACKING_COPY.opensCaveat, automatic: TRACKING_COPY.automatic },
    capped: ((await dbx.execute(sql`SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = ${campaign.id} AND skip_reason = 'capped'`)) as unknown as Array<{ n: number }>)[0]?.n ?? 0,
  };
}

export const RECIPIENT_OUTCOMES = ["clicked", "opened", "neither", "unsubscribed", "capped"] as const;
export type RecipientOutcome = (typeof RECIPIENT_OUTCOMES)[number];

export const OUTCOME_COPY: Readonly<Record<RecipientOutcome, { label: string; segment: (campaign: string) => string }>> = {
  clicked: { label: "Clicked", segment: (c) => `Clicked in ${c}` },
  opened: { label: OPENED_AT_LEAST, segment: (c) => `Opened ${c}, at least` },
  neither: { label: "No click and no recorded open", segment: (c) => `Sent ${c}, no click and no recorded open` },
  unsubscribed: { label: "Unsubscribed from this email", segment: (c) => `Unsubscribed from ${c}` },
  capped: { label: "Held back by the frequency cap", segment: (c) => `Held back from ${c} by the frequency cap` },
};

export function outcomeWhere(outcome: RecipientOutcome): SQL {
  switch (outcome) {
    case "clicked":
      return sql`r.clicks > 0`;
    case "opened":
      return sql`r.opens > 0`;
    case "neither":
      return sql`(r.state IN ${HANDED} AND r.clicks = 0 AND r.opens = 0)`;
    case "unsubscribed":
      return sql`r.unsubscribed_at IS NOT NULL`;
    case "capped":
      return sql`r.capped_at IS NOT NULL`;
  }
}

export function outcomeRules(campaignId: string, outcome: RecipientOutcome): RuleGroup {
  const on = (op: string) => ({ field: "campaign", key: campaignId, op });
  switch (outcome) {
    case "clicked":
      return { match: "all", rules: [on("clicked")] };
    case "opened":
      return { match: "all", rules: [on("opened")] };
    case "neither":
      return { match: "all", rules: [on("was_sent"), on("not_clicked"), on("no_open")] };
    case "unsubscribed":
      return { match: "all", rules: [on("left")] };
    case "capped":
      return { match: "all", rules: [on("capped")] };
  }
}

export async function segmentOfOutcome(db: Db, by: User, campaignId: string, outcome: RecipientOutcome): Promise<Refused | { id: string; count: number; name: string; leftOut: number }> {
  const campaign = await getCampaign(db, campaignId);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  if (!campaign.frozen) return { error: "This email has not been sent: there is nobody to make a segment of yet." };
  let name = OUTCOME_COPY[outcome].segment(campaign.name).slice(0, 80);
  const made = await createSegment(db, by, { name, rules: outcomeRules(campaignId, outcome) });
  if ("error" in made && /exists already/.test(made.error)) {
    name = `${name.slice(0, 70)} (${new Date().toISOString().slice(0, 10)})`;
    const again = await createSegment(db, by, { name, rules: outcomeRules(campaignId, outcome) });
    if ("error" in again) return again;
    return { ...again, name, leftOut: await archivedIn(db, campaignId, outcome) };
  }
  if ("error" in made) return made;
  return { ...made, name, leftOut: await archivedIn(db, campaignId, outcome) };
}

/** Archived contacts with an outcome: in the list, and left out of a segment. */
async function archivedIn(dbx: DbOrTx, campaignId: string, outcome: RecipientOutcome): Promise<number> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS n FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
    WHERE r.campaign_id = ${campaignId} AND c.archived_at IS NOT NULL AND ${outcomeWhere(outcome)}`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export const RESULTS_REFUSE = { export: `Only a person who can manage ${HEAD.name} can export an email's results.` } as const;

export const EXPORT_HEADINGS = [
  "email",
  "first_name",
  "last_name",
  "state",
  "not_sent_because",
  "subject_variant",
  "sent_at",
  "delivered_at",
  "opens_at_least",
  "first_opened_at",
  "clicks",
  "clicks_within_a_minute",
  "first_clicked_at",
  "links_clicked",
  "unsubscribed_at",
] as const;

const at = (v: unknown): string => (v ? new Date(String(v)).toISOString() : "");

/** An erased contact's row is kept, without an address, so the file's totals are the page's. */
export async function* resultsLines(dbx: DbOrTx, campaignId: string): AsyncGenerator<string, number> {
  yield `${csvLine([...EXPORT_HEADINGS])}\r\n`;
  let after = "";
  let count = 0;
  for (;;) {
    const rows = (await dbx.execute(sql`
      SELECT r.contact_id, r.email, c.first_name, c.last_name, r.state, r.skip_reason, r.variant, r.sent_at, r.delivered_at, r.opens, r.first_opened_at,
             r.clicks, r.auto_clicks, r.first_clicked_at, r.unsubscribed_at,
             (SELECT string_agg(l.destination, ' ' ORDER BY l.position) FROM campaign_links l WHERE l.id = ANY(r.clicked_links)) AS links
      FROM campaign_recipients r LEFT JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ${campaignId} AND r.contact_id > ${after}
      ORDER BY r.contact_id LIMIT 1000`)) as unknown as Array<Record<string, unknown>>;
    for (const r of rows) {
      count++;
      yield `${csvLine([
        r.email ?? "",
        r.first_name ?? "",
        r.last_name ?? "",
        r.state,
        r.skip_reason ?? "",
        r.variant ?? "",
        at(r.sent_at),
        at(r.delivered_at),
        r.opens,
        at(r.first_opened_at),
        r.clicks,
        r.auto_clicks,
        at(r.first_clicked_at),
        r.links ?? "",
        at(r.unsubscribed_at),
      ])}\r\n`;
    }
    if (rows.length < 1000) return count;
    after = String(rows.at(-1)!.contact_id);
  }
}

export async function recordResultsExport(db: Db, by: User, campaignId: string, count: number): Promise<void> {
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "campaign.results_exported", targetType: "campaign", targetId: campaignId, meta: { count } });
}

export async function exportable(db: DbOrTx, by: User, campaignId: string): Promise<Refused | CampaignRow> {
  if (!canManage(by)) return { error: RESULTS_REFUSE.export };
  const campaign = await getCampaign(db, campaignId);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  if (!campaign.frozen) return { error: "This email has not been sent: it has no results to export yet." };
  return campaign;
}

export async function exportResults(db: Db, by: User, campaignId: string): Promise<Refused | { csv: string; count: number; campaign: CampaignRow }> {
  const campaign = await exportable(db, by, campaignId);
  if ("error" in campaign) return campaign;
  const lines = resultsLines(db, campaignId);
  let csv = "";
  let next = await lines.next();
  while (!next.done) {
    csv += next.value;
    next = await lines.next();
  }
  await recordResultsExport(db, by, campaignId, next.value);
  return { csv, count: next.value, campaign };
}
