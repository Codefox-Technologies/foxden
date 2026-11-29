/** Lifecycle of the internal live-call operator console. */
export type SidecarStatus =
  | "idle"
  | "queued"
  | "analyzing"
  | "ready"
  | "paused"
  | "failed";

/** The claim an insight makes. `kind` is server-assigned from its output bucket. */
export type SidecarInsightKind =
  | "next_question"
  | "objection"
  | "scope_gap"
  | "decision"
  | "assumption"
  | "contradiction";

/** How directly the conversation supports an insight. */
export type SidecarCertainty = "detected" | "inferred" | "predicted" | "generated";
export type SidecarPriority = "high" | "medium" | "low";

/** Operator disposition. Model output never gets to set this field. */
export type SidecarInsightStatus =
  | "active"
  | "captured"
  | "asked"
  | "resolved"
  | "dismissed";

/** A payload-light pointer back to the transcript evidence behind an insight. */
export interface SidecarEvidence {
  /** Opaque TranscriptSegment.id. It is evidence, never an ordering cursor. */
  segmentId: string;
  quote?: string;
  speaker?: string;
  /** Seconds from the start of the recording. */
  t?: number;
}

export interface SidecarInsight {
  id: string;
  kind: SidecarInsightKind;
  certainty: SidecarCertainty;
  title: string;
  body: string;
  rationale?: string;
  suggestion?: string;
  priority: SidecarPriority;
  status: SidecarInsightStatus;
  evidence: SidecarEvidence[];
  createdAt: string;
  updatedAt: string;
}

export interface SidecarScope {
  decisions: SidecarInsight[];
  assumptions: SidecarInsight[];
  gaps: SidecarInsight[];
  contradictions: SidecarInsight[];
  counts: {
    decisions: number;
    assumptions: number;
    gaps: number;
    contradictions: number;
  };
}

/** Sidecar creates drafts only; a prototype artifact is a brief, not executed code. */
export type SidecarArtifactType =
  | "live_prd"
  | "response"
  | "architecture"
  | "estimate"
  | "prototype_brief"
  | "follow_up"
  | "research";
export type SidecarArtifactStatus = "draft" | "ready" | "failed";

export interface SidecarArtifact {
  id: string;
  type: SidecarArtifactType;
  title: string;
  content: string;
  status: SidecarArtifactStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type SidecarWorkerType =
  | "observer"
  | "director"
  | "objection"
  | "scope"
  | "commercial"
  | "architect"
  | "research"
  | "prototype"
  | "follow_up";
export type SidecarWorkerStatus = "idle" | "queued" | "running" | "done" | "failed";

export interface SidecarWorker {
  id: string;
  type: SidecarWorkerType;
  label: string;
  status: SidecarWorkerStatus;
  /** Server-owned recovery metadata. Operator command/prompt text is never persisted here. */
  action?: SidecarActionName | "command";
  targetInsightId?: string;
  artifactId?: string;
  message?: string;
  updatedAt: string;
}

/** Canonical structured output of one observer/director pass. */
export interface SidecarAnalysis {
  now: SidecarInsight[];
  objections: SidecarInsight[];
  scope: SidecarScope;
}

/** Persisted, tenant-owned live Sidecar state returned to the client. */
export interface SidecarSession {
  version: 1;
  status: SidecarStatus;
  revision: number;
  generatedAt?: string;
  updatedAt: string;
  /** Monotonic transcript_segments.seq high-water mark. */
  lastAnalyzedSeq?: number;
  /** Friendly, content-free failure text; the last good analysis remains present. */
  error?: string;
  now: SidecarInsight[];
  objections: SidecarInsight[];
  scope: SidecarScope;
  artifacts: SidecarArtifact[];
  workers: SidecarWorker[];
}

/** Closed set of internal-only actions an operator may request. */
export type SidecarActionName =
  | "capture"
  | "explore"
  | "draft_response"
  | "mark_asked"
  | "mark_resolved"
  | "dismiss"
  | "red_team"
  | "architecture"
  | "estimate"
  | "prototype"
  | "live_prd"
  | "follow_up";

/** Wire contract for POST /api/meetings/:id/sidecar. */
export type SidecarPostRequest =
  | { type: "start" | "pause" | "resume" | "refresh" }
  | { type: "command"; command: string }
  | {
      type: "action";
      action: SidecarActionName;
      insightId?: string;
    };
