import { sql, type SQL } from "drizzle-orm";
import { z } from "zod/v3";
import { CONTACT_SOURCES, SUPPRESSION_REASONS } from "../words";
import { readActivityMatch } from "@/lib/scoring/activity/match";
import { FIELD_KEYS, FIELDS, fieldOf, LIFECYCLES, opOf, type FieldDef, type KeyKind, type OpDef, type ValueKind } from "./fields";
import { EVERYONE, FIELD_WORDS, MATCH_WORDS, OP_WORDS, RULE_LIMITS, type OpKey } from "./words";

/**
 * Every way in is read through `ruleTreeSchema`; `compileRules` turns a valid tree into SQL, every value a bound
 * parameter. The segment's own group may be empty, which is every contact. Unless a condition names `archived`, a
 * segment holds only contacts who are not archived.
 */

export interface RuleCondition {
  field: string;
  key?: string;
  op: string;
  value?: unknown;
}

export interface RuleGroup {
  match: "all" | "any";
  rules: RuleNode[];
}

export type RuleNode = RuleCondition | RuleGroup;

export const isGroup = (node: RuleNode): node is RuleGroup => "rules" in node || "match" in node;

/** Every contact who is not archived. */
export const EMPTY_RULES: RuleGroup = { match: "all", rules: [] };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: string) => DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const textValue = z
  .string({ required_error: "give a value", invalid_type_error: "give the value as text" })
  .trim()
  .min(1, "give a value")
  .max(RULE_LIMITS.value, `keep the value under ${RULE_LIMITS.value} characters`);
const dayValue = z.string({ required_error: "give a day, YYYY-MM-DD", invalid_type_error: "give a day, YYYY-MM-DD" }).refine(isDay, "give a day, YYYY-MM-DD");

const VALUE_SCHEMAS: Record<ValueKind, z.ZodTypeAny> = {
  none: z.null({ invalid_type_error: "takes no value: leave value out" }).optional(),
  text: textValue,
  texts: z
    .array(textValue, { required_error: "give a list of values", invalid_type_error: "give a list of values" })
    .min(1, "give at least one value")
    .max(RULE_LIMITS.values, `give at most ${RULE_LIMITS.values} values`),
  number: z.number({ required_error: "give a number", invalid_type_error: "give a number" }).finite("give a number"),
  day: dayValue,
  days: z
    .number({ required_error: "give a number of days", invalid_type_error: "give a number of days" })
    .int("give a whole number of days")
    .min(1, "give at least one day")
    .max(RULE_LIMITS.days, `give at most ${RULE_LIMITS.days} days`),
  range: z
    .object({ from: dayValue, to: dayValue }, { required_error: "give { from, to }, two days", invalid_type_error: "give { from, to }, two days" })
    .strict()
    .refine((r) => r.from <= r.to, "the first day must come before the last"),
  times: z
    .object(
      {
        times: z.number({ required_error: "give how many times, 1 to 100", invalid_type_error: "give how many times, 1 to 100" }).int("give a whole number of times").min(1, "give at least once").max(100, "give at most 100 times"),
        days: z.number({ required_error: "give a number of days, 1 to 365", invalid_type_error: "give a number of days, 1 to 365" }).int("give a whole number of days").min(1, "give at least one day").max(365, "give at most 365 days"),
      },
      { required_error: "give { times, days }", invalid_type_error: "give { times, days }" },
    )
    .strict(),
  since: dayValue.nullable().optional(),
  source: z.enum(CONTACT_SOURCES as [string, ...string[]], { errorMap: () => ({ message: `give one of ${CONTACT_SOURCES.join(", ")}` }) }),
  reason: z.enum(SUPPRESSION_REASONS as [string, ...string[]], { errorMap: () => ({ message: `give one of ${SUPPRESSION_REASONS.join(", ")}` }) }),
  lifecycle: z.enum(LIFECYCLES as unknown as [string, ...string[]], { errorMap: () => ({ message: `give one of ${LIFECYCLES.join(", ")}` }) }),
  activity: z.unknown().transform((raw, ctx) => {
    const v = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : null) as Record<string, unknown> | null;
    if (!v) {
      ctx.addIssue({ code: "custom", message: "give { match, days, times }: match as list_activity_kinds describes it" });
      return z.NEVER;
    }
    const match = readActivityMatch(v.match);
    if ("error" in match) {
      ctx.addIssue({ code: "custom", message: match.error });
      return z.NEVER;
    }
    const days = v.days === undefined ? 30 : v.days;
    const times = v.times === undefined ? 1 : v.times;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 730) {
      ctx.addIssue({ code: "custom", message: "give days from 1 to 730" });
      return z.NEVER;
    }
    if (typeof times !== "number" || !Number.isInteger(times) || times < 1 || times > 100) {
      ctx.addIssue({ code: "custom", message: "give times from 1 to 100" });
      return z.NEVER;
    }
    return { match, days, times };
  }),
  numbers: z
    .object({ from: z.number().finite(), to: z.number().finite() }, { required_error: "give { from, to }, two numbers", invalid_type_error: "give { from, to }, two numbers" })
    .strict()
    .refine((r) => r.from <= r.to, "the first number must not be above the second"),
  points_days: z
    .object(
      { points: z.number().int().min(1).max(100_000), days: z.number().int().min(1).max(365) },
      { required_error: "give { points, days }", invalid_type_error: "give { points, days }: points from 1, days from 1 to 365" },
    )
    .strict(),
  threshold: z
    .string({ required_error: "give a threshold_id (get_scoring)", invalid_type_error: "give a threshold_id (get_scoring)" })
    .regex(/^sth_[A-Za-z0-9]{16}$/, "give a threshold_id (get_scoring)"),
  group: z
    .string({ required_error: "give an interest group's group_id (get_scoring)", invalid_type_error: "give an interest group's group_id (get_scoring)" })
    .regex(/^sgp_[A-Za-z0-9]{16}$/, "give an interest group's group_id (get_scoring)"),
  people_score: z
    .object(
      { people: z.number().int().min(1).max(10_000), score: z.number().int().min(-100_000).max(100_000) },
      { required_error: "give { people, score }", invalid_type_error: "give { people, score }: people from 1, score a whole number" },
    )
    .strict(),
};

