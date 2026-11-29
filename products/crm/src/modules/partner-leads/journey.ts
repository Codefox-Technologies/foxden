import type { PartnerLeadMove } from "./repository";
import type { PartnerLead } from "./service";
import { isPartnerLeadWorkingStage, PARTNER_LEAD_STATUS_KEY } from "./statuses";

type PartnerLeadStepState = "done" | "current" | "skipped" | "upcoming" | "won" | "lost";

interface PartnerLeadStep {
  /** A working status's key, or "partner" for where it leads. */
  key: string;
  state: PartnerLeadStepState;
  /** When the lead last reached it, or null for a step it never reached. */
  at: Date | null;
  /** How long it stayed (to now for the stage it is in), or null. */
  dwellMs: number | null;
}

/**
 * The partnership lead's journey, its working statuses in the list's order
 * (New → Contacted out of the box) → Partner, from its moves (the audit trail,
 * oldest first): where it has been, when, for how long, and where it stands
 * now. A converted lead ends on Partner; a disqualified one is marked lost at
 * the status it left from. `since` is when it reached the status it is in,
 * which "In this stage" counts from. `working` is `workingStatuses` of the
 * list; a lead at an archived status sees it among them where it stood.
 */
export function partnerLeadJourney(
  status: PartnerLead["status"],
  moves: PartnerLeadMove[],
  now: Date,
  working: readonly string[],
): { steps: PartnerLeadStep[]; since: Date | null } {
  // The latest visit to each stage, and how long it lasted (to the next move).
  const visits = new Map<PartnerLead["status"], { at: Date; dwellMs: number }>();
  moves.forEach((m, i) => {
    const until = moves[i + 1]?.at ?? now;
    visits.set(m.status, { at: m.at, dwellMs: Math.max(0, until.getTime() - m.at.getTime()) });
  });
  const since = visits.get(status)?.at ?? null;
  const { start, converted, disqualified } = PARTNER_LEAD_STATUS_KEY;
  // The working status a decided lead left from: the last one before the decision.
  const left = [...moves].reverse().find((m) => isPartnerLeadWorkingStage(m.status))?.status ?? start;
  // An archived status the lead stands at, or left from, is still a step of its journey.
  const steps = [...working];
  for (const held of [status, left]) if (isPartnerLeadWorkingStage(held) && !steps.includes(held)) steps.push(held);
  // Where the lead stands on the steps: past them all once converted, at the one it left from once disqualified.
  const at = status === converted ? steps.length : steps.indexOf(status === disqualified ? left : status);

  const step = (key: string, i: number): PartnerLeadStep => {
    const visit = visits.get(key);
    const base = { key, at: visit?.at ?? null, dwellMs: visit?.dwellMs ?? null };
    if (i === at) return { ...base, state: status === disqualified ? "lost" : "current" };
    if (i > at) return { ...base, state: "upcoming" };
    // A step the lead has moved past: reached, or skipped on the way. The first is always reached.
    return { ...base, state: i === 0 || visit ? "done" : "skipped" };
  };
  const partner = visits.get(converted);
  return {
    steps: [...steps.map(step), { key: "partner", state: status === converted ? "won" : "upcoming", at: partner?.at ?? null, dwellMs: null }],
    since,
  };
}

export { partnerLeadStageTone } from "./statuses";
