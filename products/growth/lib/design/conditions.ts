import { z } from "zod/v3";
import { describeRules, type RuleGroup } from "@/lib/audience/rules/tree";
import type { FrozenSegment } from "@/lib/journeys/definition";

/** Decided once, when the send starts, and kept on each reader's row. Client-safe. */

export const CONDITION_LIMITS = { perEmail: 5, name: 40 } as const;

const CONDITION_ID = /^c[a-z0-9]{1,8}$/;

export const conditionSchema = z.object({
  id: z.string().regex(CONDITION_ID, "bad_condition_id"),
  name: z.string().trim().min(1, "condition_name").max(CONDITION_LIMITS.name, "condition_name"),
  when: z.discriminatedUnion("kind", [
    // Read on the server (`readRules`), so every field `list_segment_fields` names works.
    z.object({ kind: z.literal("rules"), rules: z.unknown() }),
    z.object({
      kind: z.literal("segment"),
      segment_id: z.string().min(1).max(40),
      frozen: z.object({ name: z.string(), segment_kind: z.enum(["dynamic", "frozen"]), rules: z.unknown().nullable(), at: z.string() }).nullable().optional(),
    }),
  ]),
});

export type ConditionWhen = { kind: "rules"; rules: unknown } | { kind: "segment"; segment_id: string; frozen?: FrozenSegment | null };
export interface EmailCondition {
  id: string;
  name: string;
  when: ConditionWhen;
}

export const blockShowSchema = z.discriminatedUnion("when", [
  z.object({ when: z.literal("matches"), condition: z.string().max(10) }),
  z.object({ when: z.literal("does_not_match"), condition: z.string().max(10) }),
  z.object({ when: z.literal("email_only") }),
]);
/** Absent: everyone. */
export type BlockShow = z.infer<typeof blockShowSchema>;

/** They go to everyone the email goes to: never shown by a condition. */
export const ASK_KINDS: ReadonlySet<string> = new Set(["survey", "review", "referral"]);

export const CONDITION_WORDS = {
  ask: "A survey, a review request and a referral link go to everyone the email goes to: they cannot be shown only to some readers.",
  inColumn: "A block in a column shows wherever its two columns show: choose who sees the two columns instead.",
  missing: (where: string) => `${where} is shown by a condition this email does not have. Choose one of its conditions, or show it to everyone.`,
  unused: (name: string) => `${name} is used by no block.`,
  duplicate: "Two conditions share an id: give each its own.",
  sameName: (name: string) => `Two conditions are called ${name}: give each its own name.`,
  name: `Give each condition a name of 1 to ${CONDITION_LIMITS.name} characters, such as Customers.`,
  id: "A condition's id is c and 1 to 8 lower-case letters or digits, such as c1.",
  tooMany: `An email has at most ${CONDITION_LIMITS.perEmail} conditions.`,
  inUse: (name: string, n: number) => `${name} is used by ${n === 1 ? "a block" : `${n} blocks`}: show ${n === 1 ? "it" : "them"} to everyone first.`,
  decided: "Each person is read again when the send starts.",
} as const;

export function showWords(show: BlockShow | undefined, conditions: readonly Pick<EmailCondition, "id" | "name">[]): string | null {
  if (!show) return null;
  if (show.when === "email_only") return "Email only";
  const name = conditions.find((c) => c.id === show.condition)?.name ?? "a missing condition";
  return show.when === "matches" ? `Only ${name}` : `Everyone but ${name}`;
}

export function conditionRuleWords(c: Pick<EmailCondition, "when">, names: { topic: (id: string) => string; segment: (id: string) => string }): string {
  if (c.when.kind === "segment") return `In the segment ${c.when.frozen?.name ?? names.segment(c.when.segment_id)}`;
  const rules = c.when.rules as RuleGroup | undefined;
  return rules && Array.isArray(rules.rules) ? describeRules(rules, names.topic) : "Rules that cannot be read";
}

export type ShowAs = { met: ReadonlySet<string> } | "every";

/** Absent `as` is a reader who matches no condition; `place: "archive"` leaves out a block that is the email's only. */
export function shownTo(show: BlockShow | undefined, as: ShowAs | undefined, place: "email" | "archive" = "email"): boolean {
  if (!show) return true;
  if (show.when === "email_only") return place !== "archive";
  if (as === "every") return true;
  const met = as?.met.has(show.condition) ?? false;
  return show.when === "matches" ? met : !met;
}

export function nextConditionId(conditions: readonly Pick<EmailCondition, "id">[]): string {
  for (let i = 1; ; i++) if (!conditions.some((c) => c.id === `c${i}`)) return `c${i}`;
}

export function metFor(conditionsMet: readonly string[] | null | undefined, version: string): Set<string> {
  const prefix = `${version}:`;
  return new Set((conditionsMet ?? []).filter((m) => m.startsWith(prefix)).map((m) => m.slice(prefix.length)));
}
