import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { MILESTONE_STEP_ROLES } from "@/modules/settings/option-roles";
/**
 * The steps of the sales cycle and the rules between them (Bastian's PRD of 5
 * October, section 5, Part C). Pure and import-free, so the company page and
 * the tests read the same lists the service writes by.
 */

/**
 * The steps every pipeline shares: the lead side, the opportunity, and the
 * three a deal's stage proves (`dealMoveStep`). Text in the database, so a
 * pipeline's own steps (its list, `ListedStep`) need no migration.
 */
export const LIFECYCLE_STEPS = [
  // The lead side.
  "outreach_attempted",
  "contacted",
  "discovery_booked",
  "discovery_sat",
  "opportunity",
  // The opportunity side.
  "negotiation",
  "won",
  "lost",
] as const;
type LifecycleStep = (typeof LIFECYCLE_STEPS)[number];
/** A step's key: a lifecycle step or one a pipeline's list holds. */
export type MilestoneStep = string;

/**
 * One of a pipeline's own steps (PROC-08, the configuration plan):
 * an option of its list `milestone_step:<pipelineId>`, the steps a person
 * marks by hand on its opportunities. Its role says where it sits: reaching
 * negotiation, won or lost fills it in (rule 3), and one filled in by
 * negotiation or won stands on the main funnel just before that step; one
 * with no role, or lost, is a route step, counted with its share of the
 * opportunities. Codefox's steps (migration 0170) are its data, not code.
 */
export interface ListedStep {
  key: string;
  label: string;
  role: StepRole | null;
}
export type StepRole = (typeof MILESTONE_STEP_ROLES)[number];

/** What proved a step. `filled_in` is a row rule 3 wrote for an earlier step. */
export const MILESTONE_PROOFS = [
  "call",
  "meeting",
  "email",
  // Paper drawn through Fennec and Corsac, of any kind; the name is the NDA's, which came first.
  "nda_paper",
  "stage_move",
  "manual",
  "filled_in",
] as const;
export type MilestoneProof = (typeof MILESTONE_PROOFS)[number];

/**
 * Rule 3: reaching a step fills in the steps before it, in these cases, and
 * the pipeline's own steps whose role is the step reached (`fillsIn`). Rule 4
 * is the absence of discovery_sat on any right-hand side: a sat discovery
 * comes only from a meeting. Rule 5: reaching negotiation says nothing of a
 * route step.
 */
export const FILLS_IN: Partial<Record<LifecycleStep, readonly LifecycleStep[]>> = {
  contacted: ["outreach_attempted"],
  discovery_booked: ["contacted", "outreach_attempted"],
  discovery_sat: ["discovery_booked"],
  won: ["negotiation"],
};

/**
 * The two steps a document of `kind` writes (DEAL-01): sent, and signed. A
 * pipeline that lists them hears of its paper; one that does not hears
 * nothing. Codefox's NDA writes nda_sent and nda_signed this way.
 */
export const paperSteps = (kind: string) => ({ sent: `${kind}_sent`, signed: `${kind}_signed` });

/** Whether a step is one a document of these kinds writes (`paperSteps`), as the Overview's paper line counts them. */
export const isPaperStep = (step: string, kinds: readonly string[]) =>
  kinds.some((kind) => step === paperSteps(kind).sent || step === paperSteps(kind).signed);

/**
 * Every step `step` fills in, carried through, each step once, nearest first:
 * won fills in negotiation, which fills in the pipeline's negotiation step, so
 * a deal won straight from a proposal counts at all three. `listed` is the
 * deal's pipeline's steps; a signed document also counts as sent where its
 * pipeline lists both (`paperSteps`).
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
 * Whether an opportunity proves `step` on its own: it counts in the cycle of
 * that opportunity's own row, so an old deal's NDA or stage move does not land
 * in a cycle the company began after it. Every step a pipeline lists is one.
 */
export const isDealStep = (step: string) => !LEAD_SIDE.has(step);

/** The main funnel every pipeline shares, in order: a group starts at one of these. */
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

/** The lead's side of the log, up to the opportunity: every other step counts in its opportunity's own cycle (`isDealStep`). */
const LEAD_SIDE: ReadonlySet<string> = new Set(MAIN_STEPS.slice(0, MAIN_STEPS.indexOf("opportunity") + 1));

/**
 * The main funnel with the pipelines' own steps on it: each step filled in by
 * negotiation or won just before it, in the lists' order. What "the stage
 * reached" is measured along.
 */
export function mainChain(listed: readonly ListedStep[]): string[] {
  const before = (role: StepRole) => [...new Set(listed.filter((s) => s.role === role).map((s) => s.key))];
  return MAIN_STEPS.flatMap((step) => (step === "negotiation" || step === "won" ? [...before(step), step] : [step]));
}

/** The route steps: the pipelines' own steps off the main funnel, each once, in the lists' order. */
export function routeSteps(listed: readonly ListedStep[]): string[] {
  return [...new Set(listed.filter((s) => s.role !== "negotiation" && s.role !== "won").map((s) => s.key))];
}

/** The furthest step of `chain` (default the shared main funnel) among `steps`, or null when none is on it. */
export function furthestOf(steps: Iterable<string>, chain: readonly string[] = MAIN_STEPS): string | null {
  let best = -1;
  for (const step of steps) best = Math.max(best, chain.indexOf(step));
  return best < 0 ? null : chain[best]!;
}

/**
 * The step a lead's move into `status` proves. Discovery sat is not here: a
 * click into it proves nothing (rule 4), so only a move that carries the
 * meeting writes it.
 */
export function leadMoveStep(status: string): LifecycleStep | null {
  return status === STAGE_KEY.attempted || status === STAGE_KEY.reached || status === STAGE_KEY.meeting_booked ? status : null;
}

/**
 * The lead stage a step on the lead's side is named after, so a screen says the
 * workspace's word for it ("Visit booked", not "Discovery booked"): the stage
 * whose move proves it, and the meeting-held stage for discovery_sat. Null for
 * every other step.
 */
export function leadStageOfStep(step: string): string | null {
  return step === "discovery_sat" ? STAGE_KEY.meeting_held : leadMoveStep(step);
}

/**
 * The step a deal's move into this stage proves, if any: won, lost, or the
 * negotiation step for a stage whose role is negotiation (Anselm, it
 * was the seeded stage's slug).
 */
export function dealMoveStep(stage: { role?: string | null; isWon: boolean; isLost: boolean }): LifecycleStep | null {
  if (stage.isWon) return "won";
  if (stage.isLost) return "lost";
  return stage.role === "negotiation" ? "negotiation" : null;
}

/**
 * One line per cycle and step, for a screen: the earliest row that counts (else
 * the first voided one, to show why it stopped counting), how many more rows
 * the step has, and the ids of every row that counts, which the line's Void
 * voids together so the step stops counting in one go. Every row stays in the
 * log; `list_milestones` returns them all.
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
