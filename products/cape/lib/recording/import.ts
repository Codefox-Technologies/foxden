import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { callEvents, legs } from "@/lib/db/schema/engine";
import { adapterBindings } from "@/lib/db/schema/observations";
import { recordingProfiles, recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { durationFault, sampleRateFault } from "./wav";
import { aiCutSpan, pauseLengthMs, type GapResult, type PauseClock } from "./pause-gap";
import type { ImportAnalysis, ImportAnalysisInput } from "./import-worker";
import { driverConfig } from "@/lib/driver/config";
import { getDriver } from "@/lib/driver";
import type { DownloadRecording } from "@/lib/driver/types";
import { syncDir, writeFileDurably } from "./durable";
import { decideAi } from "@/lib/ai/import-verdict";

/**
 * The energy check is asymmetric: identical channels on a two-channel profile are a duplicated mono download and fail
 * the import; a silent channel is only `attribution_suspect`, as waiting on hold is legitimately one-sided. Suspect
 * audio is kept, never deleted. Telnyx serves a two-channel recording as MP3 only: the checks run on the decoded PCM,
 * and the original MP3 is what is stored and hashed.
 */

/**
 * A refused file is downloaded afresh and checked again; only the last refusal is final. The provider's copy is never
 * deleted for a segment that did not import, so it is never lost.
 */
const IMPORT_ATTEMPTS = 3;
const IMPORT_RETRY_SECONDS = 60;
/**
 * Each not-ready answer is an attempt, with a longer wait each time: without that, a segment never made ready stays
 * at the head of the batch and stops every later import.
 */
const NOT_READY_ATTEMPTS = 10;
const notReadyRetrySeconds = (attempt: number) => Math.min(10 * 2 ** (attempt - 1), 300);
/**
 * A download that throws is an attempt too. Its own bound is about a day, so an outage of an hour costs no recording.
 * A file too large is refused at once, since asking again changes nothing.
 */
const UNREACHABLE_ATTEMPTS = 50;
const unreachableRetrySeconds = (attempt: number) => Math.min(10 * 2 ** (attempt - 1), 1800);
const TOO_LARGE = "recording_too_large";

export interface ImportConfig { storageDir: string; downloadRecording: DownloadRecording; attempts?: number; retryAfterSeconds?: number;
  notReadyAttempts?: number; notReadyRetrySeconds?: number;
  unreachableAttempts?: number;
  analyse?: (input: ImportAnalysisInput) => Promise<ImportAnalysis> }

export async function importCompletedSegments(owner: EngineLease, config: ImportConfig): Promise<void> {
  const attempts = config.attempts ?? IMPORT_ATTEMPTS, retryAfterSeconds = config.retryAfterSeconds ?? IMPORT_RETRY_SECONDS;
  const due = await db.select({ segment: recordingSegments, recording: recordings, binding: adapterBindings, startBoundary: recordingProfiles.startBoundary })
    .from(recordingSegments)
    .innerJoin(recordings, eq(recordings.id, recordingSegments.recordingId))
    .innerJoin(recordingProfiles, eq(recordingProfiles.id, recordingSegments.profileId))
    .innerJoin(adapterBindings, and(eq(adapterBindings.ourId, recordingSegments.id), eq(adapterBindings.ourKind, "recording_segment"), eq(adapterBindings.driver, driverConfig().id)))
    .where(and(eq(recordingSegments.importState, "pending"), eq(recordings.state, "stopped"),
      sql`NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${recordings.interactionId} AND e.type = 'recording.import_retry'
        AND e.payload->>'segmentId' = ${recordingSegments.id} AND e.recorded_at > clock_timestamp() - make_interval(secs => ${retryAfterSeconds}))`,
      // Nor one the provider said is not ready, until its back-off has passed.
      sql`NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${recordings.interactionId} AND e.type = 'recording.import_not_ready'
        AND e.payload->>'segmentId' = ${recordingSegments.id}
        AND e.recorded_at > clock_timestamp() - make_interval(secs => (e.payload->>'retryAfterSeconds')::int))`))
    // A segment refused before, or not ready at the provider, goes behind those never tried, so it cannot head every
    // batch.
    .orderBy(sql`(SELECT max(e.recorded_at) FROM call_events e WHERE e.interaction_id = ${recordings.interactionId}
      AND e.type IN ('recording.import_retry', 'recording.import_not_ready') AND e.payload->>'segmentId' = ${recordingSegments.id}) NULLS FIRST`,
    recordingSegments.id).limit(5);
  for (const { segment, recording, binding, startBoundary } of due) {
    let got: Awaited<ReturnType<DownloadRecording>>;
    try { got = await config.downloadRecording({ scope: binding.providerScope, id: binding.providerId }, segment.declaredChannels); }
    catch (error) { await notReady(owner, config, segment, recording, error instanceof Error ? error.message : String(error)); continue; }
    // Not ready yet at the provider (a driver's named fault is final): an attempt, backed off, and bounded.
    if (got.status === 404 && !got.fault) { await notReady(owner, config, segment, recording); continue; }
    const faults: string[] = [];
    if (got.status !== 200) faults.push(got.fault ?? `http_${got.status}`);
    const clock = got.status === 200 ? await pauseClock(recording.id, segment.id) : null;
    // An analysis that throws, or a worker that dies (out of memory on a long call), is this segment's fault: retried,
    // then failed with an alert, never a throw out of the pass that stops every other import.
    let audio: ImportAnalysis | null = null;
    if (got.status === 200) {
      try { audio = await (config.analyse ?? analyseInWorker)({ body: got.body, pauses: clock && { clock: clock.pauses, wallMs: clock.wallMs } }); }
      catch (error) { faults.push(`analysis_error:${error instanceof Error ? error.message : String(error)}`); }
    }
    if (audio?.readFault) faults.push(audio.readFault);
    const info = audio?.info ?? null, mp3 = audio?.format === "mp3";
    if (info) {
      if (info.channels !== segment.declaredChannels) faults.push(`channels_${info.channels}_declared_${segment.declaredChannels}`);
      const rateFault = sampleRateFault(info.sampleRate);
      if (rateFault) faults.push(rateFault);
      if (info.bitsPerSample !== 16) faults.push(`bits_${info.bitsPerSample}`);
      const lengthFault = durationFault(info, segment.durationMs, getDriver().recordingDurationExact, startBoundary);
      if (lengthFault) faults.push(lengthFault);
    }
    // The worker read every file that decodes; its reads count (and its error is a fault) only where they ran before.
    if (info && !faults.length && audio!.analysisError) faults.push(`analysis_error:${audio!.analysisError}`);
    const energy = info && !faults.length ? audio!.energy : null;
    if (energy?.identical) faults.push("identical_channels");
    // Where each recording pause sits in this file: found, or the segment is quarantined (never fail open).
    const gaps = info && !faults.length && info.channels === 2 && clock ? placePauses(clock, audio!.gaps!.found, info.durationMs) : null;
    const e4 = info && !faults.length && info.channels === 2 ? audio!.e4 : null;
    const talk = e4 ? audio!.talk : null;
    const sha256 = audio?.sha256 ?? null;
    let storageKey: string | null = null;
    if (!faults.length) {
      if (await mkdir(path.join(config.storageDir, "recordings"), { recursive: true })) await syncDir(config.storageDir);
      storageKey = `recordings/${segment.id}.${mp3 ? "mp3" : "wav"}`;
      // On disk (file and directory) before the commit says `imported`: the provider's copy may be deleted on it.
      await writeFileDurably(path.join(config.storageDir, storageKey), got.body, 0o600);
    }
    const timeline = await participantTimeline(recording.interactionId);
    const agentPresent = timeline.some(t => t.role === "agent" && t.type === "member.joined");
    // A channel is silent only if it is silent outside the paused spans.
    const placed = gaps?.result.kind === "silence" ? gaps.result.spans : [];
    const silent = energy ? (placed.length ? audio!.gaps!.rmsOutside! : energy.rms).map(r => r < 1e-4) : [];
    const state = faults.length ? "failed" : gaps?.result.kind === "not-found" ? "quarantined"
      : silent.some(Boolean) && agentPresent ? "attribution_suspect" : "imported";
    let final: number | null = null;
    await decide(owner, async d => {
      const [row] = await d.tx.select().from(recordingSegments).where(eq(recordingSegments.id, segment.id)).for("update");
      if (row.importState !== "pending") return;
      const [interaction] = await d.tx.execute<{ tenant_id: string; client_id: string }>(sql`SELECT tenant_id, client_id FROM interactions WHERE id = ${recording.interactionId}`);
      const scope = { tenantId: interaction.tenant_id, clientId: interaction.client_id, interactionId: recording.interactionId };
      const read = { faults, channels: info?.channels ?? null, durationMs: info?.durationMs ?? null, ...(info ? { sampleRate: info.sampleRate } : {}), ...(mp3 ? { format: "mp3" } : {}) };
      let attempt = 1;
      if (faults.length) {
        const [prior] = await d.tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM call_events WHERE interaction_id = ${recording.interactionId}
          AND type = 'recording.import_retry' AND payload->>'segmentId' = ${segment.id}`);
        attempt = prior.n + 1;
        if (attempt < attempts) {
          // Still pending, its provider duration untouched: the next pass after the wait downloads it afresh.
          await d.event("recording.import_retry", { recordingId: recording.id, segmentId: segment.id, attempt, of: attempts, retryAfterSeconds, ...read }, scope);
          return;
        }
      }
      await d.tx.update(recordingSegments).set({ importState: state, storageKey, sha256: faults.length ? null : sha256,
        durationMs: info?.durationMs ?? segment.durationMs, participantTimeline: timeline }).where(eq(recordingSegments.id, segment.id));
      await d.tx.update(recordings).set({ state: faults.length ? "failed" : "imported" }).where(eq(recordings.id, recording.id));
      if (gaps && gaps.result.kind !== "none") await recordPauseGaps(d, scope, segment.id, gaps);
      await d.event(faults.length ? "recording.import_failed" : "recording.imported", { recordingId: recording.id, segmentId: segment.id,
        importState: state, ...read, sha256: faults.length ? null : sha256, ...(faults.length ? { attempts: attempt } : {}),
        rms: energy?.rms ?? null, e4, ...(talk ? { talk } : {}), ...(gaps && gaps.result.kind !== "none" ? { pauses: gaps.result.kind } : {}) }, scope);
      if (faults.length) {
        await d.event("alert.raised", { kind: "recording_import_failed", recordingId: recording.id, segmentId: segment.id, faults, attempts: attempt }, scope);
        final = attempt;
      }
      await decideAi(d, scope, { segmentId: segment.id, recordingId: recording.id });
    });
    if (final !== null) console.error(`Cape recording import: ${segment.id} refused after ${final} attempt(s): ${faults.join(", ")}; the provider keeps its copy`);
  }
}

async function notReady(owner: EngineLease, config: ImportConfig, segment: typeof recordingSegments.$inferSelect, recording: typeof recordings.$inferSelect,
  thrown?: string) {
  const bound = thrown === undefined ? config.notReadyAttempts ?? NOT_READY_ATTEMPTS : thrown === TOO_LARGE ? 1 : config.unreachableAttempts ?? UNREACHABLE_ATTEMPTS;
  const wait = thrown === undefined ? notReadyRetrySeconds : unreachableRetrySeconds;
  let gaveUp: number | null = null;
  await decide(owner, async d => {
    const [row] = await d.tx.select().from(recordingSegments).where(eq(recordingSegments.id, segment.id)).for("update");
    if (row.importState !== "pending") return;
    const [interaction] = await d.tx.execute<{ tenant_id: string; client_id: string }>(sql`SELECT tenant_id, client_id FROM interactions WHERE id = ${recording.interactionId}`);
    const scope = { tenantId: interaction.tenant_id, clientId: interaction.client_id, interactionId: recording.interactionId };
    const [prior] = await d.tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM call_events WHERE interaction_id = ${recording.interactionId}
      AND type = 'recording.import_not_ready' AND payload->>'segmentId' = ${segment.id} AND payload ? 'error' = ${thrown !== undefined}`);
    const attempt = prior.n + 1;
    if (attempt < bound) {
      await d.event("recording.import_not_ready", { recordingId: recording.id, segmentId: segment.id, attempt, of: bound,
        retryAfterSeconds: config.notReadyRetrySeconds ?? wait(attempt), ...(thrown === undefined ? {} : { error: thrown.slice(0, 200) }) }, scope);
      return;
    }
    const faults = [thrown === undefined ? "provider_not_ready" : thrown === TOO_LARGE ? TOO_LARGE : "provider_unreachable"];
    await d.tx.update(recordingSegments).set({ importState: "failed", storageKey: null, sha256: null }).where(eq(recordingSegments.id, segment.id));
    await d.tx.update(recordings).set({ state: "failed" }).where(eq(recordings.id, recording.id));
    await d.event("recording.import_failed", { recordingId: recording.id, segmentId: segment.id, importState: "failed", faults, channels: null,
      durationMs: null, sha256: null, attempts: attempt }, scope);
    await d.event("alert.raised", { kind: "recording_import_failed", recordingId: recording.id, segmentId: segment.id, faults, attempts: attempt }, scope);
    await decideAi(d, scope, { segmentId: segment.id, recordingId: recording.id });
    gaveUp = attempt;
  });
  if (gaveUp !== null) console.error(`Cape recording import: ${segment.id} ${thrown === undefined ? "never ready at the provider" : `not downloaded (${thrown.slice(0, 200)})`} after ${gaveUp} attempt(s); the provider keeps its copy`);
}

async function participantTimeline(interactionId: string) {
  const rows = await db.select({ type: callEvents.type, payload: callEvents.payload, occurredAt: callEvents.occurredAt }).from(callEvents)
    .where(and(eq(callEvents.interactionId, interactionId), inArray(callEvents.type, ["member.joined", "member.left", "member.held", "member.unheld"])))
    .orderBy(callEvents.logPosition);
  const legIds = [...new Set(rows.map(r => String(r.payload.legId)))];
  const roles = legIds.length ? await db.select({ id: legs.id, role: legs.role }).from(legs).where(inArray(legs.id, legIds)) : [];
  return rows.map(r => ({ type: r.type, legId: String(r.payload.legId), role: roles.find(x => x.id === r.payload.legId)?.role ?? "unknown",
    at: r.occurredAt?.toISOString() ?? null }));
}

/**
 * A pause asked for but never sent cannot be placed, so it counts as not found: the agent may have taken details
 * while it read "Pausing…". Null when the recording had no pause.
 */
async function pauseClock(recordingId: string, segmentId: string) {
  // A pause is measured from its FIRST confirmation: a later read never shortens what must be silent. One the provider
  // undid is never placed: its segment is held for review.
  const rows = await db.execute<{ id: string; sent_at: Date | null; first_confirmed_at: Date | null; resume_sent_at: Date | null;
    resume_confirmed_at: Date | null; close_reason: string | null; verification: string; undone: boolean }>(sql`
    SELECT p.id, p.first_confirmed_at, p.resume_confirmed_at, p.close_reason, p.verification, p.undone_at IS NOT NULL AS undone,
      (SELECT min(s.pre_send_at) FROM commands c JOIN command_submissions s ON s.command_id = c.id
        WHERE c.desired_effect->>'kind' = 'recording.pause' AND c.desired_effect->>'pauseId' = p.id) AS sent_at,
      (SELECT min(s.pre_send_at) FROM command_submissions s WHERE s.command_id = p.resume_command_id) AS resume_sent_at
    FROM recording_pauses p WHERE p.recording_id = ${recordingId} AND NOT p.withdrawn ORDER BY p.pause_requested_at`);
  if (!rows.length) return null;
  const [clock] = await db.execute<{ anchor: Date | null; ended: Date | null }>(sql`SELECT
    COALESCE(s.capture_started_at, (SELECT e.recorded_at FROM call_events e WHERE e.interaction_id = r.interaction_id AND e.type = 'recording.capturing'
      AND e.payload->>'segmentId' = s.id ORDER BY e.log_position LIMIT 1)) AS anchor,
    COALESCE((SELECT max(l.ended_at) FROM legs l WHERE l.interaction_id = r.interaction_id AND l.role = 'customer'),
      (SELECT max(m.ended_at) FROM media_sessions m WHERE m.interaction_id = r.interaction_id AND m.kind = 'main-customer'),
      (SELECT i.closed_at FROM interactions i WHERE i.id = r.interaction_id)) AS ended
    FROM recording_segments s JOIN recordings r ON r.id = s.recording_id WHERE s.id = ${segmentId}`);
  const anchor = clock?.anchor ? new Date(clock.anchor).getTime() : null;
  const ms = (at: Date | null) => at && anchor !== null ? new Date(at).getTime() - anchor : null;
  const unplaceable = rows.filter(r => !r.sent_at || anchor === null || r.undone).map(r => r.id);
  const pauses: PauseClock[] = rows.filter(r => r.sent_at && anchor !== null).map(r => ({ id: r.id, sentMs: ms(r.sent_at)!, confirmedMs: ms(r.first_confirmed_at),
    resumeSentMs: r.close_reason === "resumed" ? ms(r.resume_sent_at) : null, resumeConfirmedMs: r.close_reason === "resumed" ? ms(r.resume_confirmed_at) : null }));
  return { rows, pauses, unplaceable, wallMs: ms(clock?.ended ?? null) };
}

function placePauses({ rows, pauses, unplaceable, wallMs }: NonNullable<Awaited<ReturnType<typeof pauseClock>>>, found: GapResult, fileMs: number) {
  const result: GapResult = unplaceable.length ? { kind: "not-found", missing: [...new Set([...unplaceable, ...(found.kind === "not-found" ? found.missing : [])])] } : found;
  const placed = found.kind === "silence" || found.kind === "cut" ? found.spans : [];
  const cuts = Object.fromEntries(placed.map(span => {
    const p = pauses.find(x => x.id === span.id)!;
    return [span.id, { ...aiCutSpan(p, span, fileMs), gapLengthMs: span.position === "estimated" ? Math.round(pauseLengthMs(p, wallMs ?? fileMs)) : null }];
  }));
  return { result, placed, cuts, verification: Object.fromEntries(rows.map(r => [r.id, r.verification])), undone: rows.filter(r => r.undone).map(r => r.id) };
}

/** On its own worker thread, so the engine keeps its ticks. It loads TypeScript through tsx, as the engine does. */
const HERE = typeof __dirname === "string" ? __dirname : path.dirname(fileURLToPath(import.meta.url));
function analyseInWorker(input: ImportAnalysisInput): Promise<ImportAnalysis> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(HERE, "import-worker.ts"), { workerData: { cape: "recording-import", input }, execArgv: ["--import", "tsx"] });
    let settled = false;
    const done = (fn: () => void) => { if (settled) return; settled = true; fn(); void worker.terminate(); };
    worker.on("message", (m: { ok: true; out: ImportAnalysis } | { ok: false; error: string }) => done(() => m.ok ? resolve(m.out) : reject(new Error(m.error))));
    worker.on("error", error => done(() => reject(error)));
    worker.on("exit", code => done(() => reject(new Error(`import worker exited ${code} before answering`))));
  });
}

