import { STAGE_KEY } from "@/modules/leads/stage-roles";
/**
 * Imports nothing: the forms and `enforceRequired` both ask it. `"<object>.<key>"` is required always;
 * `"<object>.<key>@<stage>"` from a stage on, a lead stage's slug or an opportunity stage's id.
 */

export interface RequiredRule {
  object: string;
  key: string;
  /** The stage it applies from, or null: always. */
  from: string | null;
}

/** Nurture and Disqualified are off the ladder, so no stage rule reaches them. */
export const LEAD_LADDER = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, STAGE_KEY.converted] as const;

export function requiredRule(entry: string): RequiredRule {
  const [field = "", from] = entry.split("@");
  const dot = field.indexOf(".");
  return { object: field.slice(0, dot), key: field.slice(dot + 1), from: from || null };
}

export function rulesFor(entries: readonly string[], object: string): Map<string, RequiredRule> {
  return new Map(entries.map(requiredRule).filter((r) => r.object === object).map((r) => [r.key, r]));
}

/**
 * `ladder` is a lead's `LEAD_LADDER`, or an opportunity's pipeline without its lost stages. A stage off
 * the ladder holds only the rules that apply always.
 */
export function ruleHolds(rule: RequiredRule, stage: string | null | undefined, ladder: readonly string[]): boolean {
  if (!rule.from) return true;
  const at = stage ? ladder.indexOf(stage) : -1;
  const from = ladder.indexOf(rule.from);
  return at >= 0 && from >= 0 && at >= from;
}

/** With no stage: the ones required always, as a create form starts. */
export function requiredKeys(
  entries: readonly string[],
  object: string,
  stage?: string | null,
  ladder: readonly string[] = [],
): string[] {
  return [...rulesFor(entries, object).values()].filter((r) => ruleHolds(r, stage, ladder)).map((r) => r.key);
}

/** `"<object>.<key>"` for each field, as a form marks them. */
export function requiredNow(entries: readonly string[], object: string, stage?: string | null, ladder?: readonly string[]): string[] {
  return requiredKeys(entries, object, stage, ladder).map((key) => `${object}.${key}`);
}
