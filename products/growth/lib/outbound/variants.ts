import type { EmailStep, SequenceDefinition, VariantKey } from "./definition";
import { VARIANT_WORDS } from "./words";

/**
 * Chosen at release by a stable hash of the enrolment id, so the same person always gets the same one, and frozen
 * with them. Nothing picks a winner by itself.
 */

/** FNV-1a: stable everywhere, and spread evenly enough for a split. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export const versionsOf = (step: EmailStep): VariantKey[] => ["a", ...(step.variants ?? []).map((v) => v.key)];

export function variantFor(enrolmentId: string, step: EmailStep): VariantKey {
  const keys = versionsOf(step);
  return keys[hash(`${enrolmentId}:${step.id}`) % keys.length]!;
}

/** Only steps with more than one version are named. */
export function variantsFor(enrolmentId: string, def: SequenceDefinition): Record<string, VariantKey> {
  const out: Record<string, VariantKey> = {};
  for (const step of def.steps) if (step.kind === "email" && step.variants?.length) out[step.id] = variantFor(enrolmentId, step);
  return out;
}

/** The main's subject where it has none. */
export function versionText(step: EmailStep, key: VariantKey): { subject: string | null; body: string } {
  if (key === "a") return { subject: step.subject, body: step.body };
  const v = step.variants?.find((x) => x.key === key);
  return v ? { subject: v.subject ?? step.subject, body: v.body } : { subject: step.subject, body: step.body };
}

export function keepOnly(def: SequenceDefinition, stepId: string, key: VariantKey): SequenceDefinition | { error: string } {
  const step = def.steps.find((s): s is EmailStep => s.id === stepId && s.kind === "email");
  if (!step) return { error: VARIANT_WORDS.noStep };
  if (!versionsOf(step).includes(key)) return { error: VARIANT_WORDS.noVersion(key) };
  const kept = versionText(step, key);
  const copy = structuredClone(def);
  copy.steps = copy.steps.map((s) => (s.id === stepId && s.kind === "email" ? { id: s.id, kind: "email", after_days: s.after_days, thread: s.thread, subject: s.thread === "new" ? kept.subject : null, body: kept.body } : s));
  return copy;
}