const KEY_SCHEMAS: Record<Exclude<KeyKind, "none">, z.ZodTypeAny> = {
  attribute: z
    .string({ required_error: "name the attribute in key", invalid_type_error: "name the attribute in key" })
    .trim()
    .min(1, "name the attribute in key")
    .max(RULE_LIMITS.key, `keep the attribute's name under ${RULE_LIMITS.key} characters`),
  topic: z
    .string({ required_error: "name the topic in key (its topic_id)", invalid_type_error: "name the topic in key (its topic_id)" })
    .trim()
    .min(1, "name the topic in key (its topic_id)")
    .max(80, "name the topic in key (its topic_id)"),
  campaign: z
    .string({ required_error: "name the email in key (its campaign_id)", invalid_type_error: "name the email in key (its campaign_id)" })
    .trim()
    .min(1, "name the email in key (its campaign_id)")
    .max(80, "name the email in key (its campaign_id)"),
  form: z
    .string({ required_error: "name the form in key (its form_id)", invalid_type_error: "name the form in key (its form_id)" })
    .trim()
    .min(1, "name the form in key (its form_id)")
    .max(80, "name the form in key (its form_id)"),
  survey: z
    .string({ required_error: "name the survey in key (its survey_id)", invalid_type_error: "name the survey in key (its survey_id)" })
    .trim()
    .min(1, "name the survey in key (its survey_id)")
    .max(80, "name the survey in key (its survey_id)"),
  score_key: z
    .string({ required_error: "name the score in key: main, or a group_id (get_scoring)", invalid_type_error: "name the score in key: main, or a group_id (get_scoring)" })
    .regex(/^(main|sgp_[A-Za-z0-9]{16})$/, "name the score in key: main, or a group_id (get_scoring)"),
  action: z
    .string({ required_error: "name the action in key, as the site sends it (list_site_events)", invalid_type_error: "name the action in key, as the site sends it (list_site_events)" })
    .trim()
    .min(1, "name the action in key, as the site sends it (list_site_events)")
    .max(60, "an action's name is at most 60 characters"),
  goal: z
    .string({ required_error: "name the goal in key (its goal_id)", invalid_type_error: "name the goal in key (its goal_id)" })
    .trim()
    .min(1, "name the goal in key (its goal_id)")
    .max(80, "name the goal in key (its goal_id)"),
  stage: z
    .string({ required_error: "name the stage in key (its stage_id, list_fennec_stages)", invalid_type_error: "name the stage in key (its stage_id, list_fennec_stages)" })
    .trim()
    .min(1, "name the stage in key (its stage_id, list_fennec_stages)")
    .max(120, "name the stage in key (its stage_id, list_fennec_stages)"),
  pampas_question: z
    .string({ required_error: "name the question in key: <survey_id>:<question key> (list_surveys)", invalid_type_error: "name the question in key: <survey_id>:<question key> (list_surveys)" })
    .trim()
    .regex(/^svy_[A-Za-z0-9]{1,40}:[a-z][a-z0-9_]{0,63}$/, "name the question in key: <survey_id>:<question key> (list_surveys)"),
};

