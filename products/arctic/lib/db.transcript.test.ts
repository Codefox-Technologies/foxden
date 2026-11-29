import { afterAll, describe, expect, it, vi } from "vitest";
import type { Meeting, TranscriptSegment } from "./types";
import { createTestDatabase } from "../tests/pg";

// lib/db.ts starts with `import "server-only"` — stub the guard.
vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

// The in-memory fallback, in the same file: lib/db.ts reads DATABASE_URL on
// every call, so the same module with the variable unset for the duration of
// one call IS the fallback. Calls run one at a time, so nothing else sees the
// gap.
type DbModule = typeof db;
const memDb = new Proxy(db, {
  get(target, key) {
    const value = target[key as keyof DbModule];
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      const url = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        return await (value as (...a: unknown[]) => unknown)(...args);
      } finally {
        process.env.DATABASE_URL = url;
      }
    };
  },
}) as DbModule;

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Transcript storage",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: `bot_${id}`,
    startedAt: "2026-07-27T10:00:00.000Z",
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
    id: `s_${String(i).padStart(4, "0")}`,
    t: i,
    speakerId: `meet:csrc:${i % 3}`,
    speaker: `Speaker ${i % 3}`,
    // Realistic utterance length — the whole point is measuring bytes.
    text: `This is utterance number ${i}, roughly the length of a real spoken sentence in a meeting.`,
  };
}

/** Byte length of the persisted JSON doc (as text) — the thing that used to explode. */
async function dataBytes(id: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`select octet_length(data::text) as n from meetings where id = ${id}`;
  return row?.n ?? 0;
}

/** Overwrite the doc's inline transcript, as a pre-child-table build wrote it. */
async function setDocTranscript(id: string, segs: TranscriptSegment[]): Promise<void> {
  await sql`update meetings set data = jsonb_set(data, '{transcript}', ${sql.json(segs as never)}) where id = ${id}`;
}

const DATA_CEILING_BYTES = 2048;

describe("transcript storage: meetings.data stays small", () => {
  it("keeps data small across many appends AND a patchMeetingByBotId write", async () => {
    const m = meeting("m_bytes");
    await db.upsertMeeting(m);
    const baseline = await dataBytes("m_bytes");
    expect(baseline).toBeGreaterThan(0);

    for (let i = 0; i < 480; i++) await db.appendTranscriptSegment(m.botId!, seg(i));

    // appendTranscriptSegment only ever writes the child table.
    const afterAppends = await dataBytes("m_bytes");
    expect(afterAppends).toBe(baseline);

    // THE REGRESSION. patchMeetingByBotId reads a HYDRATED meeting (480
    // segments, ~127 KB of them) and writes it straight back through
    // upsertMeeting. While upsertMeeting serialised `m` whole, this single
    // ordinary status webhook inflated the doc ~387x and made every subsequent
    // listMeetings strip/parse it. This assertion fails on that code.
    const patched = await db.patchMeetingByBotId(m.botId!, (cur) => ({
      ...cur,
      status: "done",
      durationSec: 1800,
    }));
    expect(patched?.status).toBe("done");

    const afterPatch = await dataBytes("m_bytes");
    expect(afterPatch).toBeLessThan(DATA_CEILING_BYTES);
    // Only the status/duration edit's worth of growth, not 480 segments'.
    expect(afterPatch).toBeLessThan(baseline + 64);
  });

  it("does not persist $.transcript into the doc at all", async () => {
    const m = meeting("m_nodoc", { transcript: [seg(1), seg(2)] });
    await db.upsertMeeting(m);
    const [row] = await sql<{ t: unknown }[]>`select data->'transcript' as t from meetings where id = 'm_nodoc'`;
    // Present but empty — `data` stays a well-formed Meeting for any reader
    // that parses it without hydrating.
    expect(row.t).toEqual([]);
    // …and the caller's own object is handed back untouched.
    expect(m.transcript).toHaveLength(2);
  });

  it("still round-trips the full transcript through getMeeting / getMeetingByBotId", async () => {
    const m = meeting("m_roundtrip");
    await db.upsertMeeting(m);
    const segs = [seg(3), seg(1), seg(2)]; // out of order on arrival
    for (const s of segs) await db.appendTranscriptSegment(m.botId!, s);

    const byId = await db.getMeeting("m_roundtrip", "org_1", "u_1");
    const byBot = await db.getMeetingByBotId(m.botId!);
    const expected = [seg(1), seg(2), seg(3)];
    expect(byId?.transcript).toEqual(expected);
    expect(byBot?.transcript).toEqual(expected);

    // A status patch must not lose it either.
    await db.patchMeetingByBotId(m.botId!, (cur) => ({ ...cur, status: "done" }));
    expect((await db.getMeeting("m_roundtrip", "org_1", "u_1"))?.transcript).toEqual(expected);
  });
});

