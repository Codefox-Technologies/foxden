import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { checkRules } from "@/lib/audience/segments";
import { readRules, type RuleGroup } from "@/lib/audience/rules/tree";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { DbOrTx } from "@/lib/db/client";
import { segments } from "@/lib/db/schema";
import { conditionWhere } from "@/lib/journeys/conditions";
import { DEALS_KEPT, dealConditions } from "@/lib/journeys/stages";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import type { RulesOrSegment } from "@/lib/journeys/definition";
import type { EmailDocument, Problem } from "./document";
import type { EmailCondition, ShowAs } from "./conditions";

/**
 * Read with the segment registry's own reader and journeys' compiler, so a condition and an audience are never read
 * two ways.
 */

const conditionsOf = (doc: Pick<EmailDocument, "settings">): EmailCondition[] => (doc.settings.conditions ?? []) as EmailCondition[];

function asJourneys(c: EmailCondition): RulesOrSegment {
  if (c.when.kind === "segment") return { kind: "segment", segment_id: c.when.segment_id, frozen: c.when.frozen ?? null };
  return { kind: "rules", rules: c.when.rules as RuleGroup };
}

export const DEALS_KEPT_CONDITION = `it reads Fennec's deals, so it stays exactly as it was set: only people who can manage ${HEAD.name} change it or take it out.`;

/**
 * With `deals` (a save by a person), a condition on Fennec's deals is added only by someone who may see revenue, and
 * one already there is kept exactly by anyone else: who sees what would otherwise count people by their deals for
 * someone who may not see them.
 */
export async function checkConditions(dbx: DbOrTx, doc: Pick<EmailDocument, "settings">, deals?: { by: User; before: Pick<EmailDocument, "settings"> | null }): Promise<Problem[]> {
  const problems: Problem[] = [];
  const conditions = conditionsOf(doc);
  const ids = [...new Set(conditions.flatMap((c) => (c.when.kind === "segment" && !c.when.frozen ? [c.when.segment_id] : [])))];
  const rows = ids.length ? await dbx.select({ id: segments.id, name: segments.name, archivedAt: segments.archivedAt }).from(segments).where(inArray(segments.id, ids)) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const before = new Map(deals?.before ? conditionsOf(deals.before).map((c) => [c.id, c]) : []);
  if (deals) {
    // A condition on the deals taken out, or made a segment, is a change to it too.
    for (const was of before.values()) {
      if (was.when.kind !== "rules" || dealConditions(was.when.rules).size === 0) continue;
      const now = conditions.find((c) => c.id === was.id);
      if ((!now || now.when.kind !== "rules") && !(await mayReadRevenue(dbx, deals.by))) problems.push({ sentence: `The condition ${was.name}: ${DEALS_KEPT_CONDITION}`, level: "fix" });
    }
  }
  for (const c of conditions) {
    if (c.when.kind === "rules") {
      const was = before.get(c.id);
      const kept = was?.when.kind === "rules" ? { rules: was.when.rules, on: "save" as const } : undefined;
      const read = await checkRules(dbx, c.when.rules, deals?.by, kept);
      if ("error" in read) problems.push({ sentence: `The condition ${c.name}: ${read.error === DEALS_KEPT ? DEALS_KEPT_CONDITION : read.error}`, level: "fix" });
    } else if (!c.when.frozen) {
      const row = byId.get(c.when.segment_id);
      if (!row) problems.push({ sentence: `The condition ${c.name} reads a segment that is not here: choose another.`, level: "fix" });
      else if (row.archivedAt) problems.push({ sentence: `The condition ${c.name} reads ${row.name}, which is archived: choose a live segment.`, level: "fix" });
    }
  }
  return problems;
}

export async function conditionRules(dbx: DbOrTx, doc: Pick<EmailDocument, "settings">): Promise<Array<{ name: string; rules: RuleGroup }>> {
  const out: Array<{ name: string; rules: RuleGroup }> = [];
  for (const c of conditionsOf(doc)) {
    if (c.when.kind === "rules") {
      const read = readRules(c.when.rules);
      if (!("error" in read)) out.push({ name: c.name, rules: read.rules });
      continue;
    }
    if (c.when.frozen) {
      if (c.when.frozen.rules) out.push({ name: c.name, rules: c.when.frozen.rules });
      continue;
    }
    const [row] = await dbx.select({ rules: segments.rules }).from(segments).where(eq(segments.id, c.when.segment_id)).limit(1);
    const read = row ? readRules(row.rules) : null;
    if (read && !("error" in read)) out.push({ name: c.name, rules: read.rules });
  }
  return out;
}

/** FALSE for one that cannot be read: it holds for nobody. */
export async function conditionSql(dbx: DbOrTx, c: EmailCondition, now: Date): Promise<SQL> {
  if (c.when.kind === "rules" && "error" in readRules(c.when.rules)) return sql`FALSE`;
  const where = await conditionWhere(dbx, asJourneys(c), now);
  return "error" in where ? sql`FALSE` : where;
}

/**
 * A send decides by these, never changed by an edit to the segment. A frozen-list segment keeps its members (rules
 * null).
 */
