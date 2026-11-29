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
 * `ai.transcribe` (plan 05 A1): one recording segment, our stored copy, to the Codefox Admin gateway's transcriber, and
 * back as a two-lane transcript — or a named failure.
 *
 *  1. Judged again before anything happens, and again immediately before each lane is sent (review 7b C1): the
 *     same `eligibility()` the import ran, on fresh facts (`./facts.ts`). A call that may no longer go is excluded
 *     with its reason. The ownership generation must still be the row's (`06` r2 [M3]).
 *  2. The audio is OUR copy (`STORAGE_DIR`), never the provider's — Telnyx deletes its own a minute after import. A
 *     worker thread reads, hashes, decodes and splits it (`./prepare.ts`, review 7b I2); it must hash to what the
 *     import recorded: gone is `audio_missing`, different is `hash_mismatch`. Holds are cut from channel 2.
 *  3. Codefox Admin must be connected (`./stt`, the suite's one AI rule; `route_unconfigured` without it), and Admin
 *     must not already say it would refuse (Cape
 *     switched off there, a limit reached, no key for the model it routes Cape's transcripts to): the refusal ends the
 *     job before any audio is sent. The request asks for the `transcribe` tier and names no model; it carries the
 *     tenant's words to expect (Settings → AI).
 *     Admin prices every request and holds Cape's limits; Cape keeps no prices or budget of its own.
 *  4. Each lane goes to the gateway on its own; each answered request is recorded in `ai_usage` with the model that
 *     heard it, for the call's audit.
 *  5. Each utterance is mapped back onto the file, dropped if it is silence or Whisper's invention (Arctic's filter,
 *     plus the lane's energy), the lane is redacted as one stream when the policy says so (`./redact.ts`), and the
 *     transcript is committed — only if the generation is still this job's and the audio still exists (`./commit.ts`).
 */
/** The silence filter's floor on the worker's 100 ms envelope: a third of the speech floor (`heardBetween`'s). */
const HEARD_FLOOR = SPEECH_FLOOR / 3;
export interface TranscribeDeps {
  /** The transcriber (`./stt/index.ts`): Admin's gateway; null while Admin isn't connected. */
  stt: SttAdapter | null; storageDir: string;
  /** The Codefox Admin gateway's answer (`./gateway.ts`, cached); null, or absent, when there is none to ask. */
  gateway?: () => Promise<GatewayState | null>;
}
/** Under this, a lane is not worth a request (and every vendor rejects or pads it). */
const MIN_LANE_MS = 300;

/** The call may not go (now): excluded with its reason, its generation bumped, an event with the reason only. */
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

/** Review 7b C1: judged again, immediately before a send. False: excluded (or someone else's now) — send nothing. */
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
    if (!row || row.ownershipGeneration !== generation || !["queued", "transcribing"].includes(row.state)) return; // someone else's now
    if (!await stillMayGo(owner, segmentId, generation, null)) return;
    const policy = (await readAiPolicy(db, row.tenantId))!;
    const adapter = deps.stt;
    if (!adapter) throw new AiJobError("route_unconfigured", false, "no transcriber: Cape is not connected to Codefox Admin's AI gateway (CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET)");
    const route = TRANSCRIBE_ROUTE;
    // A refusal the gateway has already said it would give ends the job here, before any audio is sent.
    const gw = await deps.gateway?.() ?? null;
    const preflight = gw && gatewayPreflight(gw, "transcription");
    if (preflight && !preflight.ok) throw new AiJobError(preflight.code, false, preflight.detail);
    const externalUserId = await aiAttributionUser(db, row.tenantId, row.interactionId) ?? undefined;

    // 2. Our copy. The worker reads it, hashes it, and writes each lane (review 7b I2: none of it on this thread).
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
    // Stage 5d: the call's recording pauses as the import placed them in this file — cut from both lanes, never sent; review
    // I3: conservatively, from each one's first confirmation − 3 s to its Resume's confirmation + 3 s (the import's
    // `cut_from_ms`/`cut_to_ms`), whatever silent run was found; a gap the provider cut out, 3 s either side of the splice.
    // (One the import could not place keeps the call away altogether: `judge`, `pause_not_found`.)
    const paused = await db.execute<{ from_ms: number; to_ms: number; position: string; splice_ms: number; gap_ms: number | null }>(sql`SELECT
      cut_from_ms AS from_ms, cut_to_ms AS to_ms, found_in_file AS position, file_from_ms AS splice_ms, gap_length_ms AS gap_ms FROM recording_pauses
      WHERE segment_id = ${segmentId} AND found_in_file IN ('found', 'estimated') AND cut_from_ms IS NOT NULL AND NOT withdrawn ORDER BY file_from_ms`);
    const work = await mkdtemp(path.join(root, "ai-work-"));
    try {
      const prepared = await prepareAudio({ file, outDir: work, durationMs: segment.duration_ms,
        holdEvents: events.map(e => ({ type: e.type, at: new Date(e.at).toISOString() })), anchorAt: anchor ? new Date(anchor.at).toISOString() : null,
        pauseSpans: paused.map(p => ({ fromMs: Number(p.from_ms), toMs: Number(p.to_ms) })),
        // Review M9: where the provider cut a gap out, the call's clock runs ahead of the file — holds after it are moved back.
        splices: paused.filter(p => p.position === "estimated" && p.gap_ms).map(p => ({ fileMs: Number(p.splice_ms), lengthMs: Number(p.gap_ms) })) }, signal);
      if (prepared.sha256 !== segment.sha256) throw new AiJobError("hash_mismatch", false, "the stored file does not match the import's hash");

      const [marked] = await db.update(callAi).set({ state: "transcribing", updatedAt: new Date() })
        .where(and(eq(callAi.segmentId, segmentId), eq(callAi.ownershipGeneration, generation))).returning({ segmentId: callAi.segmentId });
      if (!marked) return;

      // 4–5. Each lane on its own, judged again just before it is sent; each answered request recorded (Admin prices it).
      const counts: Partial<Record<RedactionKind, number>> = {}, channels: TranscriptChannel[] = [], spans: { channel: number; lang: string; ms: number }[] = [];
      const usage = (ms: number, model: string) => db.insert(aiUsage).values({ tenantId: row.tenantId,
        interactionId: row.interactionId, segmentId, jobId: job.id, kind: "stt", route, model, audioMs: ms });
      // What heard the lanes, as Admin's answers say (the transcript records it); nothing sent, nothing heard.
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
