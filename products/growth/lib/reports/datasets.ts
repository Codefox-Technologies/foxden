import { sql, type SQL } from "drizzle-orm";
import type { Range } from "@/lib/analytics/period";
import type { DbOrTx } from "@/lib/db/client";
import type { Answer, Question } from "./query";
import { adsDataset } from "./sets/ads";
import { blogDataset } from "./sets/blog";
import { journeysDataset } from "./sets/journeys";
import { mentionsDataset } from "./sets/mentions";
import { pagesDataset } from "./sets/pages";
import { postsDataset } from "./sets/posts";
import { revenueDataset } from "./sets/revenue";
import { surveysDataset } from "./sets/surveys";
import { websiteDataset } from "./sets/website";

/**
 * The dataset registry. A saved report names column ids; every identifier and expression is spelled here, never taken
 * from a report. A new dataset or column is one entry here and its words; the engine does not change. Each dataset
 * reads its owning area's rows as that area reads them (the email datasets read the recipients' kept outcomes, never
 * the swept events).
 */

export type ColumnType = "text" | "number" | "day" | "bool" | "money";
export type Agg = "sum" | "avg" | "min" | "max";

export interface ColumnDef {
  id: string;
  label: string;
  type: ColumnType;
  expr: SQL;
  /** The value it is grouped and filtered by, when its words are not unique (a campaign's id beside its name). */
  key?: SQL;
  group?: boolean;
  /** It names a person (an address, a name): a report showing or filtering on it never leaves Growth. */
  person?: boolean;
  values?: readonly string[];
  aggs?: readonly Agg[];
  /** A money column: the currency of each value (an amount is hundredths of it, whatever its minor unit). */
  currency?: SQL;
  /** Needs the revenue eye, on any dataset: a question that shows, groups, measures or filters on it is refused without. */
  manageOnly?: boolean;
}

export interface DatasetAsk {
  range: Range;
  before: Range | null;
  now: Date;
}

export interface DatasetDef {
  id: string;
  name: string;
  about: string;
  rowWords: string;
  /** Rows can name a person: never on a share or in a mail ungrouped. */
  personLevel: boolean;
  manageOnly: boolean;
  from: SQL;
  /** Always left out. */
  where?: SQL;
  /** The moment a row belongs to its day by (a timestamptz), or its day (a date). Days are UTC days. */
  time: { at: SQL } | { day: SQL };
  dayLabel: string;
  /** A unique key per row, for paging a list. */
  key: SQL;
  columns: readonly ColumnDef[];
  /** `topic:top_x`, `attribute:plan`; null for an id it does not know. */
  param?: (id: string) => ColumnDef | null;
  starts: { columns: readonly string[]; sort: string };
  /** Null when it can. */
  check?: (q: Question) => string | null;
  /** Through its owning area's own layer, instead of SQL compiled from `from`. */
  answer?: (dbx: DbOrTx, q: Question, ask: DatasetAsk) => Promise<Answer | { error: string }>;
  /**
   * The dataset as one question reads it, where its SQL depends on the company's settings at that moment (Revenue's
   * channel rules and credit model). Same ids and columns; only expressions change.
   */
  prepare?: (dbx: DbOrTx, q: Question) => Promise<DatasetDef>;
}

const day = (d: DatasetDef): SQL => ("at" in d.time ? sql`((${d.time.at}) AT TIME ZONE 'UTC')::date` : d.time.day);

export function dayColumn(d: DatasetDef): ColumnDef {
  return { id: "day", label: d.dayLabel, type: "day", expr: day(d), group: true };
}

export function periodCondition(d: DatasetDef, range: { from: string; to: string }): SQL {
  if ("at" in d.time) return sql`(${d.time.at}) >= ((${range.from}::date)::timestamp AT TIME ZONE 'UTC') AND (${d.time.at}) < (((${range.to}::date) + 1)::timestamp AT TIME ZONE 'UTC')`;
  return sql`(${d.time.day}) BETWEEN ${range.from}::date AND ${range.to}::date`;
}

/** Or null. */
export function columnOf(d: DatasetDef, id: string): ColumnDef | null {
  if (id === "day") return dayColumn(d);
  return d.columns.find((c) => c.id === id) ?? d.param?.(id) ?? null;
}

const SUBSCRIPTION_STATES = ["subscribed", "pending", "unsubscribed", "none"] as const;
const ATTRIBUTE_KEY = /^[A-Za-z0-9_. -]{1,60}$/;
const TOPIC_ID = /^top_[A-Za-z0-9]{1,32}$/;