describe("withSegments legacy merge", () => {
  it("unions a legacy doc transcript with child-table rows, losing neither half", async () => {
    const m = meeting("m_merge");
    await db.upsertMeeting(m);
    // Simulate a doc written by the OLD build (mid-recording at deploy time):
    // segments 1-2 in the doc, 3-4 arriving after into the child table.
    await setDocTranscript("m_merge", [seg(1), seg(2)]);
    for (const s of [seg(3), seg(4)]) await db.appendTranscriptSegment(m.botId!, s);

    const got = await db.getMeeting("m_merge", "org_1", "u_1");
    expect(got?.transcript).toEqual([seg(1), seg(2), seg(3), seg(4)]);
  });

  it("lets the child table win on an id collision", async () => {
    const m = meeting("m_collide");
    await db.upsertMeeting(m);
    const stale = { ...seg(1), text: "stale doc copy" };
    await setDocTranscript("m_collide", [stale]);
    await db.appendTranscriptSegment(m.botId!, seg(1));

    const got = await db.getMeeting("m_collide", "org_1", "u_1");
    expect(got?.transcript).toEqual([seg(1)]);
  });
});

describe("listTranscriptAfter / getMaxTranscriptSeq (Postgres)", () => {
  const botId = "bot_m_delta";

  async function setup() {
    await db.upsertMeeting(meeting("m_delta", { botId }));
    for (let i = 1; i <= 12; i++) await db.appendTranscriptSegment(botId, seg(100 + i));
  }

  it("afterSeq = 0 returns everything, in insertion order", async () => {
    await setup();
    const { segments, lastSeq } = await db.listTranscriptAfter("m_delta", 0);
    expect(segments).toHaveLength(12);
    expect(segments.map((s) => s.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => seg(101 + i).id)
    );
    expect(segments.map((s) => s.seq)).toEqual([...segments].map((s) => s.seq).sort((a, b) => a - b));
    expect(lastSeq).toBe(segments[segments.length - 1].seq);
    expect(lastSeq).toBe(await db.getMaxTranscriptSeq("m_delta"));
  });

  it("returns only segments strictly after the cursor", async () => {
    const all = (await db.listTranscriptAfter("m_delta", 0)).segments;
    const cursor = all[4].seq;
    const { segments, lastSeq } = await db.listTranscriptAfter("m_delta", cursor);
    expect(segments.map((s) => s.id)).toEqual(all.slice(5).map((s) => s.id));
    expect(segments.every((s) => s.seq > cursor)).toBe(true);
    expect(lastSeq).toBe(all[all.length - 1].seq);
  });

  it("respects limit and reports a lastSeq the caller can page from", async () => {
    const all = (await db.listTranscriptAfter("m_delta", 0)).segments;
    const collected: string[] = [];
    let cursor = 0;
    for (let page = 0; page < 10; page++) {
      const { segments, lastSeq } = await db.listTranscriptAfter("m_delta", cursor, 5);
      expect(segments.length).toBeLessThanOrEqual(5);
      collected.push(...segments.map((s) => s.id));
      if (!segments.length) break;
      expect(lastSeq).toBeGreaterThan(cursor);
      cursor = lastSeq;
    }
    expect(collected).toEqual(all.map((s) => s.id));
  });

  it("returns an empty page (and never rewinds the cursor) once caught up", async () => {
    const max = await db.getMaxTranscriptSeq("m_delta");
    const { segments, lastSeq } = await db.listTranscriptAfter("m_delta", max);
    expect(segments).toEqual([]);
    expect(lastSeq).toBe(max);
  });

  it("is meeting-scoped and safe on unknown ids / junk cursors", async () => {
    await db.upsertMeeting(meeting("m_other", { botId: "bot_m_other" }));
    await db.appendTranscriptSegment("bot_m_other", seg(999));
    const mine = await db.listTranscriptAfter("m_delta", 0);
    expect(mine.segments.some((s) => s.id === seg(999).id)).toBe(false);

    expect(await db.getMaxTranscriptSeq("nope")).toBe(0);
    expect((await db.listTranscriptAfter("nope", 0)).segments).toEqual([]);
    // Negative cursor reads as "from the start", not as an error.
    expect((await db.listTranscriptAfter("m_delta", -5)).segments).toHaveLength(12);
  });

  it("preserves speakerId and omits it when absent", async () => {
    await db.upsertMeeting(meeting("m_speaker", { botId: "bot_m_speaker" }));
    await db.appendTranscriptSegment("bot_m_speaker", {
      id: "with-id",
      t: 1,
      speakerId: "meet:csrc:42",
      speaker: "Alice",
      text: "With identity.",
    });
    await db.appendTranscriptSegment("bot_m_speaker", {
      id: "legacy",
      t: 2,
      speaker: "Bob",
      text: "Without identity.",
    });
    const { segments } = await db.listTranscriptAfter("m_speaker", 0);
    expect(segments.map(({ seq: _seq, ...s }) => s)).toEqual([
      { id: "with-id", t: 1, speakerId: "meet:csrc:42", speaker: "Alice", text: "With identity." },
      { id: "legacy", t: 2, speaker: "Bob", text: "Without identity." },
    ]);
  });
});