/** As `<survey_id>:<question key>`. */
export function pampasQuestionKeys(tree: RuleGroup): string[] {
  return keysOf(tree, "pampas_answer");
}

const opsOf = (field: FieldDef) => Object.keys(field.ops).join(", ");

const conditionSchema: z.ZodType<RuleCondition, z.ZodTypeDef, unknown> = z
  .object(
    {
      field: z.string({ required_error: "name a field", invalid_type_error: "name a field" }),
      key: z.unknown().optional(),
      op: z.string({ required_error: "name an op", invalid_type_error: "name an op" }),
      value: z.unknown().optional(),
    },
    { invalid_type_error: "give a condition { field, op, value } or a group { match, rules }" },
  )
  .strict("a condition holds only field, key, op and value")
  .transform((c, ctx) => {
    const field = fieldOf(c.field);
    if (!field) {
      ctx.addIssue({ code: "custom", path: ["field"], message: `there is no field called "${c.field}": use one of ${FIELD_KEYS.join(", ")}` });
      return z.NEVER;
    }
    const label = FIELD_WORDS[c.field as keyof typeof FIELD_WORDS].label;
    const op = opOf(field, c.op);
    if (!op) {
      ctx.addIssue({ code: "custom", path: ["op"], message: `${label} cannot be compared with "${c.op}": use ${opsOf(field)}` });
      return z.NEVER;
    }
    let key: string | undefined;
    if (field.key === "none") {
      if (c.key !== undefined && c.key !== null) {
        ctx.addIssue({ code: "custom", path: ["key"], message: `${label} takes no key: leave key out` });
        return z.NEVER;
      }
    } else {
      const parsed = KEY_SCHEMAS[field.key].safeParse(c.key);
      if (!parsed.success) {
        ctx.addIssue({ code: "custom", path: ["key"], message: `${label}: ${parsed.error.issues[0]!.message}` });
        return z.NEVER;
      }
      key = parsed.data as string;
    }
    const value = VALUE_SCHEMAS[op.value].safeParse(c.value);
    if (!value.success) {
      ctx.addIssue({ code: "custom", path: ["value"], message: `${label} ${OP_WORDS[c.op as OpKey]}: ${value.error.issues[0]!.message}` });
      return z.NEVER;
    }
    if (op.maxDays && typeof value.data === "number" && value.data > op.maxDays.days) {
      ctx.addIssue({ code: "custom", path: ["value"], message: `${label} ${OP_WORDS[c.op as OpKey]}: give at most ${op.maxDays.days} days (${op.maxDays.why})` });
      return z.NEVER;
    }
    const out: RuleCondition = { field: c.field, op: c.op };
    if (key !== undefined) out.key = key;
    if (value.data !== undefined && value.data !== null) out.value = value.data;
    return out;
  });

const groupSchema: z.ZodType<RuleGroup, z.ZodTypeDef, unknown> = z.lazy(() =>
  z
    .object(
      {
        match: z.enum(["all", "any"], { errorMap: () => ({ message: 'a group\'s match is "all" or "any"' }) }),
        rules: z.array(nodeSchema, { required_error: "a group holds its rules in rules", invalid_type_error: "a group holds its rules in rules, a list" }),
      },
      { invalid_type_error: "give a group { match, rules }" },
    )
    .strict("a group holds only match and rules"),
);

/** A group when it says `match` or `rules`, else a condition: each is read by its own schema. */
const nodeSchema: z.ZodType<RuleNode, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.unknown().transform((v, ctx) => {
    const group = typeof v === "object" && v !== null && ("match" in v || "rules" in v);
    const parsed = (group ? groupSchema : conditionSchema).safeParse(v);
    if (parsed.success) return parsed.data as RuleNode;
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
    return z.NEVER;
  }),
);