// Each join is unique on the contact: read row by row, the first touch and the state were a lookup a person (1.2 s a
// year of 100,000 people). The first touch is worked out only for a question that asks for Source, never left to the
// planner to drop.
const peopleFrom = (source: boolean): SQL => sql`contacts c
    ${source ? sql`LEFT JOIN (SELECT DISTINCT ON (t.contact_id) t.contact_id, t.source FROM touches t ORDER BY t.contact_id, t.at, t.id) ft ON ft.contact_id = c.id` : sql``}
    LEFT JOIN (SELECT s.contact_id, CASE WHEN bool_or(s.state = 'subscribed') THEN 'subscribed' WHEN bool_or(s.state = 'pending') THEN 'pending' WHEN bool_or(s.state = 'unsubscribed') THEN 'unsubscribed' END AS state
               FROM subscriptions s GROUP BY s.contact_id) st ON st.contact_id = c.id
    LEFT JOIN suppressions x ON x.normalized_email = c.normalized_email AND x.removed_at IS NULL`;

const people: DatasetDef = {
  id: "people",
  name: "People",
  about: "One row a person, until you group.",
  rowWords: "One row a person who joined in the period.",
  personLevel: true,
  manageOnly: false,
  from: peopleFrom(true),
  async prepare(_dbx, q) {
    const asks = [...q.columns, ...q.groupBy, ...q.filters.map((f) => f.column)].includes("source");
    return asks ? people : { ...people, from: peopleFrom(false) };
  },
  where: sql`c.archived_at IS NULL`,
  time: { at: sql`c.created_at` },
  dayLabel: "Joined",
  key: sql`c.id`,
  columns: [
    { id: "email", label: "Email address", type: "text", expr: sql`c.email`, person: true },
    { id: "name", label: "Name", type: "text", expr: sql`nullif(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), '')`, person: true },
    // A sole trader's or a one-person account's company is the person, so it names people.
    { id: "company", label: "Company", type: "text", expr: sql`c.company`, group: true, person: true },
    {
      id: "source",
      label: "Source",
      type: "text",
      expr: sql`coalesce(nullif(ft.source, ''), 'direct')`,
      group: true,
    },
    { id: "joined_by", label: "How they joined", type: "text", expr: sql`c.source`, group: true, values: ["added", "import", "form", "fennec", "guide"] },
    {
      id: "state",
      label: "Subscribed",
      type: "text",
      expr: sql`coalesce(st.state, 'none')`,
      group: true,
      values: SUBSCRIPTION_STATES,
    },
    {
      id: "do_not_mail",
      label: "Do not mail",
      type: "text",
      expr: sql`x.reason`,
      group: true,
      values: ["unsubscribed", "bounced", "complained", "manual", "fennec"],
    },
  ],
  param(id) {
    const [kind, part] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    if (kind === "topic" && TOPIC_ID.test(part)) {
      return {
        id,
        label: "One topic",
        type: "text",
        expr: sql`coalesce((SELECT s.state FROM subscriptions s WHERE s.contact_id = c.id AND s.topic_id = ${part}), 'none')`,
        group: true,
        values: SUBSCRIPTION_STATES,
      };
    }
    // An attribute may be a phone or a full name, so it names people: a share or a mail refuses it and a member's export
    // too.
    if (kind === "attribute" && ATTRIBUTE_KEY.test(part)) return { id, label: part, type: "text", expr: sql`(c.attributes ->> ${part})`, group: true, person: true };
    return null;
  },
  starts: { columns: ["day", "email", "name", "source"], sort: "day" },
};

const RECIPIENT_STATES = ["queued", "sending", "sent", "delivered", "bounced", "complained", "skipped", "failed"] as const;
const SKIP_REASONS = ["unsubscribed", "not_subscribed", "basis", "pending", "suppressed", "archived", "topic_archived", "no_address", "erased", "cancelled", "capped"] as const;

const campaignColumn: ColumnDef = { id: "campaign", label: "Email", type: "text", expr: sql`cm.name`, key: sql`cm.id`, group: true };
const variantColumn: ColumnDef = { id: "variant", label: "Variant", type: "text", expr: sql`r.variant`, group: true, values: ["a", "b", "c"] };

