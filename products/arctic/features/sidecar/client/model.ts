/**
 * UI-facing Sidecar model. This file deliberately contains only view helpers
 * so incoming worker updates are
 * ordered consistently without making the render component stateful or clever.
 */
import type {
  SidecarActionName,
  SidecarArtifact,
  SidecarInsight,
  SidecarPriority,
} from "../types";

export type {
  SidecarArtifact,
  SidecarCertainty,
  SidecarInsight,
  SidecarInsightStatus,
  SidecarSession,
} from "../types";

export type SidecarContextAction = Extract<
  SidecarActionName,
  "capture" | "explore" | "draft_response" | "mark_asked" | "mark_resolved" | "dismiss"
>;

export type SidecarWorkerAction = Exclude<SidecarActionName, SidecarContextAction>;

const PRIORITY_RANK: Record<SidecarPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** Stable director ordering: active before handled, priority before recency. */
export function rankSidecarInsights(insights: readonly SidecarInsight[]): SidecarInsight[] {
  return insights
    .map((insight, index) => ({ insight, index }))
    .sort((a, b) => {
      const activeDelta = Number(a.insight.status !== "active") - Number(b.insight.status !== "active");
      if (activeDelta) return activeDelta;
      const priorityDelta = PRIORITY_RANK[a.insight.priority] - PRIORITY_RANK[b.insight.priority];
      if (priorityDelta) return priorityDelta;
      const timeDelta = Date.parse(b.insight.updatedAt) - Date.parse(a.insight.updatedAt);
      return timeDelta || a.index - b.index;
    })
    .map(({ insight }) => insight);
}

export function firstActiveInsight(insights: readonly SidecarInsight[]): SidecarInsight | null {
  return rankSidecarInsights(insights).find((insight) => insight.status === "active") ?? null;
}

export function artifactBody(artifact: SidecarArtifact): string {
  return artifact.content.trim();
}

export function humanizeSidecarType(type: string): string {
  if (type === "live_prd") return "Live PRD";
  if (type === "prototype_brief") return "Prototype brief";
  return type
    .split("_")
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}
