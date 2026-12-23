import { sql, type SQL } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format/index.ts";
import type { ContactSource, SuppressionReason } from "@/lib/db/schema";
import { escapeLike, normalizeEmail } from "../email";
import { REASON_COPY, SOURCE_COPY } from "../words";
import { FIELD_WORDS, LIFECYCLES, LIFECYCLE_WORDS, type Lifecycle, type OpKey } from "./words";
import { bandWord } from "@/lib/feedback/words";
import { carries } from "@/lib/feedback/uses";
import { matchWords, type ActivityMatch } from "@/lib/scoring/activity/match";
import { matchSql } from "@/lib/scoring/activity/sql";
import { companyScoreSql, liveCompany } from "@/lib/scoring/companies";
import { LATEST_ANSWERS } from "@/lib/feedback/latest-answers";

/**
 * Every value and key is a bound parameter; no identifier ever comes from a rule. An operator that `negates` another
 * is exactly the contacts the other does not match (a contact with no first name "is not" Ana).
 */

/** `none` takes no value; `since` an optional day; `range` a `{ from, to }` of days; `times` a `{ times, days }`. */
export type ValueKind = "none" | "text" | "texts" | "number" | "day" | "days" | "range" | "since" | "source" | "reason" | "lifecycle" | "activity" | "numbers" | "points_days" | "threshold" | "group" | "people_score" | "times";
export type KeyKind = "none" | "attribute" | "topic" | "campaign" | "form" | "survey" | "stage" | "score_key" | "pampas_question" | "action" | "goal";

export interface OpInput {
  key: string;
  value: unknown;
  now: Date;
}

export interface PhraseInput {
  key: string;
  value: unknown;
  topic: (id: string) => string;
}

export interface OpDef {
  value: ValueKind;
  compile?: (input: OpInput) => SQL;
  negates?: OpKey;
  phrase: (input: PhraseInput) => string;
  /** What it reads is kept no longer. */
  maxDays?: { days: number; why: string };
}

export interface FieldDef {
  key: KeyKind;
  about: string;
  ops: Partial<Record<OpKey, OpDef>>;
  /** Its phrases start with what a person typed (an attribute's name), kept as written mid-sentence. */
  typedFirst?: true;
  /** Offered only while the link to Fennec is on; a rule that names it still reads either way. */
  linked?: true;
  /** Offered to, and saved by, only a person who may see revenue. */
  deals?: true;
}

export { LIFECYCLES, LIFECYCLE_WORDS, type Lifecycle };

const q = (v: unknown) => `“${String(v)}”`;

/**
 * Read from the goal's own row, so a goal changed later is read as it is now; an archived or missing goal reaches
 * nobody.
 */
const goalReached = (goalId: string, since: SQL): SQL => sql`EXISTS (SELECT 1 FROM goals g WHERE g.id = ${goalId} AND g.archived_at IS NULL AND (
  (g.kind = 'event' AND EXISTS (SELECT 1 FROM tracked_events te WHERE te.contact_id = c.id AND te.name = g.event_name AND te.at >= ${since}
     AND (g.prop_key IS NULL OR te.props->>g.prop_key = g.prop_value)))
  OR (g.kind = 'page' AND EXISTS (SELECT 1 FROM site_visits v, unnest(v.paths) AS gp(p) WHERE v.contact_id = c.id AND v.started_at >= ${since}
     AND (CASE WHEN right(g.path_pattern, 1) = '*' THEN starts_with(gp.p, rtrim(g.path_pattern, '*')) ELSE gp.p = g.path_pattern END)))
  OR (g.kind = 'signup' AND EXISTS (SELECT 1 FROM form_signups s WHERE s.contact_id = c.id AND s.created_at >= ${since} AND (g.form_id IS NULL OR s.form_id = g.form_id)))))`;
