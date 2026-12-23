import { openAsBlob } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { db } from "@/lib/db/client";
import { aiUsage, callAi, type TranscriptChannel } from "@/lib/db/schema/ai";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { SPEECH_FLOOR } from "./audio";
import { commitTranscript } from "./commit";
import { AiJobError } from "./jobs";
import { readAiPolicy } from "./policy";
import type { RedactionKind } from "./redact";
import { englishTag, laneUtterances } from "./utterances";
import { judge } from "./facts";
import { prepareAudio } from "./prepare";
import type { SttAdapter } from "./stt/types";
import { SttError } from "./stt/types";
import { UNSAID_MODEL } from "./stt/groq";
import { gatewayPreflight, TRANSCRIBE_ROUTE, type GatewayState } from "./gateway";
import { aiAttributionUser } from "./attribution";

/**
 * One recording segment to the gateway's transcriber, and back as a two-lane transcript. The call is judged again before anything
 * happens and immediately before each lane is sent. The audio is our stored copy, never the provider's, and must hash to what the
 * import recorded. The transcript is committed only if the ownership generation is still this job's and the audio still exists.
 */
/** The silence filter's floor on the worker's 100 ms envelope: a third of the speech floor. */
const HEARD_FLOOR = SPEECH_FLOOR / 3;
export interface TranscribeDeps {
  /** The transcriber (`./stt/index.ts`): Admin's gateway; null while Admin isn't connected. */
  stt: SttAdapter | null; storageDir: string;
  gateway?: () => Promise<GatewayState | null>;
}
/** Under this, a lane is not worth a request (and every vendor rejects or pads it). */
const MIN_LANE_MS = 300;

async function exclude(owner: EngineLease, segmentId: string, generation: number, reason: string) {
  await decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, segmentId)).for("update");
    if (!row || row.ownershipGeneration !== generation || !["queued", "transcribing"].includes(row.state)) return;
    await d.tx.update(callAi).set({ state: "excluded", excludedReason: reason, ownershipGeneration: generation + 1, updatedAt: new Date() })
      .where(eq(callAi.segmentId, segmentId));
    await d.event("ai.excluded", { segmentId, reason, ownershipGeneration: generation },
      { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
  });
}

/** Judged again, immediately before a send. False: excluded (or someone else's now): send nothing. */
async function stillMayGo(owner: EngineLease, segmentId: string, generation: number, speechMs: number | null): Promise<boolean> {
  const [row] = await db.select({ generation: callAi.ownershipGeneration, state: callAi.state }).from(callAi).where(eq(callAi.segmentId, segmentId));
  if (row?.generation !== generation || !["queued", "transcribing"].includes(row.state)) return false;
  const judged = await judge(db, segmentId, { speechMs });
  if (!judged) return false;
  if (!judged.verdict.eligible) { await exclude(owner, segmentId, generation, judged.verdict.reason); return false; }
  return true;
}

