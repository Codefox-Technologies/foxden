import { OUTCOME_CODE_PATTERN, type OutcomeFlags } from "@/lib/campaigns/types";

/**
 * A flag brings the flags it implies with it, so the editor can only hold combinations `setProblems`
 * (`lib/campaigns/validate.ts`) accepts.
 */
export function setFlag(flags: OutcomeFlags, key: keyof OutcomeFlags, on: boolean): OutcomeFlags {
  const f = { ...flags, [key]: on };
  if (on) {
    // Someone who asked not to be called is never booked a callback, and a callback outcome is no opt-out.
    if (key === "optOut") { f.terminal = true; f.callback = false; }
    if (key === "callback") f.optOut = false;
    if (key === "success") { f.contact = true; f.humanAnswered = true; }
    if (key === "contact") f.humanAnswered = true;
    if (key === "success" || key === "contact" || key === "humanAnswered") f.machine = false;
    if (key === "machine") { f.humanAnswered = false; f.contact = false; f.success = false; }
  } else {
    if (key === "terminal") f.optOut = false;
    if (key === "humanAnswered") { f.contact = false; f.success = false; }
    if (key === "contact") f.success = false;
  }
  return f;
}

export function codeFrom(label: string, taken: readonly string[]): string {
  let base = label.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = base ? `o_${base}` : "outcome";
  base = base.slice(0, 40).replace(/_+$/, "");
  if (!OUTCOME_CODE_PATTERN.test(base)) base = "outcome";
  let code = base, n = 1;
  while (taken.includes(code)) { n++; const suffix = `_${n}`; code = `${base.slice(0, 40 - suffix.length)}${suffix}`; }
  return code;
}

export function setName(set: { name: string; builtin: string | null }): string {
  return set.builtin === "outbound-p2" ? "Standard outcomes for calls out" : set.builtin === "provisional-m1" ? "Standard outcomes for calls in" : set.name;
}
