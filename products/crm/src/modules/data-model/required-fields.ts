import { STAGE_KEY } from "@/modules/leads/stage-roles";
/**
 * Required fields (Corwin, the first piece of the validation rules on the
 * Twenty baseline's "wait" list). The `required_fields` setting stores
 * `"<object>.<key>"` for a field required on every record, and
 * `"<object>.<key>@<stage>"` for one required from a stage on: a lead stage's
 * slug, or an opportunity stage's id, which names its pipeline too. This file
 * answers "which fields does a record at this stage need", for the forms and
 * for `enforceRequired`, server and client alike, so it imports nothing.
 */

export interface RequiredRule {
  object: string;
  key: string;
  /** The stage it applies from, or null: always. */
  from: string | null;
}

/** A lead's stages in order. Nurture and Disqualified are off the ladder, so no stage rule reaches them. */
export const LEAD_LADDER = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, STAGE_KEY.converted] as const;

export function requiredRule(entry: string): RequiredRule {
  const [field = "", from] = entry.split("@");
  const dot = field.indexOf(".");
  return { object: field.slice(0, dot), key: field.slice(dot + 1), from: from || null };
}

/** An object's rules, by key. */
export function rulesFor(entries: readonly string[], object: string): Map<string, RequiredRule> {
  return new Map(entries.map(requiredRule).filter((r) => r.object === object).map((r) => [r.key, r]));
}

/**
 * Whether a rule holds at `stage`, on a record whose stages run in `ladder`
 * order (a lead's `LEAD_LADDER`; an opportunity's pipeline, lost stages left
 * out). A stage off the ladder (nurture, disqualified, lost) holds only the
 * rules that apply always.
 */
export function ruleHolds(rule: RequiredRule, stage: string | null | undefined, ladder: readonly string[]): boolean {
  if (!rule.from) return true;
  const at = stage ? ladder.indexOf(stage) : -1;
  const from = ladder.indexOf(rule.from);
  return at >= 0 && from >= 0 && at >= from;
}

/** The keys an object's record at `stage` must hold. With no stage: the ones required always, as a create form starts. */
export function requiredKeys(
  entries: readonly string[],
  object: string,
  stage?: string | null,
  ladder: readonly string[] = [],
): string[] {
  return [...rulesFor(entries, object).values()].filter((r) => ruleHolds(r, stage, ladder)).map((r) => r.key);
}

/** `"<object>.<key>"` for each field a record at `stage` needs, as a form marks them. */
export function requiredNow(entries: readonly string[], object: string, stage?: string | null, ladder?: readonly string[]): string[] {
  return requiredKeys(entries, object, stage, ladder).map((key) => `${object}.${key}`);
}