export function transcribeHandler(owner: EngineLease, deps: TranscribeDeps) {
  return async (job: JobRow, signal: AbortSignal): Promise<void> => {
    const segmentId = String(job.payload.segmentId), generation = Number(job.payload.ownershipGeneration);
    const [row] = await db.select().from(callAi).where(eq(callAi.segmentId, segmentId));
    if (!row || row.ownershipGeneration !== generation || !["queued", "transcribing"].includes(row.state)) return;
    if (!await stillMayGo(owner, segmentId, generation, null)) return;
    const policy = (await readAiPolicy(db, row.tenantId))!;
    const adapter = deps.stt;
    if (!adapter) throw new AiJobError("route_unconfigured", false, "no transcriber: Cape is not connected to Foxden Admin's AI gateway (CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET)");
    const route = TRANSCRIBE_ROUTE;
    // A refusal the gateway has already said it would give ends the job here, before any audio is sent.
    const gw = await deps.gateway?.() ?? null;
    const preflight = gw && gatewayPreflight(gw, "transcription");
    if (preflight && !preflight.ok) throw new AiJobError(preflight.code, false, preflight.detail);
    const externalUserId = await aiAttributionUser(db, row.tenantId, row.interactionId) ?? undefined;

    // The worker reads, hashes and writes the lanes: none of it on this thread.
    const [segment] = await db.execute<{ storage_key: string | null; sha256: string | null; duration_ms: number | null }>(sql`
      SELECT storage_key, sha256, duration_ms FROM recording_segments WHERE id = ${segmentId}`);
    if (!segment?.storage_key) throw new AiJobError("audio_missing", false, "the segment has no stored audio");
    const root = path.resolve(deps.storageDir), file = path.resolve(root, segment.storage_key);
    if (!file.startsWith(root + path.sep)) throw new AiJobError("audio_missing", false, "storage key outside the store");
    try { await access(file); }
    catch { throw new AiJobError("audio_missing", false, "the stored file is gone"); }
    const events = await db.execute<{ type: string; at: Date }>(sql`SELECT e.type, COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
      WHERE e.interaction_id = ${row.interactionId} AND e.type IN ('hold.started', 'hold.ended', 'hold.capped') ORDER BY e.log_position`);
    const [anchor] = await db.execute<{ at: Date }>(sql`SELECT COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
      WHERE e.interaction_id = ${row.interactionId} AND e.type = 'recording.capturing' AND e.payload->>'segmentId' = ${segmentId} ORDER BY e.log_position LIMIT 1`);
    // The recording pauses as the import placed them: cut from both lanes, never sent, from 3 s before each one's first
    // confirmation to 3 s after its Resume's, whatever silent run was found. One the import could not place keeps the
    // call away altogether.
    const paused = await db.execute<{ from_ms: number; to_ms: number; position: string; splice_ms: number; gap_ms: number | null }>(sql`SELECT
      cut_from_ms AS from_ms, cut_to_ms AS to_ms, found_in_file AS position, file_from_ms AS splice_ms, gap_length_ms AS gap_ms FROM recording_pauses
      WHERE segment_id = ${segmentId} AND found_in_file IN ('found', 'estimated') AND cut_from_ms IS NOT NULL AND NOT withdrawn ORDER BY file_from_ms`);
    const work = await mkdtemp(path.join(root, "ai-work-"));
    try {
      const prepared = await prepareAudio({ file, outDir: work, durationMs: segment.duration_ms,
        holdEvents: events.map(e => ({ type: e.type, at: new Date(e.at).toISOString() })), anchorAt: anchor ? new Date(anchor.at).toISOString() : null,
        pauseSpans: paused.map(p => ({ fromMs: Number(p.from_ms), toMs: Number(p.to_ms) })),
        // Where the provider cut a gap out, the call's clock runs ahead of the file: holds after it are moved back.
        splices: paused.filter(p => p.position === "estimated" && p.gap_ms).map(p => ({ fileMs: Number(p.splice_ms), lengthMs: Number(p.gap_ms) })) }, signal);
      if (prepared.sha256 !== segment.sha256) throw new AiJobError("hash_mismatch", false, "the stored file does not match the import's hash");

      const [marked] = await db.update(callAi).set({ state: "transcribing", updatedAt: new Date() })
        .where(and(eq(callAi.segmentId, segmentId), eq(callAi.ownershipGeneration, generation))).returning({ segmentId: callAi.segmentId });
      if (!marked) return;

      // 4–5. Each lane on its own, judged again just before it is sent; each answered request recorded (Admin prices it).
      const counts: Partial<Record<RedactionKind, number>> = {}, channels: TranscriptChannel[] = [], spans: { channel: number; lang: string; ms: number }[] = [];
      const usage = (ms: number, model: string) => db.insert(aiUsage).values({ tenantId: row.tenantId,
        interactionId: row.interactionId, segmentId, jobId: job.id, kind: "stt", route, model, audioMs: ms });
      let model: string = UNSAID_MODEL;
      for (const l of prepared.lanes) {
        const role = l.channel === 1 ? "customer" as const : "agent" as const;
        if (l.sentMs < MIN_LANE_MS) { channels.push({ channel: l.channel, role, utterances: [] }); continue; }
        if (!await stillMayGo(owner, segmentId, generation, prepared.speechMs)) return;
        let result;
        try {
          result = await adapter.transcribe({ audio: await openAsBlob(l.path, { type: "audio/wav" }), durationMs: l.sentMs,
            language: policy.languages[0] ?? "en", vocabulary: policy.vocabulary, signal, externalUserId, onAnswered: async (ms, heard) => { await usage(ms, heard); } });
        } catch (error) {
          if (error instanceof SttError) throw new AiJobError(error.code, error.retryable, error.message);
          throw error;
        }
        model = result.model;
        const env = prepared.envelope, rms = env.rms[l.channel - 1];
        const heard = (fromMs: number, toMs: number) => {
          for (let w = Math.floor(fromMs / env.windowMs); w <= Math.min(rms.length - 1, Math.floor(toMs / env.windowMs)); w++) if (rms[w] >= HEARD_FLOOR) return true;
          return false;
        };
        const utterances = laneUtterances(result.segments, l.kept, heard, result.language, { redact: policy.redact, counts });
        channels.push({ channel: l.channel, role, utterances });
        spans.push({ channel: l.channel, lang: englishTag(result.language), ms: utterances.reduce((n, u) => n + (u.endMs - u.startMs), 0) });
      }
      const committed = await commitTranscript(owner, { segmentId, generation, route, model, channels, languageSpans: spans, redactions: counts,
        audioSha256: prepared.sha256, holdCutMs: prepared.holdCutMs });
      if (committed === "stale") console.log(`Cape AI: ${segmentId}'s transcript was discarded: the call changed hands, or its audio was deleted, while it was made`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
}
