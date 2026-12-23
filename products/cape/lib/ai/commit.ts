import { eq, sql } from "drizzle-orm";
import { callAi, transcripts, type TranscriptChannel } from "@/lib/db/schema/ai";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { enqueueAnalyze } from "./jobs";
import { readAiPolicy } from "./policy";

/**
 * One leased decision: a transcript is written only if the ownership generation is still the job's and its recording still exists.
 * A result that lost its generation is discarded, and what it cost stays in `ai_usage`. The event carries ids and counts only: the
 * log never holds a word of the call.
 */
export interface TranscriptCommit {
  segmentId: string; generation: number; route: string; model: string; channels: TranscriptChannel[];
  languageSpans: { channel: number; lang: string; ms: number }[]; redactions: Record<string, number>; audioSha256: string; holdCutMs: number;
}

export async function commitTranscript(owner: EngineLease, c: TranscriptCommit): Promise<"committed" | "stale"> {
  return decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, c.segmentId)).for("update");
    if (!row || row.ownershipGeneration !== c.generation || !["queued", "transcribing"].includes(row.state)) return "stale" as const;
    // The segment row, shared: retention takes it FOR UPDATE, so the two serialise. Audio deleted meanwhile: nothing is
    // kept, and the call says why.
    const [segment] = await d.tx.execute<{ deleted: boolean }>(sql`SELECT deleted_at IS NOT NULL AS deleted FROM recording_segments
      WHERE id = ${c.segmentId} FOR SHARE`);
    if (segment?.deleted) {
      await d.tx.update(callAi).set({ state: "excluded", excludedReason: "audio_deleted", ownershipGeneration: c.generation + 1, updatedAt: new Date() })
        .where(eq(callAi.segmentId, c.segmentId));
      await d.event("ai.excluded", { segmentId: c.segmentId, reason: "audio_deleted", ownershipGeneration: c.generation },
        { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
      return "stale" as const;
    }
    const [{ revision }] = await d.tx.execute<{ revision: number }>(sql`SELECT COALESCE(max(revision), 0)::int + 1 AS revision FROM transcripts WHERE segment_id = ${c.segmentId}`);
    const id = newId("trn");
    await d.tx.insert(transcripts).values({ id, segmentId: c.segmentId, interactionId: row.interactionId, tenantId: row.tenantId, clientId: row.clientId,
      revision, ownershipGeneration: c.generation, sttRoute: c.route, sttModel: c.model, languageSpans: c.languageSpans, channels: c.channels,
      redactions: c.redactions, audioSha256: c.audioSha256, holdCutMs: c.holdCutMs });
    const policy = await readAiPolicy(d.tx, row.tenantId);
    const analyzeJob = policy?.summarise ? await enqueueAnalyze(d.tx, { segmentId: c.segmentId, generation: c.generation, transcriptId: id, revision }) : null;
    await d.tx.update(callAi).set({ state: analyzeJob ? "analysing" : "ready", ...(analyzeJob ? { jobId: analyzeJob } : {}), updatedAt: new Date() })
      .where(eq(callAi.segmentId, c.segmentId));
    await d.event("transcript.ready", { segmentId: c.segmentId, transcriptId: id, revision, route: c.route, model: c.model,
      ownershipGeneration: c.generation, utterances: c.channels.map(ch => ({ channel: ch.channel, count: ch.utterances.length })),
      redactions: c.redactions, holdCutMs: c.holdCutMs }, { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
    return "committed" as const;
  });
}
