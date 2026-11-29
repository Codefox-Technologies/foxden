import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { Meeting, TranscriptSegment } from "./types";

// lib/db.ts starts with `import "server-only"` — stub the guard (same pattern
// as db.transcript.test.ts).
vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

/** Comfortably older than the 4h10m stuck threshold (STUCK_AFTER_SEC). */
const LONG_AGO = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Reconcile",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: `bot_${id}`,
    startedAt: LONG_AGO,
    durationSec: 0,
    status: "in_call",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

function seg(i: number): TranscriptSegment {
  return {
    id: `s_${i}`,
    t: i,
    speakerId: `meet:csrc:${i}`,
    speaker: `Speaker ${i}`,
    text: `Utterance ${i}.`,
  };
}

describe("markStuckMeetingsFailed — liveness, not age", () => {
  it("reconciles an old meeting that produced nothing, and nulls its botId", async () => {
    const m = meeting("m_dead");
    await db.upsertMeeting(m);

    const n = await db.markStuckMeetingsFailed();
    expect(n).toBeGreaterThanOrEqual(1);

    const after = await db.getMeetingById("m_dead");
    expect(after?.status).toBe("failed");
    // Nulled so appendTranscriptSegment (which resolves by bot_id, NOT status)
    // can no longer write underneath a row we just declared dead.
    expect(after?.botId).toBeNull();
    // The sweep names its own cause: this row is not a join failure, it is a
    // capture that stopped, and the failure report must not confuse the two.
    expect(after?.failureCode).toBe("capture_interrupted");
    expect(await sql`select failure_code from meetings where id = 'm_dead'`).toEqual([
      { failure_code: "capture_interrupted" },
    ]);
    // Nothing was captured, so the banner must not point at "saved below".
    expect(after?.failureReason).toBe(db.STUCK_REASON_EMPTY);
  });

  it("does not sweep a silent meeting while its bot may still be inside the 4h cap", async () => {
    // The 2026-10-06 regression: two bots sat alone in calls nobody joined. The
    // old 2h10m threshold declared them dead and nulled bot_id, so the failure
    // each bot reported at its own 4h cap had no row left to land on.
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const m = meeting("m_noshow", { startedAt: threeHoursAgo });
    await db.upsertMeeting(m);

    await db.markStuckMeetingsFailed();

    const after = await db.getMeetingById("m_noshow");
    expect(after?.status).toBe("in_call");
    expect(after?.botId).toBe("bot_m_noshow");
  });

  it("leaves a long-running meeting alone while segments are still arriving", async () => {
    // The regression: a 3h all-hands is 'old' by wall clock but demonstrably
    // alive. The old statement matched on age alone, so it stamped 'failed' on
    // a call whose bot was still in the room — and because bot_id survived, the
    // transcript kept growing under a banner reading "the bot couldn't join".
    const m = meeting("m_live");
    await db.upsertMeeting(m);
    await db.appendTranscriptSegment(m.botId!, seg(1));

    await db.markStuckMeetingsFailed();

    const after = await db.getMeetingById("m_live");
    expect(after?.status).toBe("in_call");
    expect(after?.botId).toBe("bot_m_live");
  });

  it("still reconciles a meeting whose last segment predates the cutoff", async () => {
    // Bot died mid-call: segments exist, but none of them are recent. This is a
    // genuinely stuck row and must still be swept — otherwise the liveness
    // guard would make any meeting that ever spoke immortal.
    const m = meeting("m_stalled");
    await db.upsertMeeting(m);
    await db.appendTranscriptSegment(m.botId!, seg(1));

    await sql`update transcript_segments set created_at = ${LONG_AGO} where meeting_id = 'm_stalled'`;

    await db.markStuckMeetingsFailed();

    const after = await db.getMeetingById("m_stalled");
    expect(after?.status).toBe("failed");
    expect(after?.botId).toBeNull();
    // The captured audio survives the sweep — the failure copy promises it.
    expect(after?.transcript).toHaveLength(1);
    expect(after?.failureReason).toBe(db.STUCK_REASON_PARTIAL);
  });
});

describe("stuck threshold tracks the bot's hard cap", () => {
  it("mirrors bot-service config.maxMeetingSec", () => {
    // The app cannot import the bot-service package, so read the constant off
    // its source. If the cap moves, this fails until BOT_MAX_MEETING_SEC follows.
    const src = readFileSync(new URL("../bot-service/src/config.ts", import.meta.url), "utf8");
    const match = /^\s*maxMeetingSec:\s*([\d\s*]+),/m.exec(src);
    if (!match) throw new Error("maxMeetingSec not found in bot-service/src/config.ts");
    const botCap = match[1].split("*").reduce((acc, n) => acc * Number(n.trim()), 1);
    expect(db.BOT_MAX_MEETING_SEC).toBe(botCap);
    expect(db.STUCK_AFTER_SEC).toBeGreaterThan(botCap);
  });
});