/** A pause not found holds the segment for review: admins only, never to AI. */
async function recordPauseGaps(d: Parameters<Parameters<typeof decide>[1]>[0], scope: { tenantId: string; clientId: string; interactionId: string },
  segmentId: string, gaps: NonNullable<Awaited<ReturnType<typeof placePauses>>>): Promise<void> {
  const missing = gaps.result.kind === "not-found" ? gaps.result.missing : [];
  for (const span of gaps.placed) if (!missing.includes(span.id)) {
    const cut = gaps.cuts[span.id];
    await d.tx.execute(sql`UPDATE recording_pauses SET found_in_file = ${span.position}, file_from_ms = ${Math.round(span.fromMs)}, file_to_ms = ${Math.round(span.toMs)},
      cut_from_ms = ${cut.fromMs}, cut_to_ms = ${cut.toMs}, gap_length_ms = ${cut.gapLengthMs} WHERE id = ${span.id}`);
  }
  for (const id of missing) await d.tx.execute(sql`UPDATE recording_pauses SET found_in_file = 'not-found', file_from_ms = NULL, file_to_ms = NULL,
    cut_from_ms = NULL, cut_to_ms = NULL, gap_length_ms = NULL WHERE id = ${id}`);
  const manifest = gaps.placed.filter(s => !missing.includes(s.id)).map(s => ({ pauseId: s.id, fromMs: Math.round(s.fromMs), toMs: Math.round(s.toMs),
    position: s.position, verification: gaps.verification[s.id] ?? null }));
  await d.tx.update(recordingSegments).set({ pauseSpans: manifest }).where(eq(recordingSegments.id, segmentId));
  if (!missing.length) return;
  // `undone`: the pauses the provider recorded during (said apart from a gap the import couldn't find).
  const undone = gaps.undone.filter(id => missing.includes(id));
  await d.event("recording.pause_gap_not_found", { segmentId, missing, undone }, scope);
  await d.event("alert.raised", { kind: "recording_pause_gap_not_found", audience: "lead", segmentId, missing, undone }, scope);
}