const emailSends: DatasetDef = {
  id: "email_sends",
  name: "Emails: sends",
  about: "One row a message to one person: sent, delivered, bounced, complained or skipped.",
  rowWords: "One row a send: an email's message to one person, on the day it went or was skipped.",
  personLevel: true,
  manageOnly: false,
  from: sql`campaign_recipients r JOIN campaigns cm ON cm.id = r.campaign_id LEFT JOIN topics tp ON tp.id = cm.topic_id LEFT JOIN senders sd ON sd.id = cm.sender_id`,
  time: { at: sql`coalesce(r.sent_at, r.first_attempt_at, r.queued_at)` },
  dayLabel: "Sent",
  key: sql`(r.campaign_id || ':' || r.contact_id)`,
  columns: [
    { id: "email", label: "Email address", type: "text", expr: sql`r.email`, person: true },
    campaignColumn,
    { id: "topic", label: "Topic", type: "text", expr: sql`tp.name`, key: sql`tp.id`, group: true },
    { id: "state", label: "Outcome", type: "text", expr: sql`r.state`, group: true, values: RECIPIENT_STATES },
    { id: "skip_reason", label: "Why skipped", type: "text", expr: sql`r.skip_reason`, group: true, values: SKIP_REASONS },
    variantColumn,
    { id: "sender", label: "Sender", type: "text", expr: sql`sd.from_name`, key: sql`sd.id`, group: true },
    { id: "opens", label: "Opens", type: "number", expr: sql`r.opens`, aggs: ["sum", "avg", "min", "max"] },
    { id: "clicks", label: "Clicks", type: "number", expr: sql`r.clicks`, aggs: ["sum", "avg", "min", "max"] },
  ],
  starts: { columns: ["day", "campaign", "email", "state"], sort: "day" },
};

const ENGAGEMENT_KINDS = ["opened", "clicked", "unsubscribed", "marked_spam"] as const;

const emailEngagement: DatasetDef = {
  id: "email_engagement",
  name: "Emails: opens and clicks",
  about: "One row a person's open, click on a link, unsubscribe or spam mark, from what each send kept.",
  rowWords: "One row a person's first open, each link they clicked, an unsubscribe or a spam mark, on the day of the first.",
  personLevel: true,
  manageOnly: false,
  // The recipients' kept outcomes, never the swept events: a click on two links is two rows, dated at the first click.
  from: sql`(
      SELECT r.campaign_id, r.contact_id, r.email, r.variant, 'opened'::text AS kind, r.first_opened_at AS at, NULL::text AS link_id FROM campaign_recipients r WHERE r.first_opened_at IS NOT NULL
      UNION ALL SELECT r.campaign_id, r.contact_id, r.email, r.variant, 'clicked', r.first_clicked_at, l.link FROM campaign_recipients r CROSS JOIN LATERAL unnest(r.clicked_links) AS l(link) WHERE r.first_clicked_at IS NOT NULL
      UNION ALL SELECT r.campaign_id, r.contact_id, r.email, r.variant, 'unsubscribed', r.unsubscribed_at, NULL FROM campaign_recipients r WHERE r.unsubscribed_at IS NOT NULL
      UNION ALL SELECT r.campaign_id, r.contact_id, r.email, r.variant, 'marked_spam', r.complained_at, NULL FROM campaign_recipients r WHERE r.complained_at IS NOT NULL
    ) r JOIN campaigns cm ON cm.id = r.campaign_id LEFT JOIN campaign_links lk ON lk.id = r.link_id`,
  time: { at: sql`r.at` },
  dayLabel: "Day",
  key: sql`(r.campaign_id || ':' || r.contact_id || ':' || r.kind || ':' || coalesce(r.link_id, ''))`,
  columns: [
    { id: "email", label: "Email address", type: "text", expr: sql`r.email`, person: true },
    campaignColumn,
    { id: "kind", label: "What they did", type: "text", expr: sql`r.kind`, group: true, values: ENGAGEMENT_KINDS },
    { id: "link", label: "Link", type: "text", expr: sql`lk.destination`, key: sql`lk.id`, group: true },
    variantColumn,
  ],
  starts: { columns: ["day", "campaign", "kind", "email"], sort: "day" },
};

export const DATASETS: readonly DatasetDef[] = [people, emailSends, emailEngagement, journeysDataset, pagesDataset, blogDataset, surveysDataset, postsDataset, websiteDataset, mentionsDataset, revenueDataset, adsDataset];

export function datasetOf(id: unknown): DatasetDef | null {
  return DATASETS.find((d) => d.id === id) ?? null;
}
