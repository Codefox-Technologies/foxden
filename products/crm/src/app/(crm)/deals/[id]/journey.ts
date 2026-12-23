import { journeySteps, stageTrail, type JourneyStep, type TrailStep } from "@/modules/leads/detail-summary";
import type { LeadStageMove } from "@/modules/leads/stage-history";

interface JourneyStage {
  id: string;
  isWon: boolean;
  isLost: boolean;
  /** On the journey only where the deal went through it, never as a step still ahead. */
  archived?: boolean;
}

/** One `deal.stage_changed` audit row. */
interface DealMove {
  id: string;
  at: Date;
  from: string | null;
  to: string;
  actorName: string | null;
}

/**
 * From the audit trail: the open stages (passed, current, skipped, ahead), the outcome when closed, and
 * the stage it was lost from. Uses the lead page's `stageTrail` and `journeySteps`, keyed by stage id
 * instead of a status.
 */
export function dealJourney(input: {
  /** In pipeline order. */
  stages: readonly JourneyStage[];
  moves: readonly DealMove[];
  createdAt: Date;
  currentStageId: string;
  now?: Date;
}): {
  steps: JourneyStep[];
  trail: TrailStep[];
  outcome: { stageId: string; won: boolean; at: Date } | null;
  lostFrom: string | null;
} {
  const moves: LeadStageMove[] = input.moves.map((m) => ({
    id: m.id,
    at: m.at,
    from: m.from,
    to: m.to,
    actorUserId: null,
    actorName: m.actorName,
    source: null,
    detail: {},
  }));
  const trail = stageTrail({ moves, createdAt: input.createdAt, currentStage: input.currentStageId, now: input.now });
  const open = input.stages.filter((s) => !s.isWon && !s.isLost).map((s) => s.id);
  // An archived stage the deal passed through keeps its place in the pipeline's order, which can be after
  // the current stage; it is history there, not a step to come.
  const archived = new Set(input.stages.filter((s) => s.archived).map((s) => s.id));
  const steps = journeySteps(trail, open, input.currentStageId).filter((step) => !(archived.has(step.stage) && step.state === "upcoming"));
  const closed = input.stages.find((s) => s.id === input.currentStageId && (s.isWon || s.isLost));
  const last = trail[trail.length - 1];
  const before = trail[trail.length - 2];
  return {
    steps,
    trail,
    outcome: closed && last ? { stageId: closed.id, won: closed.isWon, at: last.at } : null,
    lostFrom: closed?.isLost && before && open.includes(before.stage) ? before.stage : null,
  };
}

/** jsonb is whatever was written: read the stage id, never cast it. */
export function stageIdOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const id = (value as { stageId?: unknown }).stageId;
  return typeof id === "string" ? id : null;
}
