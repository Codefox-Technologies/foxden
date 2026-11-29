import { afterAll, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

// "Deleted" has to mean the words are gone from the database, not just from
// the app: from every row of every table and from every search index. (The
// bytes on disk are Postgres' business — deletes trigger a best-effort VACUUM,
// lib/db.ts reclaimDeleted — and are not asserted here.)

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const db = await import("./db");
const { transcriptIndexTermSets } = await import("./transcript-crypto");
const { deletedJoinSlot } = await import("./sync-plan");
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

/** Rows, across every table in the schema, whose text form contains `term`. */
async function rowsMentioning(term: string): Promise<string[]> {
  const tables = await sql<{ table_name: string }[]>`
    select table_name from information_schema.tables
     where table_schema = current_schema() and table_type = 'BASE TABLE'`;
  const out: string[] = [];
  for (const { table_name } of tables) {
    const [row] = await sql<{ n: number }[]>`
      select count(*) as n from ${sql(table_name)} r where r::text ilike ${`%${term}%`}`;
    if (row.n > 0) out.push(table_name);
  }
  return out;
}

/** Meetings and chat messages the full-text search would match on `term`. */
async function textHits(term: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    select (select count(*) from meetings where search_tsv @@ arctic_search_query(${term}))
         + (select count(*) from meeting_chat_messages where search_tsv @@ arctic_search_query(${term})) as n`;
  return row.n;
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

async function seed(id: string, secret: string) {
  await db.upsertMeeting(
    meeting(id, { enhancedNotes: `## Notes\n- ${secret} notes`, title: `${secret} title` }),
  );
  await db.appendTranscriptSegment(`bot_${id}`, { id: "s1", t: 0, speaker: "Ana", text: `${secret} spoken` });
  await db.appendTranscriptSegment(`bot_${id}`, { id: "s2", t: 5, speaker: "Ana", text: "Harmless line" });
  await db.appendChatMessage(`bot_${id}`, { id: "c1", sender: "Ana", text: `${secret} typed` });
}

describe("deleteMeeting", () => {
  it("leaves none of the meeting's words in any table or search index", async () => {
    await seed("m_gone", "Zanzibarite");
    expect(await rowsMentioning("Zanzibarite")).toEqual(expect.arrayContaining(["meetings", "meeting_chat_messages"]));
    expect(await textHits("Zanzibarite")).toBe(2);
    expect(await transcriptHits("Zanzibarite")).toBe(1);

    await db.deleteMeeting("m_gone", "org_1");

    expect(await db.getMeetingById("m_gone")).toBeNull();
    expect(await textHits("Zanzibarite")).toBe(0);
    expect(await transcriptHits("Zanzibarite")).toBe(0);
    const [left] = await sql<{ n: number }[]>`select count(*) as n from transcript_segments where meeting_id = 'm_gone'`;
    expect(left.n).toBe(0);
    expect(await rowsMentioning("Zanzibarite")).toEqual([]);
  });
});

