import type { RuleConditions } from "@/db/schema";

export interface Place {
  pipelineSlug?: string | null;
  stageSlug?: string | null;
  /** The stage's role (`roleOf`). */
  stageRole?: string | null;
}

export function placeMatches(conditions: RuleConditions, at: Place): boolean {
  if (conditions.pipelineSlug && conditions.pipelineSlug !== at.pipelineSlug) return false;
  if (conditions.stageSlug && conditions.stageSlug !== at.stageSlug) return false;
  if (conditions.toStageSlug && conditions.toStageSlug !== at.stageSlug) return false;
  if (conditions.stageRole && conditions.stageRole !== at.stageRole) return false;
  if (conditions.toStageRole && conditions.toStageRole !== at.stageRole) return false;
  return true;
}