const text = (v: unknown) => String(v);
const texts = (v: unknown) => (v as string[]).map(String);
const list = (items: string[], last: "or" | "and") => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`);
const day = (v: string) => formatDate(`${v}T00:00:00Z`, { timeZone: "UTC" });
/** In UTC: the calendar every day in a rule is read in. */
const startOf = (v: string, plus = 0): SQL => sql`((${v}::date + ${plus}::int)::timestamp AT TIME ZONE 'UTC')`;
/** With LIKE's own characters taken literally. */
const like = (v: string) => `%${escapeLike(v)}%`;

function textField(column: SQL, label: string, about: string): FieldDef {
  return {
    key: "none",
    about,
    ops: {
      is: { value: "text", compile: ({ value }) => sql`lower(${column}) = lower(${text(value)})`, phrase: ({ value }) => `${label} is ${text(value)}` },
      contains: {
        value: "text",
        compile: ({ value }) => sql`lower(${column}) LIKE lower(${like(text(value))})`,
        phrase: ({ value }) => `${label} contains ${q(value)}`,
      },
      is_empty: { value: "none", negates: "is_not_empty", phrase: () => `No ${label.toLowerCase()}` },
      is_not_empty: { value: "none", compile: () => sql`coalesce(${column}, '') <> ''`, phrase: () => `Has a ${label.toLowerCase()}` },
    },
  };
}

/** Not a test, still in Fennec. */
const onDeal = (extra: SQL): SQL =>
  // `@>`, so the deals' GIN index on contact_fennec_ids serves; `= ANY` cannot.
  sql`EXISTS (SELECT 1 FROM fennec_deals fd WHERE fd.contact_fennec_ids @> ARRAY[c.fennec_contact_id] AND NOT fd.is_test AND fd.gone_at IS NULL AND ${extra})`;
/** A contact not in Fennec has none. */
function lifecycleIs(value: unknown): SQL {
  const won = onDeal(sql`fd.status = 'won'`);
  const open = onDeal(sql`fd.status = 'open'`);
  const any = onDeal(sql`TRUE`);
  const is: Record<Lifecycle, SQL> = {
    customer: won,
    opportunity: sql`(${open} AND NOT ${won})`,
    lost: sql`(${any} AND NOT ${open} AND NOT ${won})`,
    lead: sql`NOT ${any}`,
  };
  return sql`(c.fennec_contact_id IS NOT NULL AND ${is[value as Lifecycle] ?? sql`FALSE`})`;
}

/** An object, a list or null has none. */
const attrText = (key: string): SQL =>
  sql`(CASE WHEN jsonb_typeof(c.attributes -> ${key}::text) IN ('string', 'number', 'boolean') THEN c.attributes ->> ${key}::text END)`;
/** Anything else is no number, so it is neither more nor less than any. */
export const NUMBER_TEXT = "^ *[-+]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][-+]?[0-9]{1,3})? *$";
const attrNumber = (key: string): SQL => sql`(CASE
  WHEN jsonb_typeof(c.attributes -> ${key}::text) = 'number' THEN (c.attributes -> ${key}::text)::numeric
  WHEN jsonb_typeof(c.attributes -> ${key}::text) = 'string' AND (c.attributes ->> ${key}::text) ~ ${NUMBER_TEXT} THEN (c.attributes ->> ${key}::text)::numeric
END)`;
/** What the attributes' index answers, so every positive test starts with it. */
const hasKey = (key: string): SQL => sql`c.attributes ? ${key}::text`;
const compare = (op: SQL) => ({ key, value }: OpInput) => sql`(${hasKey(key)} AND ${attrNumber(key)} ${op} ${String(value)}::numeric)`;

const inState =
  (state: "subscribed" | "unsubscribed" | "pending") =>
  ({ key, value }: OpInput): SQL =>
    sql`EXISTS (SELECT 1 FROM subscriptions rs WHERE rs.contact_id = c.id AND rs.topic_id = ${key} AND rs.state = ${state}${
      typeof value === "string" ? sql` AND rs.since >= ${startOf(value)}` : sql``
    })`;
const since = (value: unknown) => (typeof value === "string" ? ` since ${day(value)}` : "");

const onList = (reason?: string): SQL =>
  sql`EXISTS (SELECT 1 FROM suppressions rx WHERE rx.normalized_email = c.normalized_email AND rx.removed_at IS NULL${reason ? sql` AND rx.reason = ${reason}` : sql``})`;

/** The daily sweep of events never touches `campaign_recipients`. "Was sent" is a message the mail service took. */
const onCampaign =
  (condition: SQL) =>
  ({ key }: OpInput): SQL =>
    sql`EXISTS (SELECT 1 FROM campaign_recipients rr WHERE rr.campaign_id = ${key} AND rr.contact_id = c.id AND ${condition})`;
const WAS_SENT = sql`rr.state IN ('sent', 'delivered', 'bounced', 'complained')`;

/** A lookup without the kind reads every survey as likely-to-recommend. */
type KindLookup = ((id: string) => string) & { kindOf?: (id: string) => "recommend" | "rating" | null };
const bandPhrase =
  (band: "high" | "middle" | "low") =>
  ({ key, topic }: PhraseInput): string =>
    `${bandWord((topic as KindLookup).kindOf?.(key) ?? "recommend", band)} in ${topic(key)}`;
/** Never an answer set aside; an anonymous website answer is nobody's. */
const latestBand =
  (band: "high" | "middle" | "low") =>
  ({ key }: OpInput): SQL =>
    sql`EXISTS (SELECT 1 FROM ${LATEST_ANSWERS} sa WHERE sa.survey_id = ${key} AND sa.contact_id = c.id AND sa.band = ${band})`;
const answeredSurvey = (key: string): SQL => sql`EXISTS (SELECT 1 FROM ${LATEST_ANSWERS} sa WHERE sa.survey_id = ${key} AND sa.contact_id = c.id)`;

/**
 * `<survey_id>:<question key>`, from each contact's newest joined answer that is not set aside; an unjoined answer is
 * nobody's.
 */
const pampasParts = (key: string): [string, string] => {
  const i = key.indexOf(":");
  return i > 0 ? [key.slice(0, i), key.slice(i + 1)] : [key, ""];
};
const newestPampas = (key: string, cond: SQL): SQL => {
  const [survey, question] = pampasParts(key);
  return sql`EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce((SELECT p.answers FROM pampas_survey_answers p WHERE p.survey_id = ${survey} AND p.contact_id = c.id AND p.set_aside_at IS NULL ORDER BY p.submitted_at DESC, p.id DESC LIMIT 1), '[]'::jsonb)) pa WHERE pa->>'key' = ${question} AND pa->'value' <> 'null'::jsonb AND ${cond})`;
};
/** By its label (case ignored) or its id, or these words exactly. */
const pampasIs = (key: string, v: string): SQL => {
  const [survey, question] = pampasParts(key);
  const id = sql`(SELECT po->>'id' FROM surveys ps, jsonb_array_elements(ps.pampas_questions) pq, jsonb_array_elements(coalesce(pq->'options', '[]'::jsonb)) po WHERE ps.id = ${survey} AND pq->>'key' = ${question} AND (po->>'id' = ${v} OR lower(po->>'label') = lower(${v})) LIMIT 1)`;
  // Options come as a list of ids; one given as a bare id is the same answer.
  return sql`(pa->>'value' IN (${v}, coalesce(${id}, ${v}::text)) OR pa->'value' @> jsonb_build_array(coalesce(${id}, ${v}::text)))`;
};
const pampasNumber = (cmp: ">=" | "<=", n: unknown): SQL => sql`(jsonb_typeof(pa->'value') = 'number' AND (pa->>'value')::numeric ${sql.raw(cmp)} ${Number(n)})`;
const pampasPhrase = (words: (value: unknown) => string) => ({ key, value, topic }: PhraseInput): string => `${topic(key)}: ${words(value)}`;

const SOURCE_PHRASE: Record<ContactSource, string> = { added: "Added by hand", import: "Imported", form: "From a subscribe form", fennec: "From Fennec", guide: "Asked for a guide" };

export const FIELDS = {
  search: {
    key: "none",
    about: "Words in the name, address or company together, as the Contacts search reads them",
    ops: {
      contains: {
        value: "text",
        compile: ({ value }) => sql`c.search_text LIKE ${like(text(value).toLowerCase())}`,
        phrase: ({ value }) => `Name, address or company contains ${q(value)}`,
      },
    },
  },
  email: {
    key: "none",
    about: "The address; compared in lower case",
    ops: {
      is: { value: "text", compile: ({ value }) => sql`c.normalized_email = ${normalizeEmail(text(value))}`, phrase: ({ value }) => `Address is ${normalizeEmail(text(value))}` },
      contains: { value: "text", compile: ({ value }) => sql`c.normalized_email LIKE ${like(text(value).toLowerCase())}`, phrase: ({ value }) => `Address contains ${q(value)}` },
      domain_is: {
        value: "text",
        compile: ({ value }) => sql`c.normalized_email LIKE ${`%@${escapeLike(text(value).toLowerCase().replace(/^@/, ""))}`}`,
        phrase: ({ value }) => `Address at ${text(value).toLowerCase().replace(/^@/, "")}`,
      },
    },
  },
  first_name: textField(sql`c.first_name`, FIELD_WORDS.first_name.label, "Given name; compared without regard to case"),
  last_name: textField(sql`c.last_name`, FIELD_WORDS.last_name.label, "Family name; compared without regard to case"),
  company: textField(sql`c.company`, FIELD_WORDS.company.label, "Their company; compared without regard to case"),
  tag: {
    key: "none",
    about: "Tags, each matched exactly as written",
    ops: {
      has: { value: "text", compile: ({ value }) => sql`c.tags @> ARRAY[${text(value)}]::text[]`, phrase: ({ value }) => `Tagged ${text(value)}` },
      has_not: { value: "text", negates: "has", phrase: ({ value }) => `Not tagged ${text(value)}` },
      // Postgres keeps no NUL character: "any of" leaves such a tag out, "all of" is none.
      has_any: {
        value: "texts",
        compile: ({ value }) => {
          const tags = texts(value).filter((t) => !t.includes("\u0000"));
          return tags.length ? sql`c.tags && ARRAY[${sql.join(tags.map((t) => sql`${t}`), sql`, `)}]::text[]` : sql`FALSE`;
        },
        phrase: ({ value }) => `Tagged ${list(texts(value), "or")}`,
      },
      has_all: {
        value: "texts",
        compile: ({ value }) =>
          texts(value).some((t) => t.includes("\u0000")) ? sql`FALSE` : sql`c.tags @> ARRAY[${sql.join(texts(value).map((t) => sql`${t}`), sql`, `)}]::text[]`,
        phrase: ({ value }) => `Tagged ${list(texts(value), "and")}`,
      },
    },
  },
  attribute: {
    key: "attribute",
    about: "Any attribute, by its name in key: text compared without regard to case, numbers as numbers",
    typedFirst: true,
    ops: {
      is: { value: "text", compile: ({ key, value }) => sql`(${hasKey(key)} AND lower(${attrText(key)}) = lower(${text(value)}))`, phrase: ({ key, value }) => `${key} is ${text(value)}` },
      is_not: { value: "text", negates: "is", phrase: ({ key, value }) => `${key} is not ${text(value)}` },
      contains: {
        value: "text",
        compile: ({ key, value }) => sql`(${hasKey(key)} AND lower(${attrText(key)}) LIKE lower(${like(text(value))}))`,
        phrase: ({ key, value }) => `${key} contains ${q(value)}`,
      },
      greater_than: { value: "number", compile: compare(sql`>`), phrase: ({ key, value }) => `${key} more than ${String(value)}` },
      less_than: { value: "number", compile: compare(sql`<`), phrase: ({ key, value }) => `${key} less than ${String(value)}` },
      at_least: { value: "number", compile: compare(sql`>=`), phrase: ({ key, value }) => `${key} at least ${String(value)}` },
      at_most: { value: "number", compile: compare(sql`<=`), phrase: ({ key, value }) => `${key} at most ${String(value)}` },
      is_set: { value: "none", compile: ({ key }) => sql`(${hasKey(key)} AND coalesce(c.attributes ->> ${key}::text, '') <> '')`, phrase: ({ key }) => `Has ${key}` },
      is_not_set: { value: "none", negates: "is_set", phrase: ({ key }) => `No ${key}` },
    },
  },
  source: {
    key: "none",
    about: "How they arrived: added (by hand), import, form or fennec",
    ops: {
      is: { value: "source", compile: ({ value }) => sql`c.source = ${text(value)}`, phrase: ({ value }) => SOURCE_PHRASE[value as ContactSource] },
      is_not: { value: "source", negates: "is", phrase: ({ value }) => `Not ${SOURCE_COPY[value as ContactSource].toLowerCase()}` },
    },
  },
  added: {
    key: "none",
    about: "When they became a contact; days are calendar days in UTC",
    ops: {
      before: { value: "day", compile: ({ value }) => sql`c.created_at < ${startOf(text(value))}`, phrase: ({ value }) => `Added before ${day(text(value))}` },
      after: { value: "day", compile: ({ value }) => sql`c.created_at >= ${startOf(text(value), 1)}`, phrase: ({ value }) => `Added after ${day(text(value))}` },
      between: {
        value: "range",
        compile: ({ value }) => {
          const { from, to } = value as { from: string; to: string };
          return sql`(c.created_at >= ${startOf(from)} AND c.created_at < ${startOf(to, 1)})`;
        },
        phrase: ({ value }) => {
          const { from, to } = value as { from: string; to: string };
          return from === to ? `Added on ${day(from)}` : `Added from ${day(from)} to ${day(to)}`;
        },
      },
      in_last_days: {
        value: "days",
        compile: ({ value, now }) => sql`c.created_at >= ${now.toISOString()}::timestamptz - make_interval(days => ${Number(value)}::int)`,
        phrase: ({ value }) => (value === 1 ? "Added in the last day" : `Added in the last ${String(value)} days`),
      },
    },
  },
  topic: {
    key: "topic",
    about: "Their state on a topic, by its topic_id in key; subscribed, unsubscribed and pending take an optional since day",
    ops: {
      subscribed: { value: "since", compile: inState("subscribed"), phrase: ({ key, value, topic }) => `Subscribed to ${topic(key)}${since(value)}` },
      not_subscribed: {
        value: "none",
        compile: ({ key }) => sql`NOT EXISTS (SELECT 1 FROM subscriptions rs WHERE rs.contact_id = c.id AND rs.topic_id = ${key} AND rs.state = 'subscribed')`,
        phrase: ({ key, topic }) => `Not subscribed to ${topic(key)}`,
      },
      unsubscribed: { value: "since", compile: inState("unsubscribed"), phrase: ({ key, value, topic }) => `Unsubscribed from ${topic(key)}${since(value)}` },
      pending: { value: "since", compile: inState("pending"), phrase: ({ key, value, topic }) => `Waiting to confirm ${topic(key)}${since(value)}` },
      never: {
        value: "none",
        compile: ({ key }) => sql`NOT EXISTS (SELECT 1 FROM subscriptions rs WHERE rs.contact_id = c.id AND rs.topic_id = ${key})`,
        phrase: ({ key, topic }) => `Never subscribed to ${topic(key)} nor left it`,
      },
    },
  },
  do_not_mail: {
    key: "none",
    about: "On the do-not-mail list (yes, no), or on it for one reason",
    ops: {
      yes: { value: "none", compile: () => onList(), phrase: () => "On the do-not-mail list" },
      no: { value: "none", negates: "yes", phrase: () => "Not on the do-not-mail list" },
      reason_is: { value: "reason", compile: ({ value }) => onList(text(value)), phrase: ({ value }) => `On the do-not-mail list: ${REASON_COPY[value as SuppressionReason].toLowerCase()}` },
    },
  },
  archived: {
    key: "none",
    about: "Archived or not; without this field a segment holds only contacts who are not archived",
    ops: {
      yes: { value: "none", compile: () => sql`c.archived_at IS NOT NULL`, phrase: () => "Archived" },
      no: { value: "none", compile: () => sql`c.archived_at IS NULL`, phrase: () => "Not archived" },
    },
  },
  managed_in_fennec: {
    key: "none",
    linked: true,
    about: "Mirrored from Fennec (the CRM) and managed there, or the contact's own here",
    ops: {
      yes: { value: "none", compile: () => sql`c.managed_by = 'fennec'`, phrase: () => "Managed in Fennec" },
      no: { value: "none", compile: () => sql`c.managed_by <> 'fennec'`, phrase: () => "Not managed in Fennec" },
    },
  },
  form: {
    key: "form",
    about: "Signed up through one subscribe form, by its form_id in key, and confirmed (a sign-up still waiting for its confirmation does not count)",
    ops: {
      signed_up: {
        value: "none",
        compile: ({ key }) => sql`EXISTS (SELECT 1 FROM form_signups fs WHERE fs.contact_id = c.id AND fs.form_id = ${key} AND fs.state = 'confirmed')`,
        phrase: ({ key, topic }) => `Signed up through ${topic(key)}`,
      },
      not_signed_up: { value: "none", negates: "signed_up", phrase: ({ key, topic }) => `Did not sign up through ${topic(key)}` },
    },
  },
  campaign: {
    key: "campaign",
    about:
      "What they did with one sent email, by its campaign_id in key: sent it (the mail service took it), clicked in it, " +
      "a recorded open (opens are counted at least: some mail apps open every email), unsubscribed from its link",
    ops: {
      was_sent: { value: "none", compile: onCampaign(WAS_SENT), phrase: ({ key, topic }) => `Was sent ${topic(key)}` },
      not_sent: { value: "none", negates: "was_sent", phrase: ({ key, topic }) => `Was not sent ${topic(key)}` },
      clicked: { value: "none", compile: onCampaign(sql`rr.clicks > 0`), phrase: ({ key, topic }) => `Clicked in ${topic(key)}` },
      not_clicked: { value: "none", negates: "clicked", phrase: ({ key, topic }) => `Did not click in ${topic(key)}` },
      opened: { value: "none", compile: onCampaign(sql`rr.opens > 0`), phrase: ({ key, topic }) => `Has a recorded open of ${topic(key)}` },
      no_open: { value: "none", negates: "opened", phrase: ({ key, topic }) => `Has no recorded open of ${topic(key)}` },
      left: { value: "none", compile: onCampaign(sql`rr.unsubscribed_at IS NOT NULL`), phrase: ({ key, topic }) => `Unsubscribed from ${topic(key)}` },
      capped: { value: "none", compile: onCampaign(sql`rr.capped_at IS NOT NULL`), phrase: ({ key, topic }) => `Was held back from ${topic(key)} by the frequency cap` },
    },
  },
  clicked_any: {
    key: "none",
    about:
      "A click on any email's link in the last N days (in_last_days), or none recorded in them (none_in_last_days). Clicks " +
      "are kept until deleted unless Settings, Sending sets a number of months: a click older than that is not there to find",
    ops: {
      in_last_days: {
        value: "days",
        compile: ({ value, now }) =>
          sql`EXISTS (SELECT 1 FROM campaign_recipients rr WHERE rr.contact_id = c.id AND rr.last_clicked_at >= ${now.toISOString()}::timestamptz - make_interval(days => ${Number(value)}::int))`,
        phrase: ({ value }) => (value === 1 ? "Clicked a link in the last day" : `Clicked a link in the last ${String(value)} days`),
      },
      none_in_last_days: {
        value: "days",
        negates: "in_last_days",
        phrase: ({ value }) => (value === 1 ? "Has no recorded click in the last day" : `Has no recorded click in the last ${String(value)} days`),
      },
    },
  },
  // From a remembered browser joined to them, so it matches nobody whose browser was never remembered and joined.
  site_action: {
    key: "action",
    about:
      "An action on the company's website, by its name in key (list_site_events), in the last N days (in_last_days), none in them " +
      "(none_in_last_days), or at least N times in the last D days (times_in_last_days, value {times: 1 to 100, days: 1 to 365}). " +
      "Matches only known people whose browser was remembered and joined to them",
    ops: {
      in_last_days: {
        value: "days",
        compile: ({ key, value, now }) =>
          sql`EXISTS (SELECT 1 FROM tracked_events te WHERE te.contact_id = c.id AND te.name = ${key} AND te.at >= ${now.toISOString()}::timestamptz - make_interval(days => ${Number(value)}::int))`,
        phrase: ({ key, value }) => (value === 1 ? `Did ${q(key)} on the website in the last day` : `Did ${q(key)} on the website in the last ${String(value)} days`),
        maxDays: { days: 365, why: "a remembered browser's actions are counted back at most a year" },
      },
      none_in_last_days: {
        value: "days",
        negates: "in_last_days",
        phrase: ({ key, value }) => (value === 1 ? `Did not do ${q(key)} on the website in the last day` : `Did not do ${q(key)} on the website in the last ${String(value)} days`),
        maxDays: { days: 365, why: "a remembered browser's actions are counted back at most a year" },
      },
      times_in_last_days: {
        value: "times",
        compile: ({ key, value, now }) => {
          const { times, days } = value as { times: number; days: number };
          return sql`(SELECT count(*) FROM tracked_events te WHERE te.contact_id = c.id AND te.name = ${key} AND te.at >= ${now.toISOString()}::timestamptz - make_interval(days => ${days}::int)) >= ${times}`;
        },
        phrase: ({ key, value }) => {
          const { times, days } = value as { times: number; days: number };
          return `Did ${q(key)} on the website at least ${times === 1 ? "once" : `${times} times`} in the last ${days === 1 ? "day" : `${days} days`}`;
        },
      },
    },
  },
  goal_reached: {
    key: "goal",
    about:
      "A website goal reached, by its goal_id in key (list_goals), in the last N days (in_last_days) or not in them (none_in_last_days): " +
      "an action or a page goal from a remembered browser joined to them, a sign-up goal from their own sign-ups",
    ops: {
      in_last_days: {
        value: "days",
        compile: ({ key, value, now }) => goalReached(key, sql`${now.toISOString()}::timestamptz - make_interval(days => ${Number(value)}::int)`),
        phrase: ({ key, value, topic }) => (value === 1 ? `Reached ${topic(key)} in the last day` : `Reached ${topic(key)} in the last ${String(value)} days`),
        maxDays: { days: 365, why: "a remembered browser's actions are counted back at most a year" },
      },
      none_in_last_days: {
        value: "days",
        negates: "in_last_days",
        phrase: ({ key, value, topic }) => (value === 1 ? `Did not reach ${topic(key)} in the last day` : `Did not reach ${topic(key)} in the last ${String(value)} days`),
        maxDays: { days: 365, why: "a remembered browser's actions are counted back at most a year" },
      },
    },
  },
  survey: {
    key: "survey",
    about:
      "Their answer to one survey, by its survey_id in key (list_surveys): their newest answer in the high band (high: a " +
      "promoter on a 0 to 10 survey), the middle (passive) or the low (low: a detractor); answered (any answer). A longer " +
      "survey in Pampas is read by its first scale question, in answers that arrived since Swift reads it (pampas_answer reads any " +
      "question, in every answer); " +
      "asked_no_answer (sent a round of it, the mail service took it, and never answered). A segment that uses this field " +
      "cannot receive a review request",
    ops: {
      high: { value: "none", compile: latestBand("high"), phrase: bandPhrase("high") },
      middle: { value: "none", compile: latestBand("middle"), phrase: bandPhrase("middle") },
      low: { value: "none", compile: latestBand("low"), phrase: bandPhrase("low") },
      answered: { value: "none", compile: ({ key }) => answeredSurvey(key), phrase: ({ key, topic }) => `Answered ${topic(key)}` },
      asked_no_answer: {
        value: "none",
        compile: ({ key }) =>
          sql`(EXISTS (SELECT 1 FROM campaign_recipients rr JOIN campaigns rc ON rc.id = rr.campaign_id WHERE rr.contact_id = c.id AND rr.state IN ('sent', 'delivered', 'complained') AND rc.frozen IS NOT NULL AND ${carries({ survey: key }, { frozen: true, alias: "rc" })}) AND NOT ${answeredSurvey(key)})`,
        phrase: ({ key, topic }) => `Asked ${topic(key)}, no answer`,
      },
    },
  },
  activity: {
    key: "none",
    about:
      "Something they did, as list_activity_kinds describes a match: did_in_last_days ({ match, days, times }: at least times in the last " +
      "days), did_not_in_last_days (the same, negated), did_ever ({ match })",
    ops: {
      did_in_last_days: {
        value: "activity",
        compile: ({ value, now }) => {
          const v = value as ActivityValue;
          return sql`(SELECT count(*) FROM contact_activity a WHERE a.contact_id = c.id AND a.at >= ${now.toISOString()}::timestamptz - make_interval(days => ${v.days}::int) AND ${matchSql(v.match)}) >= ${v.times}`;
        },
        phrase: ({ value, topic }) => {
          const v = value as ActivityValue;
          return `${matchWords(v.match, namesFrom(topic))}${v.times > 1 ? ` at least ${v.times} times` : ""} in the last ${v.days === 1 ? "day" : `${v.days} days`}`;
        },
      },
      did_not_in_last_days: {
        value: "activity",
        negates: "did_in_last_days",
        phrase: ({ value, topic }) => {
          const v = value as ActivityValue;
          return `Not: ${lowerFirst(matchWords(v.match, namesFrom(topic)))}${v.times > 1 ? ` at least ${v.times} times` : ""} in the last ${v.days === 1 ? "day" : `${v.days} days`}`;
        },
      },
      did_ever: {
        value: "activity",
        compile: ({ value }) => sql`EXISTS (SELECT 1 FROM contact_activity a WHERE a.contact_id = c.id AND ${matchSql((value as ActivityValue).match)})`,
        phrase: ({ value, topic }) => `${matchWords((value as ActivityValue).match, namesFrom(topic))}, ever`,
      },
    },
  },
  score: {
    key: "score_key",
    about: "Their lead score, main in key or an interest group's id (get_scoring): at_least, at_most, between ({ from, to }), rose_by ({ points, days }), no_score. No score counts as 0",
    ops: {
      at_least: { value: "number", compile: ({ key, value }) => sql`${scoreOf(key)} >= ${Number(value)}`, phrase: ({ key, value, topic }) => `${scoreName(key, topic)} at least ${String(value)}` },
      at_most: { value: "number", compile: ({ key, value }) => sql`${scoreOf(key)} <= ${Number(value)}`, phrase: ({ key, value, topic }) => `${scoreName(key, topic)} at most ${String(value)}` },
      between: {
        value: "numbers",
        compile: ({ key, value }) => {
          const { from, to } = value as { from: number; to: number };
          return sql`${scoreOf(key)} BETWEEN ${from} AND ${to}`;
        },
        phrase: ({ key, value, topic }) => {
          const { from, to } = value as { from: number; to: number };
          return `${scoreName(key, topic)} from ${from} to ${to}`;
        },
      },
      rose_by: {
        value: "points_days",
        compile: ({ key, value, now }) => {
          const { points, days } = value as { points: number; days: number };
          const group = key === "main" ? sql`TRUE` : sql`p.group_id = ${key}`;
          return sql`(SELECT coalesce(sum(p.points), 0) FROM point_awards p WHERE p.contact_id = c.id AND p.at >= ${now.toISOString()}::timestamptz - make_interval(days => ${days}::int) AND ${group}) >= ${points}`;
        },
        phrase: ({ key, value, topic }) => {
          const { points, days } = value as { points: number; days: number };
          return `${scoreName(key, topic)} rose by ${points} or more in the last ${days === 1 ? "day" : `${days} days`}`;
        },
      },
      no_score: {
        value: "none",
        compile: ({ key }) => sql`(${scoreOf(key)} = 0 AND NOT EXISTS (SELECT 1 FROM point_awards p WHERE p.contact_id = c.id ${key === "main" ? sql`` : sql`AND p.group_id = ${key}`}))`,
        phrase: ({ key, topic }) => `No ${scoreName(key, topic).toLowerCase()} yet`,
      },
    },
  },
  score_band: {
    key: "none",
    about: "The threshold their main score is in, by its threshold_id (get_scoring): is, is_not, at_or_above (in it or a higher one)",
    ops: {
      is: { value: "threshold", compile: ({ value }) => sql`EXISTS (SELECT 1 FROM contact_scores s WHERE s.contact_id = c.id AND s.score_key = 'main' AND s.band = ${text(value)})`, phrase: ({ value, topic }) => `Is ${topic(text(value))}` },
      is_not: { value: "threshold", negates: "is", phrase: ({ value, topic }) => `Is not ${topic(text(value))}` },
      at_or_above: { value: "threshold", compile: ({ value }) => bandAtOrAbove(text(value)), phrase: ({ value, topic }) => `${topic(text(value))} or above` },
    },
  },
  top_interest: {
    key: "none",
    about: "The interest group their score is highest in (at least 1 point; a tie goes to the group made first), by its group_id (get_scoring): is, is_not",
    ops: {
      is: {
        value: "group",
        compile: ({ value }) => sql`(
          SELECT s.score_key FROM contact_scores s JOIN score_models m ON m.state = 'live'
            JOIN LATERAL jsonb_array_elements(m.model->'groups') WITH ORDINALITY g(v, ord) ON g.v->>'id' = s.score_key
          WHERE s.contact_id = c.id AND round(s.value) >= 1 ORDER BY s.value DESC, g.ord LIMIT 1) IS NOT DISTINCT FROM ${text(value)}`,
        phrase: ({ value, topic }) => `Most interested in ${topic(text(value))}`,
      },
      is_not: { value: "group", negates: "is", phrase: ({ value, topic }) => `Not most interested in ${topic(text(value))}` },
    },
  },
  // A test company or one Fennec no longer has matches nobody. Named apart from `company`, the text a contact carries.
  fennec_company: {
    key: "none",
    linked: true,
    about:
      "Their company in Fennec: id_is (its id there), vertical_is, size_is, location_contains (text), score_at_least (the company score: its people's scores summed), people_at_least ({ people, score }: at least that many people there score at least that), someone_did ({ match, days, times }: someone there did it)",
    ops: {
      id_is: { value: "text", compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`fc.id = ${text(value)}`), phrase: ({ value, topic }) => `Works at ${topic(text(value))}` },
      vertical_is: { value: "text", compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`lower(fc.vertical) = lower(${text(value)})`), phrase: ({ value }) => `Their company's vertical is ${text(value)}` },
      size_is: { value: "text", compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`fc.company_size = ${text(value)}`), phrase: ({ value }) => `Their company's size is ${text(value)}` },
      location_contains: {
        value: "text",
        compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`fc.location ILIKE ${`%${escapeLike(text(value))}%`}`),
        phrase: ({ value }) => `Their company's location contains ${text(value)}`,
      },
      score_at_least: { value: "number", compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`${companyScoreSql(sql`fc.id`)} >= ${Number(value)}`), phrase: ({ value }) => `Their company scores at least ${String(value)}` },
      people_at_least: {
        value: "people_score",
        compile: ({ value }) => {
          const v = value as { people: number; score: number };
          return liveCompany(sql`c.fennec_company_id`, sql`(SELECT count(*) FROM contacts p JOIN contact_scores s ON s.contact_id = p.id AND s.score_key = 'main' WHERE p.fennec_company_id = fc.id AND p.archived_at IS NULL AND round(s.value) >= ${v.score}) >= ${v.people}`);
        },
        phrase: ({ value }) => {
          const v = value as { people: number; score: number };
          return `At least ${v.people} ${v.people === 1 ? "person" : "people"} at their company score ${v.score} or more`;
        },
      },
      someone_did: {
        value: "activity",
        compile: ({ value, now }) => {
          const v = value as ActivityValue;
          return liveCompany(
            sql`c.fennec_company_id`,
            sql`(SELECT count(*) FROM contacts p JOIN contact_activity a ON a.contact_id = p.id WHERE p.fennec_company_id = fc.id AND p.archived_at IS NULL AND a.at >=${now.toISOString()}::timestamptz - make_interval(days => ${v.days}::int) AND ${matchSql(v.match)}) >= ${v.times}`,
          );
        },
        phrase: ({ value, topic }) => {
          const v = value as ActivityValue;
          return `Someone at their company: ${lowerFirst(matchWords(v.match, namesFrom(topic)))} in the last ${v.days === 1 ? "day" : `${v.days} days`}`;
        },
      },
    },
  },
  fennec_company_deals: {
    key: "none",
    linked: true,
    deals: true,
    about: "Their company's deals in Fennec, for a person who may see revenue: is_customer (a won deal), open_at (an open deal at a stage_id, list_fennec_stages)",
    ops: {
      is_customer: {
        value: "none",
        compile: () => liveCompany(sql`c.fennec_company_id`, sql`EXISTS (SELECT 1 FROM fennec_deals fd WHERE fd.company_id = fc.id AND fd.status = 'won' AND NOT fd.is_test AND fd.gone_at IS NULL)`),
        phrase: () => "Their company is a customer",
      },
      open_at: {
        value: "text",
        compile: ({ value }) => liveCompany(sql`c.fennec_company_id`, sql`EXISTS (SELECT 1 FROM fennec_deals fd WHERE fd.company_id = fc.id AND fd.status = 'open' AND fd.stage_id = ${text(value)} AND NOT fd.is_test AND fd.gone_at IS NULL)`),
        phrase: ({ value, topic }) => `Their company has an open deal at ${topic(text(value))}`,
      },
    },
  },
  pampas_answer: {
    key: "pampas_question",
    about:
      "Their newest joined answer to one question of a longer survey in Pampas, by <survey_id>:<question key> in key " +
      "(list_surveys names the questions): is or is_not an option (its label) or words, has_any of options, yes or no, " +
      "at_least or at_most a number, contains words, answered, no_answer. An answer not joined to anyone is nobody's. A " +
      "segment that uses this field cannot receive a review request",
    ops: {
      is: { value: "text", compile: ({ key, value }) => newestPampas(key, pampasIs(key, text(value))), phrase: pampasPhrase((v) => text(v)) },
      is_not: { value: "text", compile: ({ key, value }) => newestPampas(key, sql`NOT ${pampasIs(key, text(value))}`), phrase: pampasPhrase((v) => `not ${text(v)}`) },
      has_any: {
        value: "texts",
        compile: ({ key, value }) => newestPampas(key, sql`(${sql.join(texts(value).map((v) => pampasIs(key, v)), sql` OR `)})`),
        phrase: pampasPhrase((v) => `any of ${list(texts(v), "or")}`),
      },
      yes: { value: "none", compile: ({ key }) => newestPampas(key, sql`pa->'value' = 'true'::jsonb`), phrase: pampasPhrase(() => "yes") },
      no: { value: "none", compile: ({ key }) => newestPampas(key, sql`pa->'value' = 'false'::jsonb`), phrase: pampasPhrase(() => "no") },
      at_least: { value: "number", compile: ({ key, value }) => newestPampas(key, pampasNumber(">=", value)), phrase: pampasPhrase((v) => `${String(v)} or more`) },
      at_most: { value: "number", compile: ({ key, value }) => newestPampas(key, pampasNumber("<=", value)), phrase: pampasPhrase((v) => `${String(v)} or less`) },
      contains: { value: "text", compile: ({ key, value }) => newestPampas(key, sql`pa->>'value' ILIKE ${like(text(value))}`), phrase: pampasPhrase((v) => `contains ${q(v)}`) },
      answered: { value: "none", compile: ({ key }) => newestPampas(key, sql`TRUE`), phrase: ({ key, topic }) => `Answered ${topic(key)}` },
      no_answer: { value: "none", negates: "answered", phrase: ({ key, topic }) => `Did not answer ${topic(key)}` },
    },
  },
  fennec_lifecycle: {
    key: "none",
    linked: true,
    deals: true,
    about: "Where they are in Fennec, by Fennec's own rule over its deals: lead (no deal), opportunity (an open deal, none won), customer (a won deal), lost (only lost deals); a contact not in Fennec is none of them",
    ops: {
      is: { value: "lifecycle", compile: ({ value }) => lifecycleIs(value), phrase: ({ value }) => `Is ${LIFECYCLE_WORDS[value as Lifecycle] ?? String(value)} in Fennec` },
      is_not: {
        value: "lifecycle",
        compile: ({ value }) => sql`(c.fennec_contact_id IS NOT NULL AND NOT ${lifecycleIs(value)})`,
        phrase: ({ value }) => `Is not ${LIFECYCLE_WORDS[value as Lifecycle] ?? String(value)} in Fennec`,
      },
    },
  },
  fennec_deal_stage: {
    key: "stage",
    linked: true,
    deals: true,
    about: "A deal of theirs in Fennec at a stage, by its stage_id in key (list_fennec_stages): open at it now, or moved to it in the last N days",
    ops: {
      open_at: { value: "none", compile: ({ key }) => onDeal(sql`fd.status = 'open' AND fd.stage_id = ${key}`), phrase: ({ key, topic }) => `Has an open deal at ${topic(key)}` },
      not_open_at: { value: "none", negates: "open_at", phrase: ({ key, topic }) => `Has no open deal at ${topic(key)}` },
      entered_in_last_days: {
        value: "days",
        // Stage entries are kept 400 days: a year is what can honestly be asked.
        maxDays: { days: 365, why: "moves are kept a little over a year" },
        compile: ({ key, value, now }) =>
          onDeal(sql`EXISTS (SELECT 1 FROM fennec_deal_stage_entries fe WHERE fe.deal_id = fd.id AND fe.stage_id = ${key} AND fe.entered_at >= ${now.toISOString()}::timestamptz - make_interval(days => ${Number(value)}))`),
        phrase: ({ key, value, topic }) => `A deal of theirs moved to ${topic(key)} in the last ${Number(value) === 1 ? "day" : `${Number(value)} days`}`,
      },
    },
  },
  fennec_lead_stage: {
    key: "none",
    linked: true,
    about: "The stage of their newest lead in Fennec, by its key (list_fennec_stages lead_stages)",
    ops: {
      is: { value: "text", compile: ({ value }) => sql`c.fennec_lead_stage = ${text(value)}`, phrase: ({ value, topic }) => `Lead stage is ${topic(`lead:${text(value)}`)}` },
      is_not: {
        value: "text",
        compile: ({ value }) => sql`(c.fennec_contact_id IS NOT NULL AND c.fennec_lead_stage IS DISTINCT FROM ${text(value)})`,
        phrase: ({ value, topic }) => `Lead stage is not ${topic(`lead:${text(value)}`)}`,
      },
    },
  },
} satisfies Record<keyof typeof FIELD_WORDS, FieldDef>;