export function measure(tree: RuleGroup): { depth: number; conditions: number; groups: number } {
  let depth = 0;
  let conditions = 0;
  let groups = 0;
  const walk = (g: RuleGroup, d: number) => {
    groups++;
    depth = Math.max(depth, d);
    for (const n of g.rules) {
      if (isGroup(n)) walk(n, d + 1);
      else conditions++;
    }
  };
  walk(tree, 1);
  return { depth, conditions, groups: groups - 1 };
}

export const ruleTreeSchema = groupSchema.superRefine((tree, ctx) => {
  const size = measure(tree);
  if (size.depth > RULE_LIMITS.depth) {
    ctx.addIssue({ code: "custom", message: `Groups nest at most ${RULE_LIMITS.depth} deep, the segment's own counted: move the deepest group up a level.` });
  }
  if (size.conditions > RULE_LIMITS.conditions) ctx.addIssue({ code: "custom", message: `A segment holds at most ${RULE_LIMITS.conditions} conditions: it has ${size.conditions}.` });
  if (size.groups > RULE_LIMITS.groups) ctx.addIssue({ code: "custom", message: `A segment holds at most ${RULE_LIMITS.groups} groups: it has ${size.groups}.` });
  const empty = (g: RuleGroup, path: (string | number)[]) => {
    g.rules.forEach((n, i) => {
      if (!isGroup(n)) return;
      if (n.rules.length === 0) ctx.addIssue({ code: "custom", path: [...path, "rules", i], message: "a group holds at least one rule: add one, or remove the group" });
      else empty(n, [...path, "rules", i]);
    });
  };
  empty(tree, []);
});

/** Counted from 1 through the groups, as the builder draws them. */
function placeOf(path: (string | number)[]): string | null {
  const at = path.filter((p): p is number => typeof p === "number").map((n) => n + 1);
  return at.length ? `Rule ${at.join(".")}` : null;
}

export function readRules(raw: unknown): { rules: RuleGroup } | { error: string } {
  if (raw === undefined || raw === null) return { error: "Give the rules: { match, rules }." };
  const parsed = ruleTreeSchema.safeParse(raw);
  if (parsed.success) return { rules: parsed.data };
  const issue = parsed.error.issues[0]!;
  const place = placeOf(issue.path);
  const message = issue.message.charAt(0).toUpperCase() + issue.message.slice(1);
  return { error: `${place ? `${place}: ${message}` : message}${/[.:]$/.test(message) ? "" : "."}` };
}

export function mentions(tree: RuleGroup, field: string): boolean {
  return tree.rules.some((n) => (isGroup(n) ? mentions(n, field) : n.field === field));
}

export function topicIds(tree: RuleGroup): string[] {
  return keysOf(tree, "topic");
}

export function campaignIds(tree: RuleGroup): string[] {
  return keysOf(tree, "campaign");
}

export function surveyIds(tree: RuleGroup): string[] {
  return keysOf(tree, "survey");
}

export function goalIds(tree: RuleGroup): string[] {
  return keysOf(tree, "goal_reached");
}

export function stageIds(tree: RuleGroup): string[] {
  return keysOf(tree, "fennec_deal_stage");
}

export function leadStageKeys(tree: RuleGroup): string[] {
  return tree.rules.flatMap((n) => (isGroup(n) ? leadStageKeys(n) : n.field === "fennec_lead_stage" && typeof n.value === "string" ? [n.value] : []));
}

/** Only a person who may see revenue saves one. */
export function readsDeals(tree: RuleGroup): boolean {
  return tree.rules.some((n) => (isGroup(n) ? readsDeals(n) : Boolean((FIELDS[n.field as keyof typeof FIELDS] as FieldDef | undefined)?.deals)));
}

export function formIds(tree: RuleGroup): string[] {
  return keysOf(tree, "form");
}

function keysOf(tree: RuleGroup, field: string): string[] {
  const out = new Set<string>();
  const walk = (g: RuleGroup) => {
    for (const n of g.rules) {
      if (isGroup(n)) walk(n);
      else if (n.field === field && n.key) out.add(n.key);
    }
  };
  walk(tree);
  return [...out];
}

