import type {
  SidecarActionName,
  SidecarAnalysis,
  SidecarArtifact,
  SidecarArtifactStatus,
  SidecarArtifactType,
  SidecarCertainty,
  SidecarEvidence,
  SidecarInsight,
  SidecarInsightKind,
  SidecarInsightStatus,
  SidecarPostRequest,
  SidecarPriority,
  SidecarScope,
  SidecarSession,
  SidecarStatus,
  SidecarWorker,
  SidecarWorkerStatus,
  SidecarWorkerType,
} from "../types";
import type { TranscriptSegment } from "@/lib/types";

/** Wire/model limits. Exported so the route and command input use the same contract. */
export const SIDECAR_MAX_COMMAND_LENGTH = 1_500;
export const SIDECAR_MAX_INSIGHT_TITLE_LENGTH = 160;
export const SIDECAR_MAX_INSIGHT_BODY_LENGTH = 1_200;
export const SIDECAR_MAX_EVIDENCE = 4;
export const SIDECAR_MAX_NOW = 3;
export const SIDECAR_MAX_OBJECTIONS = 8;
export const SIDECAR_MAX_SCOPE_BUCKET = 12;
export const SIDECAR_MAX_ARTIFACTS = 20;
export const SIDECAR_MAX_ARTIFACT_CONTENT_LENGTH = 40_000;
export const SIDECAR_MAX_WORKERS = 16;

const MAX_OPTIONAL_TEXT = 800;
const MAX_EVIDENCE_QUOTE = 240;
const MAX_LABEL = 160;
const MAX_MESSAGE = 500;
const MAX_ID = 256;

const SESSION_STATUSES = new Set<SidecarStatus>([
  "idle",
  "queued",
  "analyzing",
  "ready",
  "paused",
  "failed",
]);
const CERTAINTIES = new Set<SidecarCertainty>([
  "detected",
  "inferred",
  "predicted",
  "generated",
]);
const PRIORITIES = new Set<SidecarPriority>(["high", "medium", "low"]);
const INSIGHT_STATUSES = new Set<SidecarInsightStatus>([
  "active",
  "captured",
  "asked",
  "resolved",
  "dismissed",
]);
const ARTIFACT_TYPES = new Set<SidecarArtifactType>([
  "live_prd",
  "response",
  "architecture",
  "estimate",
  "prototype_brief",
  "follow_up",
  "research",
]);
const ARTIFACT_STATUSES = new Set<SidecarArtifactStatus>(["draft", "ready", "failed"]);
const WORKER_TYPES = new Set<SidecarWorkerType>([
  "observer",
  "director",
  "objection",
  "scope",
  "commercial",
  "architect",
  "research",
  "prototype",
  "follow_up",
]);
const WORKER_STATUSES = new Set<SidecarWorkerStatus>([
  "idle",
  "queued",
  "running",
  "done",
  "failed",
]);
const ACTIONS = new Set<SidecarActionName>([
  "capture",
  "explore",
  "draft_response",
  "mark_asked",
  "mark_resolved",
  "dismiss",
  "red_team",
  "architecture",
  "estimate",
  "prototype",
  "live_prd",
  "follow_up",
]);
const INSIGHT_ACTIONS = new Set<SidecarActionName>([
  "capture",
  "explore",
  "draft_response",
  "mark_asked",
  "mark_resolved",
  "dismiss",
]);

type UnknownRecord = Record<string, unknown>;
type EvidenceSegment = Pick<TranscriptSegment, "id" | "speaker" | "t" | "text">;

function record(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return normalized.slice(0, max).trimEnd();
}

function optionalText(value: unknown, max: number): string | undefined {
  const normalized = text(value, max);
  return normalized || undefined;
}

function opaqueId(value: unknown, max = MAX_ID): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/.test(normalized)) {
    return undefined;
  }
  return normalized;
}