describe("appendTranscriptSegment under concurrency", () => {
  it("makes seq order match visibility order, so a polling cursor never steps over a row", async () => {
    // `seq` is taken at insert, not commit; without the per-meeting lock two
    // concurrent appends could commit out of seq order, and a client that
    // already read the higher one would skip the lower one for good. Poll
    // while 20 appends race, then check every segment was seen exactly once.
    await db.upsertMeeting(meeting("m_race", { botId: "bot_race" }));
    const seen: string[] = [];
    let cursor = 0;
    const poll = async () => {
      const { segments, lastSeq } = await db.listTranscriptAfter("m_race", cursor, 3);
      seen.push(...segments.map((s) => s.id));
      cursor = lastSeq;
    };
    let done = false;
    const appends = Promise.all(
      Array.from({ length: 20 }, (_, i) => db.appendTranscriptSegment("bot_race", seg(300 + i))),
    ).finally(() => (done = true));
    while (!done) await poll();
    await appends;
    for (let i = 0; i < 10; i++) await poll();

    expect([...seen].sort()).toEqual(Array.from({ length: 20 }, (_, i) => seg(300 + i).id).sort());
    expect(new Set(seen).size).toBe(20);
    // A redelivery of any of them is still a no-op.
    await Promise.all([db.appendTranscriptSegment("bot_race", seg(300)), db.appendTranscriptSegment("bot_race", seg(300))]);
    expect((await db.listTranscriptAfter("m_race", 0)).segments).toHaveLength(20);
  });
});

