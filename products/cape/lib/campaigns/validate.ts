import { z } from "zod/v3";
import { DIAL_MODES, POWER_GAP_LIMITS } from "./power";
import { CAP_LIMITS, OUTCOME_CODE_PATTERN, OUTCOME_FLAG_KEYS, OUTCOME_SET_LIMITS, RETRY_LIMITS, RETRY_SYSTEM_OUTCOMES, RING_LIMITS, SYSTEM_OUTCOMES,
  type OutcomeDirection, type OutcomeSetDefinition, type RetryRule } from "./types";

/**
 * Plan 03 P7: what an outcome set, a campaign's retry rules and its settings must be before Cape takes them — the shapes
 * (zod, for the routes) and the rules between fields (`setProblems`, `rulesProblems`). Pure; every problem has a path and
 * words, and the API answers 400 with them.
 */
export interface Problem { path: string; message: string }

const code = z.string().regex(OUTCOME_CODE_PATTERN, "lower-case letters, digits and _ only, starting with a letter");
// A group's code is also its outcomes' category, and the built-in outbound set's second group is `no-contact`: a copy of
// it keeps that code, so a group may also hold `-` (an outcome's code still may not).
const groupCode = z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/, "lower-case letters, digits, _ and - only, starting with a letter");
const label = z.string().trim().min(1).max(OUTCOME_SET_LIMITS.label);
const flags = z.object(Object.fromEntries(OUTCOME_FLAG_KEYS.map(k => [k, z.boolean()])) as Record<typeof OUTCOME_FLAG_KEYS[number], z.ZodBoolean>).strict();
export const outcomeSetDefinition = z.object({
  groups: z.array(z.object({
    code: groupCode, label,
    outcomes: z.array(z.object({
      code, label,
      description: z.string().trim().max(OUTCOME_SET_LIMITS.description).nullable(),
      category: z.string().trim().min(1).max(40),
      hotkey: z.string().regex(/^[0-9a-z]$/).nullable(),
      flags,
    }).strict()).min(1).max(OUTCOME_SET_LIMITS.outcomesPerGroup),
  }).strict()).min(1).max(OUTCOME_SET_LIMITS.groups),
}).strict();

/** The rules between an outcome set's fields. An outbound set must let the agent record "do not call". */
export function setProblems(definition: OutcomeSetDefinition, direction: OutcomeDirection): Problem[] {
  const problems: Problem[] = [];
  const codes = new Set<string>(), groups = new Set<string>(), keys = new Set<string>();
  let total = 0, optOut = 0;
  definition.groups.forEach((g, gi) => {
    if (groups.has(g.code)) problems.push({ path: `groups.${gi}.code`, message: "Each group's code once." });
    groups.add(g.code);
    g.outcomes.forEach((o, oi) => {
      const at = `groups.${gi}.outcomes.${oi}`;
      total++;
      if (codes.has(o.code)) problems.push({ path: `${at}.code`, message: "Each outcome's code once in a set." });
      else if ((SYSTEM_OUTCOMES as readonly string[]).includes(o.code)) problems.push({ path: `${at}.code`, message: "That code is one of Cape's own outcomes." });
      codes.add(o.code);
      if (o.hotkey) {
        if (keys.has(o.hotkey)) problems.push({ path: `${at}.hotkey`, message: "Each key once in a set." });
        keys.add(o.hotkey);
      }
      const f = o.flags;
      if (f.optOut) optOut++;
      if (f.optOut && f.callback) problems.push({ path: `${at}.flags.callback`, message: "An outcome that opts out can’t also book a callback: the person asked not to be called." });
      if (f.optOut && !f.terminal) problems.push({ path: `${at}.flags.terminal`, message: "An outcome that opts out is never called again: tick “never called again”." });
      if (f.machine && f.humanAnswered) problems.push({ path: `${at}.flags.machine`, message: "An answering machine isn’t a person answering." });
      if (f.contact && !f.humanAnswered) problems.push({ path: `${at}.flags.contact`, message: "Reaching the right person means a person answered." });
      if (f.success && !f.contact) problems.push({ path: `${at}.flags.success`, message: "A success needs the right person reached." });
    });
  });
  if (total > OUTCOME_SET_LIMITS.outcomes) problems.push({ path: "groups", message: `At most ${OUTCOME_SET_LIMITS.outcomes} outcomes in a set.` });
  if (direction === "outbound" && !optOut)
    problems.push({ path: "groups", message: "Give agents a way to record “do not call”: at least one outcome must opt out." });
  return problems;
}

const numberKinds = z.array(z.enum(["mobile", "landline", "other", "unknown"])).min(1).max(4).nullable();
export const retryRule = z.object({
  outcomes: z.array(z.string().min(1).max(40)).min(1).max(30),
  numberKinds,
  delaysMinutes: z.array(z.number().int()).min(1).max(RETRY_LIMITS.delays),
  cap: z.number().int().min(1).max(RETRY_LIMITS.maxCap),
  advance: z.boolean(),
}).strict();
export const retryRules = z.array(retryRule).max(RETRY_LIMITS.rules);