function iso(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length > 64 || !Number.isFinite(Date.parse(value))) {
    return fallback;
  }
  return value;
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** Small deterministic hash; stable in browsers and Node without a crypto dependency. */
function hash(input: string): string {
  let value = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    value ^= input.charCodeAt(i);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(36).padStart(7, "0");
}

function semanticKey(value: string): string {
  return value.toLocaleLowerCase("en-GB").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Stable across observer passes when wording in the body changes but its title does not. */
export function sidecarInsightId(kind: SidecarInsightKind, title: string): string {
  return `sci_${kind}_${hash(`${kind}\u0000${semanticKey(title)}`)}`;
}

function artifactId(type: SidecarArtifactType, title: string): string {
  return `sca_${type}_${hash(`${type}\u0000${semanticKey(title)}`)}`;
}

function emptyScope(): SidecarScope {
  return {
    decisions: [],
    assumptions: [],
    gaps: [],
    contradictions: [],
    counts: { decisions: 0, assumptions: 0, gaps: 0, contradictions: 0 },
  };
}

function withScopeCounts(scope: Omit<SidecarScope, "counts">): SidecarScope {
  return {
    ...scope,
    counts: {
      decisions: scope.decisions.length,
      assumptions: scope.assumptions.length,
      gaps: scope.gaps.length,
      contradictions: scope.contradictions.length,
    },
  };
}

export function createEmptySidecarSession(now = new Date().toISOString()): SidecarSession {
  return {
    version: 1,
    status: "idle",
    revision: 0,
    updatedAt: now,
    now: [],
    objections: [],
    scope: emptyScope(),
    artifacts: [],
    workers: [],
  };
}

function normalizeStoredEvidence(value: unknown): SidecarEvidence[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: SidecarEvidence[] = [];
  for (const raw of value) {
    const item = record(raw);
    const segmentId = opaqueId(item?.segmentId);
    if (!item || !segmentId || seen.has(segmentId)) continue;
    seen.add(segmentId);
    const t = typeof item.t === "number" && Number.isFinite(item.t) && item.t >= 0 ? item.t : undefined;
    output.push({
      segmentId,
      ...(optionalText(item.quote, MAX_EVIDENCE_QUOTE) ? { quote: text(item.quote, MAX_EVIDENCE_QUOTE) } : {}),
      ...(optionalText(item.speaker, MAX_LABEL) ? { speaker: text(item.speaker, MAX_LABEL) } : {}),
      ...(t !== undefined ? { t } : {}),
    });
    if (output.length === SIDECAR_MAX_EVIDENCE) break;
  }
  return output;
}

/** Model evidence can only point at supplied transcript segments; quotes are copied from source. */
function normalizeModelEvidence(value: unknown, valid: ReadonlyMap<string, EvidenceSegment>): SidecarEvidence[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: SidecarEvidence[] = [];
  for (const raw of value) {
    const item = record(raw);
    const segmentId = opaqueId(item?.segmentId);
    const source = segmentId ? valid.get(segmentId) : undefined;
    if (!segmentId || !source || seen.has(segmentId)) continue;
    seen.add(segmentId);
    const quote = text(source.text, MAX_EVIDENCE_QUOTE);
    const speaker = text(source.speaker, MAX_LABEL);
    output.push({
      segmentId,
      ...(quote ? { quote } : {}),
      ...(speaker ? { speaker } : {}),
      ...(Number.isFinite(source.t) && source.t >= 0 ? { t: source.t } : {}),
    });
    if (output.length === SIDECAR_MAX_EVIDENCE) break;
  }
  return output;
}

function normalizeInsight(
  value: unknown,
  kind: SidecarInsightKind,
  now: string,
  options: {
    forceActive: boolean;
    defaultCertainty: SidecarCertainty;
    validSegments?: ReadonlyMap<string, EvidenceSegment>;
  },
): SidecarInsight | null {
  const raw = record(value);
  if (!raw) return null;
  const title = text(raw.title, SIDECAR_MAX_INSIGHT_TITLE_LENGTH);
  const body = text(raw.body, SIDECAR_MAX_INSIGHT_BODY_LENGTH);
  if (!title || !body) return null;
  const requestedCertainty = CERTAINTIES.has(raw.certainty as SidecarCertainty)
    ? (raw.certainty as SidecarCertainty)
    : options.defaultCertainty;
  const priority = PRIORITIES.has(raw.priority as SidecarPriority)
    ? (raw.priority as SidecarPriority)
    : "medium";
  const status = !options.forceActive && INSIGHT_STATUSES.has(raw.status as SidecarInsightStatus)
    ? (raw.status as SidecarInsightStatus)
    : "active";
  const evidence = options.validSegments
    ? normalizeModelEvidence(raw.evidence, options.validSegments)
    : normalizeStoredEvidence(raw.evidence);
  // A model cannot label its own unsupported claim as directly detected (or
  // inferred from evidence) after every cited segment failed validation. Keep
  // the useful card, but expose its honest certainty to the operator.
  const certainty =
    options.validSegments && evidence.length === 0 &&
    (requestedCertainty === "detected" || requestedCertainty === "inferred")
      ? "generated"
      : requestedCertainty;
  return {
    // Model-supplied ids are intentionally ignored. Identity is derived from
    // server-assigned kind + normalized title, so duplicates merge reliably.
    id: sidecarInsightId(kind, title),
    kind,
    certainty,
    title,
    body,
    ...(optionalText(raw.rationale, MAX_OPTIONAL_TEXT)
      ? { rationale: text(raw.rationale, MAX_OPTIONAL_TEXT) }
      : {}),
    ...(optionalText(raw.suggestion, MAX_OPTIONAL_TEXT)
      ? { suggestion: text(raw.suggestion, MAX_OPTIONAL_TEXT) }
      : {}),
    priority,
    status,
    evidence,
    createdAt: options.forceActive ? now : iso(raw.createdAt, now),
    updatedAt: options.forceActive ? now : iso(raw.updatedAt, now),
  };
}

function normalizeInsightBucket(
  value: unknown,
  kind: SidecarInsightKind,
  max: number,
  now: string,
  options: {
    forceActive: boolean;
    defaultCertainty: SidecarCertainty;
    validSegments?: ReadonlyMap<string, EvidenceSegment>;
  },
): SidecarInsight[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: SidecarInsight[] = [];
  for (const raw of value) {
    const insight = normalizeInsight(raw, kind, now, options);
    if (!insight || seen.has(insight.id)) continue;
    seen.add(insight.id);
    output.push(insight);
    if (output.length === max) break;
  }
  return output;
}

function analysisFrom(
  raw: UnknownRecord | null,
  now: string,
  options: { forceActive: boolean; validSegments?: ReadonlyMap<string, EvidenceSegment> },
): SidecarAnalysis {
  const scope = record(raw?.scope);
  return {
    now: normalizeInsightBucket(raw?.now, "next_question", SIDECAR_MAX_NOW, now, {
      ...options,
      defaultCertainty: "inferred",
    }),
    objections: normalizeInsightBucket(raw?.objections, "objection", SIDECAR_MAX_OBJECTIONS, now, {
      ...options,
      defaultCertainty: "inferred",
    }),
    scope: withScopeCounts({
      decisions: normalizeInsightBucket(
        scope?.decisions,
        "decision",
        SIDECAR_MAX_SCOPE_BUCKET,
        now,
        { ...options, defaultCertainty: "detected" },
      ),
      assumptions: normalizeInsightBucket(
        scope?.assumptions,
        "assumption",
        SIDECAR_MAX_SCOPE_BUCKET,
        now,
        { ...options, defaultCertainty: "inferred" },
      ),
      gaps: normalizeInsightBucket(scope?.gaps, "scope_gap", SIDECAR_MAX_SCOPE_BUCKET, now, {
        ...options,
        defaultCertainty: "inferred",
      }),
      contradictions: normalizeInsightBucket(
        scope?.contradictions,
        "contradiction",
        SIDECAR_MAX_SCOPE_BUCKET,
        now,
        { ...options, defaultCertainty: "detected" },
      ),
    }),
  };
}

/** Runtime trust boundary for arbitrary structured model output. */
export function normalizeSidecarAnalysis(
  input: unknown,
  validSegments: readonly EvidenceSegment[],
  now = new Date().toISOString(),
): SidecarAnalysis {
  const byId = new Map<string, EvidenceSegment>();
  for (const segment of validSegments) {
    const id = opaqueId(segment.id);
    if (id && !byId.has(id)) byId.set(id, segment);
  }
  return analysisFrom(record(input), now, { forceActive: true, validSegments: byId });
}

function normalizeArtifact(value: unknown, now: string): SidecarArtifact | null {
  const raw = record(value);
  if (!raw || !ARTIFACT_TYPES.has(raw.type as SidecarArtifactType)) return null;
  const type = raw.type as SidecarArtifactType;
  const title = text(raw.title, SIDECAR_MAX_INSIGHT_TITLE_LENGTH);
  if (!title) return null;
  return {
    id: opaqueId(raw.id) ?? artifactId(type, title),
    type,
    title,
    content: text(raw.content, SIDECAR_MAX_ARTIFACT_CONTENT_LENGTH),
    status: ARTIFACT_STATUSES.has(raw.status as SidecarArtifactStatus)
      ? (raw.status as SidecarArtifactStatus)
      : "draft",
    revision: nonNegativeInteger(raw.revision),
    createdAt: iso(raw.createdAt, now),
    updatedAt: iso(raw.updatedAt, now),
  };
}

function normalizeArtifacts(value: unknown, now: string): SidecarArtifact[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: SidecarArtifact[] = [];
  for (const raw of value) {
    const artifact = normalizeArtifact(raw, now);
    if (!artifact || seen.has(artifact.id)) continue;
    seen.add(artifact.id);
    output.push(artifact);
    if (output.length === SIDECAR_MAX_ARTIFACTS) break;
  }
  return output;
}

function normalizeWorker(value: unknown, now: string): SidecarWorker | null {
  const raw = record(value);
  if (!raw || !WORKER_TYPES.has(raw.type as SidecarWorkerType)) return null;
  const type = raw.type as SidecarWorkerType;
  const action = raw.action === "command" || ACTIONS.has(raw.action as SidecarActionName)
    ? (raw.action as SidecarActionName | "command")
    : undefined;
  const targetInsightId = opaqueId(raw.targetInsightId, 160);
  const workerArtifactId = opaqueId(raw.artifactId);
  return {
    id: opaqueId(raw.id) ?? `scw_${type}`,
    type,
    label: text(raw.label, MAX_LABEL) || type,
    status: WORKER_STATUSES.has(raw.status as SidecarWorkerStatus)
      ? (raw.status as SidecarWorkerStatus)
      : "idle",
    ...(action ? { action } : {}),
    ...(targetInsightId ? { targetInsightId } : {}),
    ...(workerArtifactId ? { artifactId: workerArtifactId } : {}),
    ...(optionalText(raw.message, MAX_MESSAGE) ? { message: text(raw.message, MAX_MESSAGE) } : {}),
    updatedAt: iso(raw.updatedAt, now),
  };
}

function normalizeWorkers(value: unknown, now: string): SidecarWorker[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: SidecarWorker[] = [];
  for (const raw of value) {
    const worker = normalizeWorker(raw, now);
    if (!worker || seen.has(worker.id)) continue;
    seen.add(worker.id);
    output.push(worker);
    if (output.length === SIDECAR_MAX_WORKERS) break;
  }
  return output;
}

/** Runtime decoder for persisted JSON. Invalid subtrees degrade to empty state. */
export function normalizeSidecarSession(
  input: unknown,
  now = new Date().toISOString(),
): SidecarSession {
  const raw = record(input);
  if (!raw) return createEmptySidecarSession(now);
  const analysis = analysisFrom(raw, now, { forceActive: false });
  const generatedAt = typeof raw.generatedAt === "string" ? iso(raw.generatedAt, "") : "";
  const lastAnalyzedSeq = nonNegativeInteger(raw.lastAnalyzedSeq, -1);
  return {
    version: 1,
    status: SESSION_STATUSES.has(raw.status as SidecarStatus)
      ? (raw.status as SidecarStatus)
      : "idle",
    revision: nonNegativeInteger(raw.revision),
    ...(generatedAt ? { generatedAt } : {}),
    updatedAt: iso(raw.updatedAt, now),
    ...(lastAnalyzedSeq >= 0 ? { lastAnalyzedSeq } : {}),
    ...(optionalText(raw.error, MAX_MESSAGE) ? { error: text(raw.error, MAX_MESSAGE) } : {}),
    ...analysis,
    artifacts: normalizeArtifacts(raw.artifacts, now),
    workers: normalizeWorkers(raw.workers, now),
  };
}

function mergeBucket(
  previous: readonly SidecarInsight[],
  incoming: readonly SidecarInsight[],
  max: number,
  retainUnaddressed: boolean,
  now: string,
): SidecarInsight[] {
  const prior = new Map(previous.map((insight) => [insight.id, insight]));
  const seen = new Set<string>();
  const output: SidecarInsight[] = [];
  for (const next of incoming) {
    const old = prior.get(next.id);
    output.push({
      ...next,
      status: old?.status ?? "active",
      createdAt: old?.createdAt ?? next.createdAt,
      updatedAt: now,
    });
    seen.add(next.id);
  }
  for (const old of previous) {
    if (seen.has(old.id) || (!retainUnaddressed && old.status === "active")) continue;
    output.push(old);
    seen.add(old.id);
    if (output.length === max) break;
  }
  return output.slice(0, max);
}

/**
 * Fold one normalized observer pass into persisted state.
 *
 * Decisions and assumptions form a growing ledger. Ephemeral recommendations,
 * objections, gaps, and contradictions keep handled history but replace stale
 * active cards. A pause racing an in-flight model call is never undone.
 */
export function mergeSidecarAnalysis(
  session: SidecarSession,
  analysis: SidecarAnalysis,
  now = new Date().toISOString(),
): SidecarSession {
  // Success removes a prior friendly failure entirely (rather than retaining
  // an own `error: undefined` key in persisted JSON / client responses).
  const { error: _previousError, ...cleanSession } = session;
  const scope = withScopeCounts({
    decisions: mergeBucket(
      session.scope.decisions,
      analysis.scope.decisions,
      SIDECAR_MAX_SCOPE_BUCKET,
      true,
      now,
    ),
    assumptions: mergeBucket(
      session.scope.assumptions,
      analysis.scope.assumptions,
      SIDECAR_MAX_SCOPE_BUCKET,
      true,
      now,
    ),
    gaps: mergeBucket(
      session.scope.gaps,
      analysis.scope.gaps,
      SIDECAR_MAX_SCOPE_BUCKET,
      false,
      now,
    ),
    contradictions: mergeBucket(
      session.scope.contradictions,
      analysis.scope.contradictions,
      SIDECAR_MAX_SCOPE_BUCKET,
      false,
      now,
    ),
  });
  return {
    ...cleanSession,
    status: session.status === "paused" ? "paused" : "ready",
    revision: session.revision + 1,
    generatedAt: now,
    updatedAt: now,
    now: mergeBucket(session.now, analysis.now, SIDECAR_MAX_NOW, false, now),
    objections: mergeBucket(
      session.objections,
      analysis.objections,
      SIDECAR_MAX_OBJECTIONS,
      false,
      now,
    ),
    scope,
  };
}

/** Closed, length-capped runtime parser for the authenticated POST route. */
export function parseSidecarPostRequest(input: unknown): SidecarPostRequest | null {
  const raw = record(input);
  if (!raw || typeof raw.type !== "string") return null;
  if (["start", "pause", "resume", "refresh"].includes(raw.type)) {
    return { type: raw.type as "start" | "pause" | "resume" | "refresh" };
  }
  if (raw.type === "command") {
    const command = text(raw.command, SIDECAR_MAX_COMMAND_LENGTH + 1);
    if (!command || command.length > SIDECAR_MAX_COMMAND_LENGTH) return null;
    return { type: "command", command };
  }
  if (raw.type !== "action" || !ACTIONS.has(raw.action as SidecarActionName)) return null;
  const action = raw.action as SidecarActionName;
  const insightId = opaqueId(raw.insightId, 160);
  if (INSIGHT_ACTIONS.has(action) && !insightId) return null;
  // Free-form operator context has exactly one explicit wire path (`command`).
  // Closed specialist actions cannot smuggle a second, lossy prompt channel.
  if (raw.prompt !== undefined) return null;
  return {
    type: "action",
    action,
    ...(insightId ? { insightId } : {}),
  };
}

/**
 * Transcript redaction: remove every verbatim copy of redacted transcript
 * lines from a stored session. Pure; the store runs it inside its transaction.
 *
 * Matching is by segment id, not by text: an evidence quote is always copied
 * from the cited segment's own text (normalizeModelEvidence, and the local
 * heuristic's `quoteOf`), so "cites a redacted segment" is exact, however the
 * quote was trimmed. From there:
 *   - the evidence entry for a redacted segment is dropped (quote, speaker, t);
 *   - an insight any of whose text fields overlaps a dropped quote (the local
 *     heuristic's body IS the line) is dropped whole: its title alone is a
 *     label such as "Working decision", not worth keeping without the body;
 *   - an artifact whose content contains a dropped quote or dropped verbatim
 *     text (the local scaffold copies decision bodies) is dropped whole.
 * Model-written text that merely paraphrases, or quotes a fragment, of a
 * redacted line is not detectable and is kept — the same residual as a
 * meeting's AI summary. Returns how many evidence entries, insights, and
 * artifacts were removed; 0 means the session is unchanged.
 */
export function scrubRedactedSidecarText(
  session: SidecarSession,
  redacted: ReadonlySet<string>,
): { session: SidecarSession; removed: number } {
  if (redacted.size === 0) return { session, removed: 0 };
  let removed = 0;
  const verbatim: string[] = [];
  const overlaps = (value: string | undefined, needle: string) =>
    !!value && !!needle && (value.includes(needle) || needle.includes(value));

  const scrubBucket = (items: readonly SidecarInsight[]): SidecarInsight[] => {
    const output: SidecarInsight[] = [];
    for (const insight of items) {
      const quotes = insight.evidence
        .filter((e) => redacted.has(e.segmentId))
        .map((e) => e.quote ?? "");
      if (quotes.length === 0) {
        output.push(insight);
        continue;
      }
      verbatim.push(...quotes.filter(Boolean));
      const fields = [insight.title, insight.body, insight.rationale, insight.suggestion];
      const copies = fields.filter((f) => quotes.some((q) => overlaps(f, q)));
      if (copies.length > 0) {
        verbatim.push(...(copies as string[]));
        removed += 1;
        continue;
      }
      removed += quotes.length;
      output.push({ ...insight, evidence: insight.evidence.filter((e) => !redacted.has(e.segmentId)) });
    }
    return output;
  };

  const now = scrubBucket(session.now);
  const objections = scrubBucket(session.objections);
  const scope = withScopeCounts({
    decisions: scrubBucket(session.scope.decisions),
    assumptions: scrubBucket(session.scope.assumptions),
    gaps: scrubBucket(session.scope.gaps),
    contradictions: scrubBucket(session.scope.contradictions),
  });
  const artifacts = session.artifacts.filter((artifact) => {
    const copied = verbatim.some((v) => artifact.content.includes(v) || artifact.title.includes(v));
    if (copied) removed += 1;
    return !copied;
  });
  if (removed === 0) return { session, removed: 0 };
  return { session: { ...session, now, objections, scope, artifacts }, removed };
}
