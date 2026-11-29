import { eq, sql } from "drizzle-orm";
import { callAi, transcripts, type TranscriptChannel } from "@/lib/db/schema/ai";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { enqueueAnalyze } from "./jobs";
import { readAiPolicy } from "./policy";

/**
 * A transcript's commit (plan 05 A1; `06` r2 [M3]): one leased decision that writes it only if the segment's ownership
 * generation is still the job's, and its recording still exists (D18; review 7b I1). A Retry, or AI switched off, bumps the generation while a vendor call is in flight;
 * that call's result is then discarded here — never stored, never on the call — and what it cost stays in `ai_usage`.
 *
 * The transcript is the next revision of the segment's; `call_ai` goes to `ready` — or, when the tenant's policy
 * summarises (stage 7c), to `analysing` with the revision's `ai.analyze` job queued in this same decision. The one
 * event, `transcript.ready`, carries ids and counts only — the log never holds a word of the call (`05` v3 PD-2).
 */
export interface TranscriptCommit {
  segmentId: string; generation: number; route: string; model: string; channels: TranscriptChannel[];
  languageSpans: { channel: number; lang: string; ms: number }[]; redactions: Record<string, number>; audioSha256: string; holdCutMs: number;
}

export async function commitTranscript(owner: EngineLease, c: TranscriptCommit): Promise<"committed" | "stale"> {
  return decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, c.segmentId)).for("update");
    if (!row || row.ownershipGeneration !== c.generation || !["queued", "transcribing"].includes(row.state)) return "stale" as const;
    // Review 7b I1 (D18): the segment row, shared — retention takes it FOR UPDATE, so the two serialise. Audio deleted
    // meanwhile: nothing is kept, and the call says why.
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
    // Stage 7c: the summary of this revision, queued with it — or none, and the call is ready.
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