/**
 * The rules between a campaign's retry rules and its set: every outcome named is a system outcome a rule may name or a
 * code of the set that can be retried (never terminal, never opt-out); delays within 10 minutes to 30 days; an outcome in
 * two rules only for kinds of number that don't overlap (the first match decides, so an overlap would hide a rule).
 */
export function rulesProblems(rules: readonly RetryRule[], definition: OutcomeSetDefinition, prefix = "rules"): Problem[] {
  const problems: Problem[] = [];
  const outcomes = new Map(definition.groups.flatMap(g => g.outcomes).map(o => [o.code, o]));
  const seen: { code: string; kinds: readonly string[] | null }[] = [];
  rules.forEach((r, ri) => {
    r.outcomes.forEach((c, ci) => {
      const at = `${prefix}.${ri}.outcomes.${ci}`;
      const o = outcomes.get(c);
      if ((RETRY_SYSTEM_OUTCOMES as readonly string[]).includes(c)) { /* a system outcome a rule may name */ }
      else if (c === "invalid-number") problems.push({ path: at, message: "A number not in service is never retried: the lead’s next number is tried." });
      else if (!o) problems.push({ path: at, message: "This campaign’s outcome set has no such outcome." });
      else if (o.flags.optOut || o.flags.terminal) problems.push({ path: at, message: "That outcome is never called again, so no rule can retry it." });
      const clash = seen.find(s => s.code === c && (!s.kinds || !r.numberKinds || s.kinds.some(k => r.numberKinds!.includes(k as never))));
      if (clash) problems.push({ path: at, message: "Another rule already covers this outcome for these numbers." });
      seen.push({ code: c, kinds: r.numberKinds });
    });
    r.delaysMinutes.forEach((d, di) => {
      if (d < RETRY_LIMITS.minDelayMinutes || d > RETRY_LIMITS.maxDelayMinutes)
        problems.push({ path: `${prefix}.${ri}.delaysMinutes.${di}`, message: `Between ${RETRY_LIMITS.minDelayMinutes} minutes and 30 days.` });
    });
  });
  return problems;
}

const cap = (k: keyof typeof CAP_LIMITS) => z.number().int().min(CAP_LIMITS[k][0]).max(CAP_LIMITS[k][1]);
export const campaignCaps = z.object({ lifetime: cap("lifetime"), daily: cap("daily"), rolling24h: cap("rolling24h") }).strict();
const purpose = z.enum(["reply", "service", "sales"]);
const windowProfile = z.enum(["line-hours", "za-cpa"]);
const fields = {
  name: z.string().trim().min(1).max(80),
  numberId: z.string().min(1).max(64).nullable().optional(),
  windowProfile: windowProfile.optional(),
  ringSeconds: z.number().int().min(RING_LIMITS.min).max(RING_LIMITS.max).optional(),
  dialMode: z.enum(DIAL_MODES).optional(),
  powerGapSeconds: z.number().int().min(POWER_GAP_LIMITS.min).max(POWER_GAP_LIMITS.max).optional(),
  outcomeSetId: z.string().min(1).max(64).optional(),
  retryRules: retryRules.optional(),
  caps: campaignCaps.optional(),
};
/** A sales campaign always keeps the SA marketing hours: it can never be on the line's hours alone. */
const salesKeepsTheProfile = (v: { purpose?: string; windowProfile?: string }) => !(v.purpose === "sales" && v.windowProfile === "line-hours");
export const campaignInput = z.object({ ...fields, clientId: z.string().min(1).max(64), purpose }).strict()
  .refine(salesKeepsTheProfile, { path: ["windowProfile"], message: "A sales campaign keeps the South African marketing hours." });
export const campaignPatch = z.object({ ...fields, name: fields.name.optional(), purpose: purpose.optional(), version: z.number().int().min(1) }).strict();
export const campaignState = z.object({ version: z.number().int().min(1), to: z.enum(["active", "paused", "archived"]) }).strict();
export const campaignLists = z.object({ version: z.number().int().min(1), listIds: z.array(z.string().min(1).max(64)).max(50) }).strict();
export const outcomeSetPost = z.object({ name: z.string().trim().min(1).max(OUTCOME_SET_LIMITS.name), definition: outcomeSetDefinition.optional(),
  fromSetId: z.string().min(1).max(64).optional() }).strict().refine(v => !!v.definition || !!v.fromSetId, { path: ["definition"], message: "Give the outcomes, or a set to copy." });
export const outcomeSetPatch = z.object({ version: z.number().int().min(1), name: z.string().trim().min(1).max(OUTCOME_SET_LIMITS.name).optional(),
  definition: outcomeSetDefinition.optional(), archived: z.boolean().optional() }).strict();
export const leadPatch = z.object({ callerNumberId: z.string().min(1).max(64).nullable().optional(),
  release: z.object({ reason: z.string().trim().min(3).max(300) }).strict().optional() }).strict()
  .refine(v => v.callerNumberId !== undefined || !!v.release, { message: "Nothing to change." });