describe("deleteMeeting on a calendar meeting", () => {
  const eventId = "evt_7q2";
  const calendarEventId = `${eventId}:2026-09-10T10:00:00.000Z`;

  /** Event ids tombstoned for `owner` in org_1. */
  async function deletedFor(owner: string): Promise<string[]> {
    return (await db.listDeletedCalendarEvents("org_1"))
      .filter((t) => t.ownerUserId === owner)
      .map((t) => t.eventId)
      .sort();
  }

  it("leaves a tombstone of ids, its start and a hash, which the sync reads back", async () => {
    await db.upsertMeeting(
      meeting("m_cal", { calendarEventId, title: "Wallabyscheme review", meetingUrl: "https://meet.google.com/wal-laby-xyz" }),
    );
    await db.deleteMeeting("m_cal", "org_1");

    expect(await db.getMeetingById("m_cal")).toBeNull();
    expect(await db.listDeletedCalendarEvents("org_1")).toEqual([
      {
        ownerUserId: "u_1",
        eventId,
        startedAt: "2026-09-10T10:00:00.000Z",
        finished: true,
        joinSlotHash: deletedJoinSlot("org_1", "https://meet.google.com/wal-laby-xyz", "2026-09-10T10:00:00.000Z"),
      },
    ]);
    expect(await db.listDeletedCalendarEvents("org_other")).toEqual([]);
    expect(await rowsMentioning("Wallabyscheme")).toEqual([]);
    expect(await rowsMentioning("wal-laby-xyz")).toEqual([]);
  });

  it("records a meeting deleted before it happened as not finished", async () => {
    await db.upsertMeeting(
      meeting("m_ahead", { createdBy: "u_5", status: "upcoming", botId: null, calendarEventId: "evt_ahead:2026-09-10T10:00:00.000Z" }),
    );
    await db.deleteMeeting("m_ahead", "org_1");
    const [t] = (await db.listDeletedCalendarEvents("org_1")).filter((r) => r.ownerUserId === "u_5");
    expect(t).toMatchObject({ eventId: "evt_ahead", finished: false });
  });

  it("keeps a not-finished tombstone when a finished row of the same event is deleted after it", async () => {
    // Tuesday's shell and the row rule 6 made for Wednesday: Wednesday deleted
    // first ("no bot"), then Tuesday. The "no bot" has to survive Tuesday's delete.
    await db.upsertMeeting(
      meeting("m_tue", { createdBy: "u_6", status: "not_recorded", calendarEventId: "evt_two:2026-09-10T10:00:00.000Z" }),
    );
    await db.upsertMeeting(
      meeting("m_wed", {
        createdBy: "u_6",
        status: "upcoming",
        botId: null,
        startedAt: "2026-09-11T10:00:00.000Z",
        calendarEventId: "evt_two:2026-09-11T10:00:00.000Z",
      }),
    );
    await db.deleteMeeting("m_wed", "org_1");
    await db.deleteMeeting("m_tue", "org_1");
    const mine = (await db.listDeletedCalendarEvents("org_1")).filter((r) => r.ownerUserId === "u_6");
    expect(mine).toMatchObject([{ eventId: "evt_two", finished: false, startedAt: "2026-09-11T10:00:00.000Z" }]);
  });

  it("leaves none for a meeting with no calendar event, or in another org", async () => {
    await db.upsertMeeting(meeting("m_adhoc", { createdBy: "u_3" }));
    await db.deleteMeeting("m_adhoc", "org_1");
    await db.upsertMeeting(meeting("m_cal_b", { createdBy: "u_3", calendarEventId: "evt_b:2026-09-10T10:00:00.000Z" }));
    await db.deleteMeeting("m_cal_b", "org_other");

    expect(await db.getMeetingById("m_cal_b")).not.toBeNull();
    expect(await deletedFor("u_3")).toEqual([]);
  });

  it("prunes tombstones older than 120 days on the next delete", async () => {
    await sql`
      insert into deleted_calendar_events
        (owner_user_id, event_id, org_id, started_at, finished, join_slot_hash, deleted_at)
      values ('u_4', 'evt_old', 'org_1', '2025-12-01T00:00:00.000Z', true, 'h1', '2026-01-01T00:00:00.000Z'),
             ('u_4', 'evt_recent', 'org_1', '2026-06-01T00:00:00.000Z', true, 'h2',
              ${new Date(Date.now() - 100 * 86_400_000).toISOString()})`;
    await db.upsertMeeting(meeting("m_prune", { createdBy: "u_4", calendarEventId: "evt_new:2026-09-10T10:00:00.000Z" }));
    await db.deleteMeeting("m_prune", "org_1");

    expect(await deletedFor("u_4")).toEqual(["evt_new", "evt_recent"]);
  });
});

describe("deleteTranscriptSegments", () => {
  it("removes only the named segments of that meeting, and their text and index entries", async () => {
    await seed("m_a", "Quokkaphrase");
    await seed("m_b", "Otherphrase");

    // A segment id from another meeting is out of reach through this one.
    expect(await db.deleteTranscriptSegments("m_a", ["nope"])).toBe(0);
    expect(await db.deleteTranscriptSegments("m_a", ["s1"])).toBe(1);

    const a = await db.getMeetingById("m_a");
    expect(a?.transcript.map((s) => s.id)).toEqual(["s2"]);
    const b = await db.getMeetingById("m_b");
    expect(b?.transcript.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(await transcriptHits("Quokkaphrase spoken")).toBe(0);
    expect(await transcriptHits("Otherphrase spoken")).toBe(1);
    // The redaction tombstone holds ids only, never text.
    const [tomb] = await sql<{ seg_id: string }[]>`select seg_id from transcript_redactions where meeting_id = 'm_a'`;
    expect(tomb).toEqual({ seg_id: "s1" });
    expect(await rowsMentioning("Quokkaphrase spoken")).toEqual([]);
  });

  it("keeps a removed line removed when the bot redelivers it", async () => {
    await db.appendTranscriptSegment("bot_m_a", { id: "s1", t: 0, speaker: "Ana", text: "Quokkaphrase spoken" });
    const a = await db.getMeetingById("m_a");
    expect(a?.transcript.map((s) => s.id)).toEqual(["s2"]);
    // A brand-new segment still lands.
    await db.appendTranscriptSegment("bot_m_a", { id: "s3", t: 9, speaker: "Ben", text: "New line" });
    expect((await db.getMeetingById("m_a"))?.transcript.map((s) => s.id)).toEqual(["s2", "s3"]);
  });
});

describe("listMeetingBotRefs", () => {
  it("names each meeting's bot and every recording it lists, with the bot that wrote it", async () => {
    await db.upsertMeeting(
      meeting("m_rec", {
        botId: "bot_after",
        botOrigin: "http://bot-service-2:8787",
        recordings: [
          { id: "r_old", startedAt: "", durationSec: 1, sizeBytes: 1 },
          { id: "r_new", startedAt: "", durationSec: 1, sizeBytes: 1, botId: "bot_before", botOrigin: "http://bot-service-3:8787" },
        ],
      }),
    );
    const refs = await db.listMeetingBotRefs();
    expect(refs?.botIds.has("bot_after")).toBe(true);
    expect(refs?.botIds.has("bot_before")).toBe(true);
    expect(refs?.recordingIds.has("r_old")).toBe(true);
    expect(refs?.origins).toEqual(expect.arrayContaining(["http://bot-service-2:8787", "http://bot-service-3:8787"]));
  });
});
