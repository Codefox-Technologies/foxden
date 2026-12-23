import { sql, type SQL } from "drizzle-orm";
import type { ActivityMatch, AnswerTest, TextTest } from "./match";

/**
 * Every value is bound, never written into the statement, and the alias is one of the code's own. Text is compared
 * with `starts_with` and `strpos`, so a `%` or `_` in a rule is only itself.
 */
export type ActivityAlias = "a" | "act";

function textSql(column: SQL, t: TextTest): SQL {
  const text = t.text.toLowerCase();
  if (t.op === "is") return sql`lower(${column}) = ${text}`;
  if (t.op === "starts_with") return sql`starts_with(lower(${column}), ${text})`;
  return sql`strpos(lower(${column}), ${text}) > 0`;
}

function answerSql(column: SQL, a: AnswerTest): SQL {
  switch (a.op) {
    case "any":
      return sql`TRUE`;
    case "is":
      return sql`lower(${column}) = ${a.text.toLowerCase()}`;
    case "is_not":
      return sql`lower(${column}) <> ${a.text.toLowerCase()}`;
    case "contains":
      return sql`strpos(lower(${column}), ${a.text.toLowerCase()}) > 0`;
    case "one_of":
      return sql`lower(${column}) IN ${a.texts.map((t) => t.toLowerCase())}`;
  }
}

/** The one thing a match names in `object_id` (its campaign, form or guide, survey, topic or site), or null for any. */
export function matchObject(m: ActivityMatch): string | null {
  switch (m.kind) {
    case "email_open":
    case "email_click":
      return m.campaign_id;
    case "signup":
      return m.form_id;
    case "form_answer":
      return m.form_id ?? m.guide_id;
    case "guide":
      return m.guide_id;
    case "survey_answer":
      return m.survey_id;
    case "unsubscribed":
      return m.topic_id;
    case "page_view":
    case "site_event":
      return m.site_id;
    case "outreach_reply":
    case "outreach_click":
      return m.sequence_id;
  }
}

export function matchSql(m: ActivityMatch, alias: ActivityAlias = "a"): SQL {
  const col = (name: string) => sql.raw(`${alias}.${name}`);
  const parts: SQL[] = [sql`${col("kind")} = ${m.kind}`];
  const object = (id: string | null) => id && parts.push(sql`${col("object_id")} = ${id}`);
  switch (m.kind) {
    case "email_open":
      object(m.campaign_id);
      break;
    case "email_click":
      object(m.campaign_id);
      if (m.link) parts.push(textSql(col("value"), m.link));
      break;
    case "signup":
      object(m.form_id);
      break;
    case "form_answer":
      object(m.form_id ?? m.guide_id);
      parts.push(sql`${col("key")} = ${m.field}`, answerSql(col("value"), m.answer));
      break;
    case "guide":
      object(m.guide_id);
      parts.push(sql`${col("value")} = ${m.did}`);
      break;
    case "survey_answer":
      object(m.survey_id);
      if (m.band) parts.push(sql`${col("value")} = ${m.band}`);
      break;
    case "unsubscribed":
      object(m.topic_id);
      break;
    case "page_view":
      object(m.site_id);
      parts.push(textSql(col("value"), m.path));
      break;
    case "site_event":
      object(m.site_id);
      parts.push(sql`${col("key")} = ${m.name}`, sql`${col("source")} = ${m.source}`);
      if (m.value) parts.push(textSql(col("value"), m.value));
      break;
    case "outreach_reply":
      object(m.sequence_id);
      if (m.label) parts.push(sql`${col("value")} = ${m.label}`);
      break;
    case "outreach_click":
      object(m.sequence_id);
      if (m.link) parts.push(textSql(col("value"), m.link));
      break;
  }
  return sql`(${sql.join(parts, sql` AND `)})`;
}
