import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { artifactSpec, generateSidecarArtifact, observeSidecar } from "./ai";
import {
  getMaxTranscriptSeq,
  getMeetingRefByBotId,
  getMeetingWorkerContextById,
  listTranscriptAfter,
  listTranscriptWindow,
} from "@/lib/db";
import { publish } from "@/lib/live";
import { mergeSidecarAnalysis } from "./core";
import {
  getSidecarRecord,
  listRecoverableSidecarRecords,
  mutateSidecarSession,
} from "./store";
import type {
  SidecarActionName,
  SidecarArtifact,
  SidecarInsight,
  SidecarSession,
  SidecarWorker,
} from "../types";

// An in-process debounce over the session row, not a job queue: the latest
// transcript wins and a superseded run is dropped, so neither the suite's shared
// outbox nor its retry policy (`@codefox/shared/jobs`) applies here.
const MIN_DELTA_SEGMENTS = 3;
const MIN_DELTA_CHARS = 320;
const OBSERVER_DEBOUNCE_MS = 6_000;
const RECENT_SEGMENT_LIMIT = 500;

interface QueueState {
  observerRunning: Set<string>;
  observerDirty: Set<string>;
  observerForce: Set<string>;
  observerFlush: Set<string>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  workerRunning: Set<string>;
}

const globalForSidecarQueue = globalThis as unknown as {
  __arcticSidecarQueue?: QueueState;
};
function q(): QueueState {
  const state = (
    globalForSidecarQueue.__arcticSidecarQueue ??= {
      observerRunning: new Set(),
      observerDirty: new Set(),
      observerForce: new Set(),
      observerFlush: new Set(),
      timers: new Map(),
      workerRunning: new Set(),
    }
  );
  // Dev HMR can retain a queue object created by an older module shape.
  state.observerFlush ??= new Set();
  return state;
}