/** Postgres keeps it in no text, so a key or a value holding one names nothing stored. */
export const holdsNul = (s: unknown): boolean => typeof s === "string" && s.includes("\u0000");

/**
 * The operator's own, or the opposite of the one it negates (a null is false first, so the two split every contact
 * between them). A NUL character matches nothing, rather than reaching the database.
 */
function compileCondition(c: RuleCondition, now: Date): SQL {
  const field = FIELDS[c.field as keyof typeof FIELDS] as FieldDef;
  const op = field.ops[c.op as OpKey] as OpDef;
  const scalars = [c.key, c.value, ...(c.value && typeof c.value === "object" && !Array.isArray(c.value) ? Object.values(c.value) : [])];
  const positive = (def: OpDef): SQL => {
    if (scalars.some(holdsNul)) return sql`FALSE`;
    return def.compile!({ key: c.key ?? "", value: c.value, now });
  };
  if (op.negates) return sql`NOT coalesce(${positive(field.ops[op.negates] as OpDef)}, FALSE)`;
  return sql`(${positive(op)})`;
}

function compileGroup(g: RuleGroup, now: Date): SQL {
  if (g.rules.length === 0) return sql`TRUE`;
  const parts = g.rules.map((n) => (isGroup(n) ? compileGroup(n, now) : compileCondition(n, now)));
  return sql`(${sql.join(parts, g.match === "all" ? sql` AND ` : sql` OR `)})`;
}

/** A valid tree only (`readRules`' answer). `now` is the clock "in the last N days" counts back from. */
export function compileRules(tree: RuleGroup, opts: { now?: Date } = {}): SQL {
  const now = opts.now ?? new Date();
  const rules = compileGroup(tree, now);
  return mentions(tree, "archived") ? rules : sql`(c.archived_at IS NULL AND ${rules})`;
}

export function describeCondition(c: RuleCondition, topic: (id: string) => string): string {
  const field = FIELDS[c.field as keyof typeof FIELDS] as FieldDef;
  return (field.ops[c.op as OpKey] as OpDef).phrase({ key: c.key ?? "", value: c.value, topic });
}

export interface RuleLine {
  text: string;
  rules?: RuleLine[];
}
export function ruleLines(tree: RuleGroup, topic: (id: string) => string): RuleLine {
  return { text: MATCH_WORDS[tree.match].label, rules: tree.rules.map((n) => (isGroup(n) ? ruleLines(n, topic) : { text: describeCondition(n, topic) })) };
}

export function describeRules(tree: RuleGroup, topic: (id: string) => string): string {
  if (tree.rules.length === 0) return EVERYONE;
  // Unless it starts with what a person typed (an attribute's name).
  let first = true;
  const phrase = (c: RuleCondition) => {
    const s = describeCondition(c, topic);
    const keep = first || (FIELDS[c.field as keyof typeof FIELDS] as FieldDef).typedFirst;
    first = false;
    return keep || !/^[A-Z][a-z]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
  };
  const part = (g: RuleGroup, nested: boolean): string => {
    const items = g.rules.map((n) => (isGroup(n) ? part(n, true) : phrase(n)));
    const join = MATCH_WORDS[g.match].join;
    const said = items.length <= 1 ? items.join("") : g.match === "all" && !nested ? `${items.slice(0, -1).join(", ")} ${join} ${items.at(-1)}` : items.join(` ${join} `);
    return nested && items.length > 1 ? `(${said})` : said;
  };
  const said = part(tree, false);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

export function fieldCatalogue(opts: { fennec?: boolean; deals?: boolean } = {}) {
  // A field of the link to Fennec is offered only while it is on; one that reads Fennec's deals only to a person who
  // may see revenue.
  return FIELD_KEYS.filter((name) => (opts.fennec || !(FIELDS[name] as FieldDef).linked) && (opts.deals || !(FIELDS[name] as FieldDef).deals)).map((name) => {
    const field = FIELDS[name] as FieldDef;
    return {
      field: name,
      label: FIELD_WORDS[name].label,
      group: FIELD_WORDS[name].group,
      key: field.key,
      about: field.about,
      ops: Object.entries(field.ops).map(([op, def]) => ({ op, label: OP_WORDS[op as OpKey], value: (def as OpDef).value })),
    };
  });
}

export type FieldCatalogue = ReturnType<typeof fieldCatalogue>;