export async function freezeConditions(dbx: DbOrTx, doc: EmailDocument, now: Date): Promise<EmailDocument> {
  const conditions = conditionsOf(doc);
  const ids = [...new Set(conditions.flatMap((c) => (c.when.kind === "segment" && !c.when.frozen ? [c.when.segment_id] : [])))];
  if (!ids.length) return doc;
  const rows = await dbx.select().from(segments).where(inArray(segments.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const frozen = conditions.map((c) => {
    if (c.when.kind !== "segment" || c.when.frozen) return c;
    const row = byId.get(c.when.segment_id);
    if (!row) return c;
    const read = row.kind === "dynamic" ? readRules(row.rules) : null;
    return { ...c, when: { ...c.when, frozen: { name: row.name, segment_kind: row.kind, rules: read && !("error" in read) ? read.rules : null, at: now.toISOString() } } };
  });
  return { ...doc, settings: { ...doc.settings, conditions: frozen } };
}

export async function matchingNow(dbx: DbOrTx, doc: Pick<EmailDocument, "settings">, contactId: string, now: Date = new Date()): Promise<Set<string>> {
  const conditions = conditionsOf(doc);
  if (!conditions.length) return new Set();
  const columns = await Promise.all(conditions.map(async (c) => sql`(${await conditionSql(dbx, c, now)}) AS ${sql.identifier(c.id)}`));
  const [row] = (await dbx.execute(sql`SELECT ${sql.join(columns, sql`, `)} FROM contacts c WHERE c.id = ${contactId}`)) as unknown as Array<Record<string, boolean>>;
  return new Set(conditions.filter((c) => row?.[c.id] === true).map((c) => c.id));
}

export interface WhoSees {
  id: string;
  name: string;
  matching: number;
  receive: number;
}

export async function whoSeesWhat(dbx: DbOrTx, topicId: string, receiveWhere: SQL, doc: Pick<EmailDocument, "settings">, now: Date = new Date()): Promise<WhoSees[]> {
  const conditions = conditionsOf(doc);
  if (!conditions.length) return [];
  const filters = await Promise.all(conditions.map(async (c) => sql`count(*) FILTER (WHERE ${await conditionSql(dbx, c, now)})::int AS ${sql.identifier(c.id)}`));
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS receive, ${sql.join(filters, sql`, `)}
    FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE ${receiveWhere}`)) as unknown as Array<Record<string, number>>;
  return conditions.map((c) => ({ id: c.id, name: c.name, matching: row?.[c.id] ?? 0, receive: row?.receive ?? 0 }));
}

export interface ShowAsRead {
  as: ShowAs | undefined;
  words: string;
  conditions: string[];
}

export const SHOW_AS_WORDS = {
  none: "No condition (everyone else)",
  every: "Every block",
  nobody: "none of its conditions",
  unknown: (id: string) => `This email has no condition ${id}: its conditions are named in its settings (settings.conditions).`,
  contact: "No contact has that id: list_contacts names them.",
} as const;

/** `contactId` reads which hold for that person now, and wins over `show`. */
export async function readShowAs(dbx: DbOrTx, doc: Pick<EmailDocument, "settings">, input: { show?: unknown; contactId?: string | null; contactName?: string }): Promise<ShowAsRead | { error: string }> {
  const conditions = conditionsOf(doc);
  const nameOf = (id: string) => conditions.find((c) => c.id === id)?.name ?? id;
  if (input.contactId) {
    const met = await matchingNow(dbx, doc, input.contactId);
    const names = [...met].map(nameOf);
    return { as: { met }, words: `As ${input.contactName ?? "this person"}, now: ${names.length ? names.join(", ") : SHOW_AS_WORDS.nobody}`, conditions: names };
  }
  if (input.show === "every") return { as: "every", words: SHOW_AS_WORDS.every, conditions: conditions.map((c) => c.name) };
  if (Array.isArray(input.show) && input.show.length) {
    const ids = input.show.map((s) => String(s));
    const missing = ids.find((id) => !conditions.some((c) => c.id === id));
    if (missing) return { error: SHOW_AS_WORDS.unknown(missing) };
    const names = ids.map(nameOf);
    return { as: { met: new Set(ids) }, words: names.join(", "), conditions: names };
  }
  return { as: undefined, words: SHOW_AS_WORDS.none, conditions: [] };
}

/** Every version a row may be given is decided, since the split comes after. */
export async function metColumns(dbx: DbOrTx, versions: ReadonlyArray<{ key: string; document: Pick<EmailDocument, "settings"> }>, at: Date): Promise<{ columns: SQL; read: (row: Record<string, unknown>) => string[] }> {
  const columns: SQL[] = [];
  const aliases = new Map<string, string>();
  const parts: Array<{ alias: string; met: string }> = [];
  for (const v of versions) {
    for (const c of conditionsOf(v.document)) {
      const same = `${c.id}\0${JSON.stringify(c.when)}`;
      let alias = aliases.get(same);
      if (!alias) {
        alias = `met_${aliases.size}`;
        aliases.set(same, alias);
        columns.push(sql`coalesce((${await conditionSql(dbx, c, at)}), false) AS ${sql.identifier(alias)}`);
      }
      parts.push({ alias, met: `${v.key}:${c.id}` });
    }
  }
  return {
    columns: columns.length ? sql`, ${sql.join(columns, sql`, `)}` : sql``,
    read: (row) => parts.filter((p) => row[p.alias] === true).map((p) => p.met),
  };
}