function hash(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

function signal(orgId: string, meetingId: string): void {
  publish(orgId, { topic: "extension", extension: "sidecar", id: meetingId });
}

function workerWith(
  session: SidecarSession,
  id: string,
  patch: Partial<SidecarWorker>,
  fallback: SidecarWorker,
): SidecarWorker[] {
  const found = session.workers.some((w) => w.id === id);
  if (!found) return [...session.workers, { ...fallback, ...patch }].slice(-16);
  return session.workers.map((worker) =>
    worker.id === id ? { ...worker, ...patch, updatedAt: new Date().toISOString() } : worker,
  );
}

function findInsight(session: SidecarSession, insightId: string | undefined): SidecarInsight | null {
  if (!insightId) return null;
  const buckets = [
    session.now,
    session.objections,
    session.scope.decisions,
    session.scope.assumptions,
    session.scope.gaps,
    session.scope.contradictions,
  ];
  for (const bucket of buckets) {
    const found = bucket.find((i) => i.id === insightId);
    if (found) return found;
  }
  return null;
}

function meaningfulDelta(
  session: SidecarSession,
  segments: readonly { text: string }[],
  maxSeq: number,
  force: boolean,
  flush: boolean,
): boolean {
  const cursor = session.lastAnalyzedSeq ?? 0;
  // Only an explicit operator Refresh/Retry may spend on an unchanged cursor.
  // Automatic final flushes bypass the size threshold but still require new
  // speech, so a replayed `done` callback is a no-op.
  if (maxSeq <= cursor) return force && maxSeq > 0;
  if (force || flush) return true;
  // The operator can opt in before captions arrive. Once the first real line
  // lands, honour that queued promise instead of waiting for an arbitrary
  // three-line/character threshold.
  if (session.status === "queued" && cursor === 0) return true;
  // `seq` is a global identity, so subtraction is not a per-meeting count
  // when several calls interleave. The bounded delta query's actual row count
  // is the only safe threshold.
  if (segments.length >= MIN_DELTA_SEGMENTS) return true;
  return segments.reduce((sum, segment) => sum + segment.text.length, 0) >= MIN_DELTA_CHARS;
}

/**
 * Request a coalesced observer pass. Webhook callers get a near-zero-cost
 * durable nudge; the actual transcript/model work happens after the webhook
 * response and only for sessions an operator explicitly enabled.
 */
export async function requestSidecarObservation(
  meetingId: string,
  orgId: string,
  options: { force?: boolean; flush?: boolean; immediate?: boolean } = {},
): Promise<void> {
  const record = await getSidecarRecord(meetingId, orgId);
  if (!record?.enabled || record.session.status === "paused") return;
  // A visible manual Retry is the backoff boundary. Automatic transcript
  // nudges do not hammer an unavailable provider after every utterance.
  if (record.session.status === "failed" && !options.force) return;
  const state = q();
  state.observerDirty.add(meetingId);
  if (options.force) state.observerForce.add(meetingId);
  if (options.flush) state.observerFlush.add(meetingId);
  if (state.observerRunning.has(meetingId)) return;
  const currentTimer = state.timers.get(meetingId);
  // Throttle from the first dirty segment. Resetting this timer on every live
  // utterance starves observation forever during continuous speech.
  if (currentTimer && !options.immediate && !options.force) return;
  if (currentTimer) clearTimeout(currentTimer);
  const run = () => {
    state.timers.delete(meetingId);
    void pumpObserver(meetingId, orgId);
  };
  if (options.immediate || options.force) run();
  else state.timers.set(meetingId, setTimeout(run, OBSERVER_DEBOUNCE_MS));
}

/** Resolve bot id cheaply; called only after transcript persistence succeeds. */
export async function requestSidecarObservationByBotId(
  botId: string,
  options: { force?: boolean; flush?: boolean; immediate?: boolean } = {},
): Promise<void> {
  const ref = await getMeetingRefByBotId(botId);
  if (ref) await requestSidecarObservation(ref.id, ref.orgId, options);
}

async function pumpObserver(meetingId: string, orgId: string): Promise<void> {
  const state = q();
  if (state.observerRunning.has(meetingId)) return;
  state.observerRunning.add(meetingId);
  try {
    for (;;) {
      state.observerDirty.delete(meetingId);
      const force = state.observerForce.delete(meetingId);
      const flush = state.observerFlush.delete(meetingId);
      await runObserver(meetingId, orgId, force, flush);
      if (!state.observerDirty.has(meetingId)) break;
      // Only operator-driven work earns an immediate second lap: a Retry or a
      // final flush is bounded, deliberate, and someone is waiting on it.
      // Ordinary speech is neither, and falls through to the cooldown below.
      if (!state.observerForce.has(meetingId) && !state.observerFlush.has(meetingId)) break;
    }
  } finally {
    state.observerRunning.delete(meetingId);
    // OBSERVER_DEBOUNCE_MS only ever governed the FIRST pass. Looping straight
    // back in whenever speech landed mid-pass meant that on a live call — where
    // it always does — the observer ran continuously rather than every 6s. A
    // real pass measured 32s against production, so the gap was zero. Give the
    // next one the following slot instead.
    if (state.observerDirty.has(meetingId) && !state.timers.has(meetingId)) {
      state.timers.set(
        meetingId,
        setTimeout(() => {
          state.timers.delete(meetingId);
          void pumpObserver(meetingId, orgId);
        }, OBSERVER_DEBOUNCE_MS),
      );
    }
  }
}

async function recentTranscript(meetingId: string, targetSeq: number) {
  return listTranscriptWindow(meetingId, targetSeq, RECENT_SEGMENT_LIMIT);
}

async function runObserver(
  meetingId: string,
  orgId: string,
  force: boolean,
  flush: boolean,
): Promise<void> {
  const record = await getSidecarRecord(meetingId, orgId);
  if (!record?.enabled || record.session.status === "paused") return;
  if (record.session.status === "failed" && !force) return;
  const targetSeq = await getMaxTranscriptSeq(meetingId);
  const cursor = record.session.lastAnalyzedSeq ?? 0;
  const delta = await listTranscriptAfter(meetingId, cursor, MIN_DELTA_SEGMENTS);
  if (!meaningfulDelta(record.session, delta.segments, targetSeq, force, flush)) return;
  const meeting = await getMeetingWorkerContextById(meetingId);
  if (!meeting || meeting.orgId !== orgId) return;
  const segments = await recentTranscript(meetingId, targetSeq);
  if (segments.length === 0) return;

  // Snapshot ownership token: an older result may not overwrite a newer run.
  const inputHash = hash(
    meetingId,
    String(targetSeq),
    String(record.session.revision),
    segments.map((s) => `${s.id}:${s.text}`).join("\n"),
  );
  const now = new Date().toISOString();
  const observer: SidecarWorker = {
    id: "scw_observer",
    type: "observer",
    label: "Live observer",
    status: "running",
    updatedAt: now,
  };
  const started = await mutateSidecarSession(
    meetingId,
    orgId,
    (session) =>
      session.status === "paused"
        ? null
        : {
            ...session,
            status: "analyzing",
            error: undefined,
            workers: workerWith(
              session,
              observer.id,
              { status: "running", message: "Reading new conversation" },
              observer,
            ),
          },
    { inputHash, lastErrorCode: null },
  );
  if (!started || started.status !== "analyzing") return;
  signal(orgId, meetingId);

  const began = Date.now();
  try {
    const result = await observeSidecar(meeting, started, segments);
    const finishedAt = new Date().toISOString();
    const committed = await mutateSidecarSession(
      meetingId,
      orgId,
      (fresh) => {
        const merged = mergeSidecarAnalysis(fresh, result.analysis, finishedAt);
        return {
          ...merged,
          lastAnalyzedSeq: targetSeq,
          workers: workerWith(
            merged,
            observer.id,
            {
              status: "done",
              message: result.provider === "local" ? "Local signal pass complete" : "Live analysis updated",
            },
            observer,
          ),
        };
      },
      {
        expectedInputHash: inputHash,
        inputHash: null,
        incrementRunCount: true,
        lastRunMs: Date.now() - began,
        lastErrorCode: null,
      },
    );
    if (committed) signal(orgId, meetingId);
  } catch (error) {
    const code =
      error instanceof SyntaxError
        ? "sidecar_output_malformed"
        : error instanceof Error && /^[\w.-]+(?::[\w.-]+)?$/.test(error.message)
          ? error.message.slice(0, 120)
          : "sidecar_provider_failed";
    // Preserve the last good analysis and do not advance the cursor. A retry
    // replays the same high-water window rather than silently losing speech.
    const failed = await mutateSidecarSession(
      meetingId,
      orgId,
      (fresh) => ({
        ...fresh,
        status: fresh.status === "paused" ? "paused" : "failed",
        error: "Sidecar could not refresh. Your last good analysis is still here.",
        workers: workerWith(
          fresh,
          observer.id,
          { status: "failed", message: "Analysis refresh failed" },
          observer,
        ),
      }),
      {
        expectedInputHash: inputHash,
        inputHash: null,
        incrementRunCount: true,
        lastRunMs: Date.now() - began,
        lastErrorCode: code,
      },
    );
    if (failed) signal(orgId, meetingId);
  }

  if ((await getMaxTranscriptSeq(meetingId)) > targetSeq) q().observerDirty.add(meetingId);
}

function artifactId(type: string, action: string, target: string): string {
  return `sca_${hash(type, action, target)}`;
}

/** Persist then execute one closed specialist. Generated text is always a draft. */
export async function enqueueSidecarArtifact(
  meetingId: string,
  orgId: string,
  action: SidecarActionName | "command",
  options: { insightId?: string; operatorText?: string } = {},
): Promise<SidecarSession | null> {
  const spec = artifactSpec(action);
  if (!spec) return null;
  const record = await getSidecarRecord(meetingId, orgId);
  if (!record?.enabled) return null;
  // Manual specialists are intentionally serial per meeting: this bounds
  // provider spend even if a caller bypasses the client's disabled controls.
  if (record.session.workers.some((w) => w.type !== "observer" && (w.status === "queued" || w.status === "running"))) {
    return null;
  }
  const target =
    options.insightId ??
    (action === "command"
      ? hash("command", options.operatorText?.trim() ?? randomUUID())
      : "meeting");
  const id = artifactId(spec.type, action, target);
  const workerId = `scw_${hash(action, target)}`;
  const now = new Date().toISOString();
  const queuedArtifact: SidecarArtifact = {
    id,
    type: spec.type,
    title: spec.title,
    content: "",
    status: "draft",
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  const worker: SidecarWorker = {
    id: workerId,
    type: spec.workerType,
    label: spec.workerLabel,
    status: "queued",
    action,
    ...(options.insightId ? { targetInsightId: options.insightId } : {}),
    artifactId: id,
    message: "Queued",
    updatedAt: now,
  };
  const queued = await mutateSidecarSession(meetingId, orgId, (session) => {
    if (options.insightId && !findInsight(session, options.insightId)) return null;
    if (
      session.workers.some(
        (candidate) =>
          candidate.id !== workerId &&
          candidate.type !== "observer" &&
          (candidate.status === "queued" || candidate.status === "running"),
      )
    ) {
      return null;
    }
    // Retry an existing failed/draft artifact; never duplicate a deterministic
    // action+target pair on route retry/redelivery.
    const artifacts = session.artifacts.some((a) => a.id === id)
      ? session.artifacts.map((a) =>
          a.id === id
            ? {
                ...a,
                content: "",
                status: "draft" as const,
                revision: a.revision + 1,
                updatedAt: now,
              }
            : a,
        )
      : [...session.artifacts, queuedArtifact].slice(-20);
    return {
      ...session,
      artifacts,
      workers: workerWith(session, workerId, worker, worker),
    };
  });
  if (!queued) return null;
  signal(orgId, meetingId);
  void runArtifact(meetingId, orgId, workerId, options.operatorText);
  return queued;
}

async function runArtifact(
  meetingId: string,
  orgId: string,
  workerId: string,
  operatorText?: string,
): Promise<void> {
  const key = `${meetingId}:${workerId}`;
  if (q().workerRunning.has(key)) return;
  q().workerRunning.add(key);
  try {
    const record = await getSidecarRecord(meetingId, orgId);
    const worker = record?.session.workers.find((w) => w.id === workerId);
    if (
      !record?.enabled ||
      !worker?.action ||
      !worker.artifactId ||
      (worker.status !== "queued" && worker.status !== "running")
    ) return;
    const meeting = await getMeetingWorkerContextById(meetingId);
    if (!meeting || meeting.orgId !== orgId) return;
    const insight = findInsight(record.session, worker.targetInsightId);
    const maxSeq = await getMaxTranscriptSeq(meetingId);
    const segments = await recentTranscript(meetingId, maxSeq);
    const requestContext = [
      operatorText?.slice(0, 1500),
      insight ? `Selected signal: ${insight.title}\n${insight.body}\n${insight.suggestion ?? ""}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const started = await mutateSidecarSession(meetingId, orgId, (session) => {
      const current = session.workers.find((candidate) => candidate.id === workerId);
      if (
        !current ||
        current.action !== worker.action ||
        current.artifactId !== worker.artifactId ||
        (current.status !== "queued" && current.status !== "running")
      ) {
        return null;
      }
      return {
        ...session,
        workers: workerWith(
          session,
          workerId,
          { status: "running", message: "Preparing draft" },
          worker,
        ),
      };
    });
    if (!started) return;
    signal(orgId, meetingId);
    try {
      const result = await generateSidecarArtifact(
        worker.action,
        meeting,
        started,
        segments,
        requestContext,
      );
      const done = await mutateSidecarSession(meetingId, orgId, (fresh) => ({
        ...fresh,
        artifacts: fresh.artifacts.map((artifact) =>
          artifact.id === worker.artifactId
            ? {
                ...artifact,
                content: result.content,
                status: "ready" as const,
                revision: Math.max(1, artifact.revision),
                updatedAt: new Date().toISOString(),
              }
            : artifact,
        ),
        workers: workerWith(
          fresh,
          workerId,
          {
            status: "done",
            message: result.provider === "local" ? "Local draft scaffold ready" : "Draft ready",
          },
          worker,
        ),
      }));
      if (done) signal(orgId, meetingId);
    } catch {
      const failed = await mutateSidecarSession(meetingId, orgId, (fresh) => ({
        ...fresh,
        artifacts: fresh.artifacts.map((artifact) =>
          artifact.id === worker.artifactId
            ? { ...artifact, status: "failed" as const, updatedAt: new Date().toISOString() }
            : artifact,
        ),
        workers: workerWith(
          fresh,
          workerId,
          { status: "failed", message: "Draft failed: retry from the action" },
          worker,
        ),
      }));
      if (failed) signal(orgId, meetingId);
    }
  } finally {
    q().workerRunning.delete(key);
  }
}

/** Boot recovery for observer and specialist rows interrupted by a deploy. */
export async function recoverPendingSidecars(): Promise<void> {
  try {
    const records = await listRecoverableSidecarRecords();
    if (records.length === 0) return;
    console.log(`[sidecar] recovering ${records.length} interrupted session(s)`);
    for (const record of records) {
      // Scan every enabled session on boot: an ordinary ready session may have
      // received a final transcript delta during the in-memory debounce window
      // immediately before a deploy.
      if (record.session.status !== "paused" && record.session.status !== "failed") {
        void requestSidecarObservation(record.meetingId, record.orgId, {
          immediate: true,
          // Recovery is also the durable half of the debounce: the process may
          // have died after the meeting's final one-or-two short utterances but
          // before its timer fired. Bypass only the size threshold; runObserver
          // still requires maxSeq > lastAnalyzedSeq, so caught-up rows are free.
          flush: true,
          // A manual Refresh is allowed to re-analyze an unchanged transcript.
          // If it crashed after persisting queued/analyzing, only a forced
          // recovery can finish that durable promise; ready rows never force.
          force:
            record.session.status === "queued" || record.session.status === "analyzing",
        });
      }
      for (const worker of record.session.workers) {
        if (
          worker.type !== "observer" &&
          (worker.status === "queued" || worker.status === "running") &&
          worker.action &&
          worker.artifactId
        ) {
          if (worker.action === "command") {
            // Deliberately do not persist arbitrary operator text. A deploy
            // therefore cannot honestly replay a command; mark it retryable.
            void mutateSidecarSession(record.meetingId, record.orgId, (fresh) => ({
              ...fresh,
              artifacts: fresh.artifacts.map((artifact) =>
                artifact.id === worker.artifactId
                  ? { ...artifact, status: "failed", updatedAt: new Date().toISOString() }
                  : artifact,
              ),
              workers: workerWith(
                fresh,
                worker.id,
                { status: "failed", message: "Interrupted: submit this request again" },
                worker,
              ),
            })).then((session) => {
              if (session) signal(record.orgId, record.meetingId);
            });
          } else {
            void runArtifact(record.meetingId, record.orgId, worker.id);
          }
        }
      }
    }
  } catch (error) {
    const code = error instanceof Error ? error.name : "unknown";
    console.error(`[sidecar] recovery scan failed: ${code}`);
  }
}