describe("listTranscriptAfter / getMaxTranscriptSeq (in-memory fallback)", () => {
  it("derives a stable monotonic seq from insertion order", async () => {
    const m = meeting("mem_delta", { botId: "bot_mem_delta" });
    await memDb.upsertMeeting(m);
    for (let i = 1; i <= 6; i++) await memDb.appendTranscriptSegment("bot_mem_delta", seg(200 + i));

    expect(await memDb.getMaxTranscriptSeq("mem_delta")).toBe(6);

    const all = await memDb.listTranscriptAfter("mem_delta", 0);
    expect(all.segments.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(all.lastSeq).toBe(6);

    const tail = await memDb.listTranscriptAfter("mem_delta", 4);
    expect(tail.segments.map((s) => s.id)).toEqual([seg(205).id, seg(206).id]);
    expect(tail.lastSeq).toBe(6);

    const page = await memDb.listTranscriptAfter("mem_delta", 0, 2);
    expect(page.segments.map((s) => s.id)).toEqual([seg(201).id, seg(202).id]);
    expect(page.lastSeq).toBe(2);

    // Caught up / unknown id / negative cursor.
    expect((await memDb.listTranscriptAfter("mem_delta", 6)).segments).toEqual([]);
    expect((await memDb.listTranscriptAfter("mem_delta", 6)).lastSeq).toBe(6);
    expect((await memDb.listTranscriptAfter("nope", 0)).segments).toEqual([]);
    expect(await memDb.getMaxTranscriptSeq("nope")).toBe(0);
    expect((await memDb.listTranscriptAfter("mem_delta", -1)).segments).toHaveLength(6);

    // Appending does not shift an already-issued seq.
    await memDb.appendTranscriptSegment("bot_mem_delta", seg(207));
    const after = await memDb.listTranscriptAfter("mem_delta", 6);
    expect(after.segments.map((s) => s.seq)).toEqual([7]);
  });
});

// ---- Authorization -----------------------------------------------------------
// The delta endpoint authorizes with canViewMeetingById INSTEAD of getMeeting,
// so this predicate is now the only thing standing between one org's viewer and
// another org's transcript. Negative cases are asserted explicitly.

describe("canViewMeetingById", () => {
  it("matches getMeeting's visibility rule on every axis", async () => {
    await db.upsertMeeting(
      meeting("m_private", { createdBy: "u_owner", visibility: "private", botId: "bot_private" })
    );
    await db.upsertMeeting(
      meeting("m_org", { createdBy: "u_owner", visibility: "org", botId: "bot_org" })
    );
    await db.upsertMeeting(
      meeting("m_foreign", {
        orgId: "org_2",
        createdBy: "u_foreign",
        visibility: "org",
        botId: "bot_foreign",
      })
    );

    // Owner sees their own private meeting.
    expect(await db.canViewMeetingById("m_private", "org_1", "u_owner")).toBe(true);
    expect(await db.getMeetingAccessById("m_private", "org_1", "u_owner")).toEqual({
      createdBy: "u_owner",
    });
    // A DIFFERENT member of the same org does not — not even an admin.
    expect(await db.canViewMeetingById("m_private", "org_1", "u_other")).toBe(false);
    expect(await db.getMeetingAccessById("m_private", "org_1", "u_other")).toBeNull();
    // Org-visible meetings are visible to any member of that org.
    expect(await db.canViewMeetingById("m_org", "org_1", "u_other")).toBe(true);
    expect(await db.getMeetingAccessById("m_org", "org_1", "u_other")).toEqual({
      createdBy: "u_owner",
    });
    expect(await db.canViewMeetingById("m_org", "org_1", "u_owner")).toBe(true);
    // Cross-org: false in every direction, even for the creator, and even for
    // an org-visible meeting.
    expect(await db.canViewMeetingById("m_org", "org_2", "u_other")).toBe(false);
    expect(await db.getMeetingAccessById("m_org", "org_2", "u_other")).toBeNull();
    expect(await db.canViewMeetingById("m_org", "org_2", "u_owner")).toBe(false);
    expect(await db.canViewMeetingById("m_foreign", "org_1", "u_other")).toBe(false);
    expect(await db.canViewMeetingById("m_foreign", "org_1", "u_foreign")).toBe(false);
    expect(await db.canViewMeetingById("m_private", "org_2", "u_owner")).toBe(false);
    // Unknown id.
    expect(await db.canViewMeetingById("m_missing", "org_1", "u_owner")).toBe(false);

    // Same verdict as getMeeting, which is the rule of record.
    for (const [id, orgId, viewer] of [
      ["m_private", "org_1", "u_owner"],
      ["m_private", "org_1", "u_other"],
      ["m_org", "org_1", "u_other"],
      ["m_foreign", "org_1", "u_other"],
      ["m_org", "org_2", "u_owner"],
      ["m_missing", "org_1", "u_owner"],
    ] as const) {
      expect([id, await db.canViewMeetingById(id, orgId, viewer)]).toEqual([
        id,
        (await db.getMeeting(id, orgId, viewer)) !== null,
      ]);
    }
  });

  it("applies the same rule on the in-memory fallback", async () => {
    await memDb.upsertMeeting(
      meeting("mem_private", { createdBy: "u_owner", visibility: "private" })
    );
    await memDb.upsertMeeting(meeting("mem_org", { createdBy: "u_owner", visibility: "org" }));
    await memDb.upsertMeeting(
      meeting("mem_foreign", { orgId: "org_2", createdBy: "u_foreign", visibility: "org" })
    );

    expect(await memDb.canViewMeetingById("mem_private", "org_1", "u_owner")).toBe(true);
    expect(await memDb.getMeetingAccessById("mem_private", "org_1", "u_owner")).toEqual({
      createdBy: "u_owner",
    });
    expect(await memDb.canViewMeetingById("mem_private", "org_1", "u_other")).toBe(false);
    expect(await memDb.getMeetingAccessById("mem_private", "org_1", "u_other")).toBeNull();
    expect(await memDb.canViewMeetingById("mem_org", "org_1", "u_other")).toBe(true);
    expect(await memDb.canViewMeetingById("mem_foreign", "org_1", "u_foreign")).toBe(false);
    expect(await memDb.canViewMeetingById("mem_org", "org_2", "u_owner")).toBe(false);
    expect(await memDb.canViewMeetingById("mem_missing", "org_1", "u_owner")).toBe(false);
  });
});

// ---- Invite-based visibility -------------------------------------------------
// A private meeting is the participants', not just the importer's: an org
// member whose email is on the invite list may view it. The email is matched
// case-insensitively; no email (internal/legacy callers) fails closed; an
// invite never crosses the org boundary.

describe("invite-based visibility — private meetings open to invited org members", () => {
  const INVITED = [
    {
      email: "Hugo@codefox.ai",
      displayName: "Hugo",
      responseStatus: "accepted" as const,
      isOrgMember: true,
    },
  ];

  it("SQL path: invited org member can view; uninvited and email-less cannot", async () => {
    await db.upsertMeeting(
      meeting("m_invited", {
        visibility: "private",
        createdBy: "u_owner",
        botId: "bot_invited",
        invitedAttendees: INVITED,
      })
    );

    expect(await db.canViewMeetingById("m_invited", "org_1", "u_other", "hugo@codefox.ai")).toBe(true);
    expect(
      await db.getMeetingAccessById("m_invited", "org_1", "u_other", "HUGO@CODEFOX.AI"),
    ).toEqual({ createdBy: "u_owner" });
    expect(await db.canViewMeetingById("m_invited", "org_1", "u_other", "mallory@codefox.ai")).toBe(false);
    expect(
      await db.getMeetingAccessById("m_invited", "org_1", "u_other", "mallory@codefox.ai"),
    ).toBeNull();
    expect(await db.canViewMeetingById("m_invited", "org_1", "u_other")).toBe(false);
    // Cross-org: an invite never bridges organizations.
    expect(await db.canViewMeetingById("m_invited", "org_2", "u_other", "hugo@codefox.ai")).toBe(false);

    // getMeeting and listMeetings agree with the predicate.
    expect((await db.getMeeting("m_invited", "org_1", "u_other", "HUGO@CODEFOX.AI"))?.id).toBe("m_invited");
    expect(await db.getMeeting("m_invited", "org_1", "u_other")).toBeNull();
    const listed = await db.listMeetings("org_1", "u_other", "hugo@codefox.ai");
    expect(listed.some((m) => m.id === "m_invited")).toBe(true);
    const unlisted = await db.listMeetings("org_1", "u_other");
    expect(unlisted.some((m) => m.id === "m_invited")).toBe(false);
  });

  it("mem path: the same rule", async () => {
    await memDb.upsertMeeting(
      meeting("m_invited_mem", {
        visibility: "private",
        createdBy: "u_owner",
        botId: "bot_invited_mem",
        invitedAttendees: INVITED,
      })
    );
    expect((await memDb.getMeeting("m_invited_mem", "org_1", "u_other", "hugo@codefox.ai"))?.id).toBe(
      "m_invited_mem"
    );
    expect(
      await memDb.getMeetingAccessById("m_invited_mem", "org_1", "u_other", "hugo@codefox.ai"),
    ).toEqual({ createdBy: "u_owner" });
    expect(await memDb.getMeeting("m_invited_mem", "org_1", "u_other")).toBeNull();
  });
});

describe("measured segment ends (t_end)", () => {
  it("round-trips tEnd through the delta read and the full read, and omits it when absent", async () => {
    await db.upsertMeeting(meeting("m_tend", { botId: "bot_m_tend" }));
    await db.appendTranscriptSegment("bot_m_tend", {
      id: "timed",
      t: 1,
      tEnd: 2.4,
      speakerId: "meet:e:device:a",
      speaker: "Alice",
      text: "Timed.",
    });
    await db.appendTranscriptSegment("bot_m_tend", {
      id: "untimed",
      t: 3,
      speaker: "Bob",
      text: "Untimed.",
    });
    const expected: TranscriptSegment[] = [
      { id: "timed", t: 1, tEnd: 2.4, speakerId: "meet:e:device:a", speaker: "Alice", text: "Timed." },
      { id: "untimed", t: 3, speaker: "Bob", text: "Untimed." },
    ];
    const { segments } = await db.listTranscriptAfter("m_tend", 0);
    expect(segments.map(({ seq: _seq, ...s }) => s)).toEqual(expected);
    expect((await db.getMeeting("m_tend", "org_1", "u_1"))?.transcript).toEqual(expected);
    expect(await db.listTranscriptWindow("m_tend", 1_000_000, 10)).toMatchObject(expected);
  });

  it("keeps tEnd in the in-memory fallback too", async () => {
    await memDb.upsertMeeting(meeting("m_tend_mem", { botId: "bot_m_tend_mem" }));
    await memDb.appendTranscriptSegment("bot_m_tend_mem", {
      id: "timed",
      t: 1,
      tEnd: 2.4,
      speaker: "Alice",
      text: "Timed.",
    });
    const { segments } = await memDb.listTranscriptAfter("m_tend_mem", 0);
    expect(segments[0]).toMatchObject({ id: "timed", t: 1, tEnd: 2.4 });
  });
});

describe("transcript source (Meet captions)", () => {
  it("round-trips the flag through the delta, full and window reads, and omits it when absent", async () => {
    await db.upsertMeeting(meeting("m_src", { botId: "bot_m_src" }));
    await db.appendTranscriptSegment("bot_m_src", {
      id: "cap",
      t: 1,
      tEnd: 3,
      speaker: "Alice",
      text: "From captions.",
      source: "meet_captions",
    });
    await db.appendTranscriptSegment("bot_m_src", { id: "aud", t: 20, speaker: "Bob", text: "From audio.", source: "stt_mixed" });
    await db.appendTranscriptSegment("bot_m_src", { id: "own", t: 30, speaker: "Bob", text: "His own audio.", source: "stt_speaker" });
    await db.appendTranscriptSegment("bot_m_src", { id: "old", t: 40, speaker: "Bob", text: "No source." });
    const expected: TranscriptSegment[] = [
      { id: "cap", t: 1, tEnd: 3, speaker: "Alice", text: "From captions.", source: "meet_captions" },
      { id: "aud", t: 20, speaker: "Bob", text: "From audio.", source: "stt_mixed" },
      { id: "own", t: 30, speaker: "Bob", text: "His own audio.", source: "stt_speaker" },
      { id: "old", t: 40, speaker: "Bob", text: "No source." },
    ];
    const { segments } = await db.listTranscriptAfter("m_src", 0);
    expect(segments.map(({ seq: _seq, ...s }) => s)).toEqual(expected);
    expect((await db.getMeeting("m_src", "org_1", "u_1"))?.transcript).toEqual(expected);
    expect(await db.listTranscriptWindow("m_src", 1_000_000, 10)).toMatchObject(expected);
  });

  it("keeps the flag when the same line is delivered twice", async () => {
    await db.upsertMeeting(meeting("m_src_dup", { botId: "bot_m_src_dup" }));
    const seg: TranscriptSegment = { id: "cap", t: 1, speaker: "Alice", text: "Once.", source: "meet_captions" };
    await db.appendTranscriptSegment("bot_m_src_dup", seg);
    await db.appendTranscriptSegment("bot_m_src_dup", seg);
    const { segments } = await db.listTranscriptAfter("m_src_dup", 0);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ source: "meet_captions" });
  });

  it("reads a row written before the column existed as unflagged", async () => {
    await db.upsertMeeting(meeting("m_src_old", { botId: "bot_m_src_old" }));
    await db.appendTranscriptSegment("bot_m_src_old", { id: "old", t: 1, speaker: "Alice", text: "Old row." });
    const { segments } = await db.listTranscriptAfter("m_src_old", 0);
    expect(segments[0]).not.toHaveProperty("source");
  });

  it("keeps the flag in the in-memory fallback too", async () => {
    await memDb.upsertMeeting(meeting("m_src_mem", { botId: "bot_m_src_mem" }));
    await memDb.appendTranscriptSegment("bot_m_src_mem", {
      id: "cap",
      t: 1,
      speaker: "Alice",
      text: "Captions.",
      source: "meet_captions",
    });
    const { segments } = await memDb.listTranscriptAfter("m_src_mem", 0);
    expect(segments[0]).toMatchObject({ id: "cap", source: "meet_captions" });
  });
});