export interface ActivityValue {
  match: ActivityMatch;
  days: number;
  times: number;
}
export const scoreOf = (key: string): SQL => sql`round(coalesce((SELECT s.value FROM contact_scores s WHERE s.contact_id = c.id AND s.score_key = ${key}), 0))`;
export const bandAtOrAbove = (thresholdId: string): SQL => sql`EXISTS (
  SELECT 1 FROM contact_scores s, score_models m, jsonb_array_elements(m.model->'thresholds') t
  WHERE s.contact_id = c.id AND s.score_key = 'main' AND m.state = 'live' AND t->>'id' = ${thresholdId} AND round(s.value) >= (t->>'points')::numeric)`;
const scoreName = (key: string, topic: (id: string) => string) => (key === "main" ? "Score" : `${topic(key)} score`);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** A name it does not know is said generically. */
const namesFrom = (topic: (id: string) => string) =>
  new Proxy({} as Record<string, string | undefined>, {
    get: (_t, id) => {
      if (typeof id !== "string") return undefined;
      const name = topic(id);
      return name && name !== id ? name : undefined;
    },
  });

export type FieldKey = keyof typeof FIELDS;

export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[];

export const fieldOf = (name: string): FieldDef | undefined => (Object.hasOwn(FIELDS, name) ? (FIELDS as Record<string, FieldDef>)[name] : undefined);

export const opOf = (field: FieldDef, op: string): OpDef | undefined => (Object.hasOwn(field.ops, op) ? field.ops[op as OpKey] : undefined);
