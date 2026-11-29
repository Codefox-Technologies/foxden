import { afterAll, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

// The re-transcribe pass's one destructive moment is the swap (ARC-165): the
// whole live transcript replaced by the full-recording generation, in one
// transaction. What has to hold in a real database: the new rows are sealed
// and indexed like live ones, a redacted span survives the pass (the pass
// re-reads the same audio, so the removed words come back under a new id,
// which no id tombstone stops), a failed swap leaves the live transcript
// standing, and the boot-recovery scan reads only what is genuinely pending.

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const db = await import("./db");
const { transcriptIndexTermSets } = await import("./transcript-crypto");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Board call",
    platform: "google_meet",
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    startedAt: "2026-09-10T10:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

/** Transcript segments the blind index (lib/transcript-crypto.ts) would match on `term`. */
async function transcriptHits(term: string): Promise<number> {
  let n = 0;
  for (const set of transcriptIndexTermSets(term)!) {
    const [row] = await sql<{ n: number }[]>`
      select count(*) as n from transcript_segments where bi_terms @> ${set}::text[]`;
    n += row.n;
  }
  return n;
}

async function seedLive(id: string, text: string) {
  await db.upsertMeeting(meeting(id));
  await db.appendTranscriptSegment(`bot_${id}`, { id: "s1", t: 0, tEnd: 5, speaker: "Ana", text });
  await db.appendTranscriptSegment(`bot_${id}`, { id: "s2", t: 10, tEnd: 15, speaker: "Ben", text: "Live second line" });
}

async function redactionsOf(id: string) {
  return sql<{ seg_id: string; t: number | null; t_end: number | null }[]>`
    select seg_id, t, t_end from transcript_redactions where meeting_id = ${id} order by seg_id`;
}

describe("swapTranscriptSegments", () => {
  it("replaces the live generation in one transaction, sealed and indexed like live rows", async () => {
    await seedLive("m_swap", "Live first line");
    const before = await db.listTranscriptAfter("m_swap", 0);
    const beforeSeqs = before.segments.map((s) => s.seq);
    const [liveKey] = await sql<{ key_id: string | null }[]>`
      select distinct key_id from transcript_segments where meeting_id = 'm_swap'`;

    const kept = await db.swapTranscriptSegments("m_swap", [
      { id: "r0", t: 0, tEnd: 6, speaker: "Ana", text: "Full pass one" },
      { id: "r1", t: 10, tEnd: 16, speaker: "Ben", text: "Full pass two" },
    ]);
    expect(kept).toBe(2);

    const after = await db.listTranscriptAfter("m_swap", 0);
    expect(after.segments.map((s) => ({ id: s.id, speaker: s.speaker, text: s.text }))).toEqual([
      { id: "r0", speaker: "Ana", text: "Full pass one" },
      { id: "r1", speaker: "Ben", text: "Full pass two" },
    ]);
    // Fresh identity seq values, all past the live generation's: a client
    // polling `seq > cursor` reads the swap as new lines, never misses it.
    for (const seq of after.segments.map((s) => s.seq)) {
      expect(seq).toBeGreaterThan(Math.max(...beforeSeqs));
    }
    // Sealed through the store's one path: whatever key the live rows went in
    // under ('plain' on a dev box), the swapped rows carry it too, and the
    // blind index answers for the new words exactly as it would for live ones.
    const keys = await sql<{ key_id: string | null }[]>`
      select distinct key_id from transcript_segments where meeting_id = 'm_swap'`;
    expect(keys).toEqual([liveKey]);
    expect(await transcriptHits("Full pass one")).toBe(1);
  });

  it("drops the redacted words' new incarnation, keeps the rest, and keeps the tombstones", async () => {
    await db.upsertMeeting(meeting("m_redact"));
    await db.appendTranscriptSegment("bot_m_redact", { id: "s1", t: 0, tEnd: 5, speaker: "Ana", text: "Secret remark" });
    await db.appendTranscriptSegment("bot_m_redact", { id: "s2", t: 10, tEnd: 15, speaker: "Ben", text: "Keep me" });
    await db.appendTranscriptSegment("bot_m_redact", { id: "s3", t: 30, speaker: "Ana", text: "Untimed line" });

    expect(await db.deleteTranscriptSegments("m_redact", ["s1", "s3"])).toBe(2);
    // The removal recorded the spans the pass must honour: the measured one,
    // and the untimed one whose end rides on the live chunk estimate.
    expect(await redactionsOf("m_redact")).toEqual([
      { seg_id: "s1", t: 0, t_end: 5 },
      { seg_id: "s3", t: 30, t_end: null },
    ]);

    const kept = await db.swapTranscriptSegments("m_redact", [
      { id: "r0", t: 1, tEnd: 4, speaker: "Ana", text: "Secret remark, again" }, // inside [0, 5): dropped
      { id: "r1", t: 10, tEnd: 15, speaker: "Ben", text: "Keep me, again" },
      { id: "r2", t: 29, tEnd: 33, speaker: "Ana", text: "Untimed, again" }, // inside [30, 30 + TRANSCRIPT_CHUNK_SEC): dropped
      { id: "r3", t: 46, tEnd: 50, speaker: "Ana", text: "Fresh words" }, // inside the untimed span too: the chunk cadence is 29 s
    ]);
    expect(kept).toBe(1);

    const after = await db.listTranscriptAfter("m_redact", 0);
    expect(after.segments.map((s) => s.id)).toEqual(["r1"]);
    expect(await transcriptHits("Secret remark")).toBe(0);
    expect(await transcriptHits("Fresh words")).toBe(0);
    // The tombstones stay: the bot's at-least-once redelivery of the old ids
    // must still be refused after the pass.
    expect((await redactionsOf("m_redact")).map((r) => r.seg_id)).toEqual(["s1", "s3"]);
    await db.appendTranscriptSegment("bot_m_redact", { id: "s1", t: 0, tEnd: 5, speaker: "Ana", text: "Secret remark" });
    expect((await db.listTranscriptAfter("m_redact", 0)).segments.map((s) => s.id)).toEqual(["r1"]);
  });

  it("leaves the live transcript standing when the swap itself fails", async () => {
    await seedLive("m_fail", "Survivor line");
    const before = await db.listTranscriptAfter("m_fail", 0);
    expect(before.segments.map((s) => s.id)).toEqual(["s1", "s2"]);

    // A duplicate seg_id inside the new generation trips the unique key
    // mid-transaction: every insert and the delete before it roll back.
    await expect(
      db.swapTranscriptSegments("m_fail", [
        { id: "r0", t: 0, tEnd: 6, speaker: "Ana", text: "Doomed generation" },
        { id: "r0", t: 10, tEnd: 16, speaker: "Ben", text: "Doomed generation two" },
      ]),
    ).rejects.toThrow();

    const after = await db.listTranscriptAfter("m_fail", 0);
    expect(after.segments.map((s) => ({ id: s.id, text: s.text }))).toEqual([
      { id: "s1", text: "Survivor line" },
      { id: "s2", text: "Live second line" },
    ]);
    expect(await transcriptHits("Doomed generation")).toBe(0);
  });

  it("answers 0 for a meeting that is gone", async () => {
    expect(await db.swapTranscriptSegments("m_missing", [{ id: "r0", t: 0, speaker: "Ana", text: "Nowhere" }])).toBe(0);
  });
});

describe("listPendingRetranscribeIds", () => {
  it("finds queued and running passes, never failed, done, or unstamped meetings", async () => {
    await db.upsertMeeting(meeting("m_rq", { retranscribe: { state: "queued", updatedAt: "2026-11-14T10:00:00.000Z" } }));
    await db.upsertMeeting(meeting("m_rr", { retranscribe: { state: "running", updatedAt: "2026-11-14T10:00:00.000Z" } }));
    await db.upsertMeeting(
      meeting("m_rf", { retranscribe: { state: "failed", error: "busy", updatedAt: "2026-11-14T10:00:00.000Z" } }),
    );
    await db.upsertMeeting(
      meeting("m_rd", { retranscribe: { state: "done", updatedAt: "2026-11-14T10:00:00.000Z" } }),
    );
    await db.upsertMeeting(meeting("m_rn"));

    const ids = await db.listPendingRetranscribeIds();
    expect(ids).toEqual(expect.arrayContaining(["m_rq", "m_rr"]));
    expect(ids).not.toEqual(expect.arrayContaining(["m_rf", "m_rd", "m_rn"]));
  });
});
