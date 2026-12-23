import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { MILESTONE_STEP_ROLES } from "@/modules/settings/option-roles";
/** Import-free, so screens read the same lists the service writes by. Rule numbers: see `service.ts`. */

/** The steps every pipeline shares. Text in the database, so a pipeline's own steps need no migration. */
export const LIFECYCLE_STEPS = [
  "outreach_attempted",
  "contacted",
  "discovery_booked",
  "discovery_sat",
  "opportunity",
  "negotiation",
  "won",
  "lost",
] as const;
type LifecycleStep = (typeof LIFECYCLE_STEPS)[number];
export type MilestoneStep = string;

/**
 * An option of a pipeline's list `milestone_step:<pipelineId>`. Its role says where it sits: reaching
 * negotiation, won or lost fills it in; one filled in by negotiation or won stands on the main funnel just
 * before that step; one with no role, or lost, is a route step beside it.
 */
export interface ListedStep {
  key: string;
  label: string;
  role: StepRole | null;
}
export type StepRole = (typeof MILESTONE_STEP_ROLES)[number];

/** `filled_in` is a row written for an earlier step. */
const MILESTONE_PROOFS = [
  "call",
  "meeting",
  "email",
  // Paper of any kind; the name is kept because stored rows and an index use it.
  "nda_paper",
  "stage_move",
  "manual",
  "filled_in",
] as const;
export type MilestoneProof = (typeof MILESTONE_PROOFS)[number];

/**
 * A pipeline's own steps also fill in, by role (`fillsIn`). discovery_sat must never be on a right-hand
 * side: a sat discovery comes only from a meeting.
 */
const FILLS_IN: Partial<Record<LifecycleStep, readonly LifecycleStep[]>> = {
  contacted: ["outreach_attempted"],
  discovery_booked: ["contacted", "outreach_attempted"],
  discovery_sat: ["discovery_booked"],
  won: ["negotiation"],
};

/** A pipeline that lists these hears of its paper; one that does not hears nothing. */
export const paperSteps = (kind: string) => ({ sent: `${kind}_sent`, signed: `${kind}_signed` });

export const isPaperStep = (step: string, kinds: readonly string[]) =>
  kinds.some((kind) => step === paperSteps(kind).sent || step === paperSteps(kind).signed);

/**
 * Carried through, each step once, nearest first: a deal won straight from a proposal counts at every step
 * before. `listed` is the deal's pipeline's steps; a signed document also counts as sent where the
 * pipeline lists both.
 */
export function fillsIn(step: string, listed: readonly ListedStep[] = []): string[] {
  const keys = new Set(listed.map((s) => s.key));
  const next = (from: string): string[] => {
    const signed = /^(.+)_signed$/.exec(from);
    return [
      ...(FILLS_IN[from as LifecycleStep] ?? []),
      ...listed.filter((s) => s.role === from).map((s) => s.key),
      ...(signed && keys.has(`${signed[1]}_sent`) ? [`${signed[1]}_sent`] : []),
    ];
  };
  const out: string[] = [];
  for (let i = -1; i < out.length; i++) {
    for (const n of next(i < 0 ? step : out[i]!)) if (n !== step && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * It counts in the cycle of its opportunity's own row, so an old deal's NDA does not land in a cycle the
 * company began after it. Every step a pipeline lists is one.
 */
export const isDealStep = (step: string) => !LEAD_SIDE.has(step);

/** In order: a group starts at one of these. */
export const MAIN_STEPS = [
  "outreach_attempted",
  "contacted",
  "discovery_booked",
  "discovery_sat",
  "opportunity",
  "negotiation",
  "won",
] as const satisfies readonly LifecycleStep[];
export type MainStep = (typeof MAIN_STEPS)[number];

/** Every other step counts in its opportunity's own cycle (`isDealStep`). */
const LEAD_SIDE: ReadonlySet<string> = new Set(MAIN_STEPS.slice(0, MAIN_STEPS.indexOf("opportunity") + 1));

/** Each pipeline step filled in by negotiation or won goes just before it, in the lists' order. */
export function mainChain(listed: readonly ListedStep[]): string[] {
  const before = (role: StepRole) => [...new Set(listed.filter((s) => s.role === role).map((s) => s.key))];
  return MAIN_STEPS.flatMap((step) => (step === "negotiation" || step === "won" ? [...before(step), step] : [step]));
}

export function routeSteps(listed: readonly ListedStep[]): string[] {
  return [...new Set(listed.filter((s) => s.role !== "negotiation" && s.role !== "won").map((s) => s.key))];
}

/** null when none is on `chain`. */
export function furthestOf(steps: Iterable<string>, chain: readonly string[] = MAIN_STEPS): string | null {
  let best = -1;
  for (const step of steps) best = Math.max(best, chain.indexOf(step));
  return best < 0 ? null : chain[best]!;
}

/**
 * Discovery sat is not here: a click into it proves nothing, so only a move that carries the meeting
 * writes it.
 */
export function leadMoveStep(status: string): LifecycleStep | null {
  return status === STAGE_KEY.attempted || status === STAGE_KEY.reached || status === STAGE_KEY.meeting_booked ? status : null;
}

/** So a screen says the workspace's word for the step. Null for a step not on the lead's side. */
export function leadStageOfStep(step: string): string | null {
  return step === "discovery_sat" ? STAGE_KEY.meeting_held : leadMoveStep(step);
}

/** Won, lost, or negotiation for a stage whose role is negotiation. */
export function dealMoveStep(stage: { role?: string | null; isWon: boolean; isLost: boolean }): LifecycleStep | null {
  if (stage.isWon) return "won";
  if (stage.isLost) return "lost";
  return stage.role === "negotiation" ? "negotiation" : null;
}

/**
 * The earliest row that counts (else the first voided one, to show why it stopped), and the ids of every
 * row that counts, so the line's Void takes them all.
 */
export function stepLines<T extends { id: string; cycle: number; step: string; happenedAt: Date; voided: boolean }>(
  rows: readonly T[],
): Array<{ row: T; more: number; ids: string[] }> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.cycle}:${row.step}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()]
    .map((group) => {
      const sorted = [...group].sort((a, b) => a.happenedAt.getTime() - b.happenedAt.getTime());
      const ids = sorted.filter((r) => !r.voided).map((r) => r.id);
      return { row: sorted.find((r) => !r.voided) ?? sorted[0]!, more: group.length - 1, ids };
    })
    .sort((a, b) => a.row.cycle - b.row.cycle || a.row.happenedAt.getTime() - b.row.happenedAt.getTime());
}
