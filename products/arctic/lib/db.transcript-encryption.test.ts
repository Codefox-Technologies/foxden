import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

// Transcript text at rest, end to end through lib/db.ts against a real
// database: what is stored, what the app reads back, what search finds, and
// what an existing install's plaintext rows go through on upgrade.

vi.mock("server-only", () => ({}));

const KEY_A = "transcript-key-alpha-000000000000000000000000";
const KEY_B = "transcript-key-bravo-111111111111111111111111";
const ENVS = ["AUTH_SECRET", "CALENDAR_TOKEN_KEY", "CALENDAR_TOKEN_KEY_PREVIOUS"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
const db = await import("./db");
const { createSearchExecutor } = await import("./search");
const { TranscriptKeyError, transcriptWords } = await import("./transcript-crypto");
const { transcriptProtectionState } = await import("./transcript-protection");
await db.applySchema();
const raw = db.getDb()!;

afterAll(async () => {
  await testDb.drop();
  for (const k of ENVS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

beforeEach(() => {
  for (const k of ENVS) delete process.env[k];
  process.env.AUTH_SECRET = KEY_A;
});

function meeting(id: string): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    visibility: "org",
    title: "Board call",
    platform: "google_meet",
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    startedAt: "2026-09-22T10:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

/**
 * Every stored transcript column of every row, as one string: what a copy of
 * the table would show. A plaintext word must appear nowhere in it once sealed
 * — not in `text`, and not in `bi_terms`, which holds keyed hashes only.
 */
async function stored(): Promise<string> {
  const rows = await raw<{ text: string; bi_terms: string[] | null }[]>`
    select text, bi_terms from transcript_segments`;
  return rows.map((r) => `${r.text} ${(r.bi_terms ?? []).join(" ")}`).join("\n");
}

/** Insert a row as an earlier build left it: plaintext, key_id NULL, not indexed. */
async function legacyRow(meetingId: string, segId: string, t: number, text: string, keyId: string | null = null) {
  await raw`insert into transcript_segments (meeting_id, seg_id, t, speaker, text, key_id)
            values (${meetingId}, ${segId}, ${t}, 'Ana', ${text}, ${keyId})`;
}

async function found(q: string): Promise<string[]> {
  const { results } = await createSearchExecutor(raw).searchMeetings(
    { userId: "u_1", orgId: "org_1", role: "member", email: "u1@example.com" },
    { q },
  );
  return results.map((r) => r.meeting.id).sort();
}

async function sealAll() {
  let total = { sealed: 0, unreadable: 0 };
  for (;;) {
    const b = await db.sealTranscriptBatch(2); // tiny batches, so paging is exercised
    total = { sealed: total.sealed + b.sealed, unreadable: total.unreadable + b.unreadable };
    if (!b.more) return total;
  }
}

describe("new transcript lines", () => {
  it("are ciphertext at rest, plaintext through every read path, and searchable", async () => {
    await db.upsertMeeting(meeting("m_new"));
    await db.appendTranscriptSegment("bot_m_new", { id: "s1", t: 0, speaker: "Ana", text: "Xylophonic merger talk" });
    await db.appendTranscriptSegment("bot_m_new", { id: "s2", t: 4, speaker: "Ben", text: "Second line" });

    const [row] = await raw<{ text: string; key_id: string; bi_terms: string[] }[]>`
      select text, key_id, bi_terms from transcript_segments where seg_id = 's1' and meeting_id = 'm_new'`;
    expect(row.text).not.toContain("Xylophonic");
    expect(row.key_id).toMatch(/^[0-9a-f]{12}$/);
    // One hash per distinct word, and none of them spells one.
    expect(row.bi_terms).toHaveLength(transcriptWords("Xylophonic merger talk").length);
    for (const t of row.bi_terms) expect(t).toMatch(/^[0-9a-f]{16}$/);
    expect((await stored()).toLowerCase()).not.toMatch(/xylophonic|merger/);

    expect((await db.getMeetingById("m_new"))?.transcript.map((s) => s.text)).toEqual([
      "Xylophonic merger talk",
      "Second line",
    ]);
    const after = await db.listTranscriptAfter("m_new", 0);
    expect(after.segments.map((s) => s.text)).toEqual(["Xylophonic merger talk", "Second line"]);
    const window = await db.listTranscriptWindow("m_new", after.lastSeq, 10);
    expect(window.map((s) => s.text)).toEqual(["Xylophonic merger talk", "Second line"]);

    expect(await found("xylophonic")).toEqual(["m_new"]);
    expect(await found("XYLOPHONIC merger")).toEqual(["m_new"]);
    expect(await found("xylophonic absent")).toEqual([]);
  });

  it("a redelivered line is still a no-op", async () => {
    await db.appendTranscriptSegment("bot_m_new", { id: "s1", t: 0, speaker: "Ana", text: "Xylophonic merger talk" });
    expect((await db.getMeetingById("m_new"))?.transcript).toHaveLength(2);
  });
});

describe("upgrading an install whose transcripts are plaintext", () => {
  it("reads a mixed database, then seals and indexes the old rows", async () => {
    // The pre-upgrade shape: plaintext rows (key_id NULL) with no index entry,
    // as the SQLite importer or a pre-encryption build leaves them.
    await db.upsertMeeting(meeting("m_old"));
    for (let i = 0; i < 5; i++) await legacyRow("m_old", `s${i}`, i, `Quinquagenarian legacy line ${i}`);
    expect(await stored()).toContain("Quinquagenarian");

    // Mixed: old plaintext rows and new sealed rows side by side, all readable.
    await db.appendTranscriptSegment("bot_m_old", { id: "s_new", t: 9, speaker: "Ben", text: "Fresh sealed line" });
    const mixed = await db.getMeetingById("m_old");
    expect(mixed?.transcript.map((s) => s.text)).toEqual([
      ...[0, 1, 2, 3, 4].map((i) => `Quinquagenarian legacy line ${i}`),
      "Fresh sealed line",
    ]);
    // Old rows reach search only once sealed — the boot sweep's window.
    expect(await found("quinquagenarian")).toEqual([]);

    expect(await sealAll()).toEqual({ sealed: 5, unreadable: 0 });
    expect(await sealAll()).toEqual({ sealed: 0, unreadable: 0 }); // idempotent

    expect(await found("quinquagenarian")).toEqual(["m_old"]);
    expect((await db.getMeetingById("m_old"))?.transcript.map((s) => s.text)).toEqual(mixed?.transcript.map((s) => s.text));
    const [nulls] = await raw<{ n: number }[]>`select count(*) as n from transcript_segments where key_id is null`;
    expect(nulls.n).toBe(0);
    expect(await stored()).not.toContain("Quinquagenarian");
  });

  it("seals every row when the pass ends on a batch with nothing left to seal", async () => {
    // 4 rows in batches of 2: the pass ends on an empty batch.
    await db.upsertMeeting(meeting("m_even"));
    for (let i = 0; i < 4; i++) await legacyRow("m_even", `s${i}`, i, `Sesquipedalian even line ${i}`);
    expect(await sealAll()).toEqual({ sealed: 4, unreadable: 0 });
    expect(await stored()).not.toContain("Sesquipedalian");
  });

  it("indexes a row already on the current key but missing from the index, without re-sealing it", async () => {
    // What the SQLite importer produces: sealed text carried over verbatim,
    // bi_terms NULL because the old contentless index cannot be read back.
    const { sealTranscriptText } = await import("./transcript-crypto");
    await db.upsertMeeting(meeting("m_imported"));
    const sealed = sealTranscriptText("Perspicacious imported line", { meetingId: "m_imported", segId: "s0" });
    await legacyRow("m_imported", "s0", 0, sealed.text, sealed.keyId);
    expect(await found("perspicacious")).toEqual([]);

    expect(await sealAll()).toEqual({ sealed: 1, unreadable: 0 });
    const [row] = await raw<{ text: string; key_id: string; bi_terms: string[] | null }[]>`
      select text, key_id, bi_terms from transcript_segments where meeting_id = 'm_imported'`;
    expect(row).toMatchObject({ text: sealed.text, key_id: sealed.keyId });
    expect(row.bi_terms).toHaveLength(3);
    expect(await found("perspicacious imported")).toEqual(["m_imported"]);
    expect(await sealAll()).toEqual({ sealed: 0, unreadable: 0 });
  });
});

describe("the key", () => {
  it("wrong key: reads refuse, the sweep changes nothing; restoring it as PREVIOUS recovers and re-seals", async () => {
    const snapshot = () => raw`select seq, text, key_id, bi_terms from transcript_segments order by seq`;
    const before = [...(await snapshot())];

    process.env.AUTH_SECRET = KEY_B; // rotated with no PREVIOUS: the failure to guard against
    await expect(db.getMeetingById("m_new")).rejects.toThrow(TranscriptKeyError);
    const swept = await sealAll();
    expect(swept.sealed).toBe(0);
    expect(swept.unreadable).toBeGreaterThan(0);
    expect([...(await snapshot())]).toEqual(before);

    process.env.CALENDAR_TOKEN_KEY_PREVIOUS = KEY_A;
    expect((await db.getMeetingById("m_new"))?.transcript[0].text).toBe("Xylophonic merger talk");
    expect((await sealAll()).unreadable).toBe(0);

    // Every row is now on KEY_B: the previous key can go.
    delete process.env.CALENDAR_TOKEN_KEY_PREVIOUS;
    expect((await db.getMeetingById("m_new"))?.transcript[0].text).toBe("Xylophonic merger talk");
    expect((await db.getMeetingById("m_old"))?.transcript).toHaveLength(6);
    expect(await found("xylophonic")).toEqual(["m_new"]);
    expect(await found("quinquagenarian")).toEqual(["m_old"]);
  });

  it("with no key configured, lines are stored plaintext and marked so, and a later key seals them", async () => {
    delete process.env.AUTH_SECRET;
    await db.upsertMeeting(meeting("m_dev"));
    await db.appendTranscriptSegment("bot_m_dev", { id: "s1", t: 0, speaker: "Ana", text: "Zephyrine dev line" });
    const row = async () =>
      (await raw<{ text: string; key_id: string }[]>`
        select text, key_id from transcript_segments where meeting_id = 'm_dev'`)[0];
    expect(await row()).toEqual({ text: "Zephyrine dev line", key_id: "plain" });
    expect(await found("zephyrine")).toEqual(["m_dev"]);

    process.env.AUTH_SECRET = KEY_B;
    expect(await found("zephyrine")).toEqual(["m_dev"]); // unkeyed index still queried
    await sealAll();
    expect((await row()).text).not.toContain("Zephyrine");
    expect(await found("zephyrine")).toEqual(["m_dev"]);
    expect((await db.getMeetingById("m_dev"))?.transcript[0].text).toBe("Zephyrine dev line");
  });

  it("deleting a meeting removes its blind-index rows too", async () => {
    process.env.AUTH_SECRET = KEY_B;
    await db.deleteMeeting("m_dev", "org_1");
    expect(await found("zephyrine")).toEqual([]);
    const [left] = await raw<{ n: number }[]>`select count(*) as n from transcript_segments where meeting_id = 'm_dev'`;
    expect(left.n).toBe(0);
  });
});

describe("the per-meeting protection badge", () => {
  const state = async (id: string) => transcriptProtectionState((await db.getTranscriptProtection(id))!);

  it("follows the rows: none, then sealing, then encrypted; plain rows read as off", async () => {
    await db.upsertMeeting(meeting("m_badge"));
    expect(await state("m_badge")).toBe("none");

    await raw`insert into transcript_segments (meeting_id, seg_id, t, speaker, text) values ('m_badge', 'old', 0, 'Ana', 'Pre-upgrade line')`;
    await db.appendTranscriptSegment("bot_m_badge", { id: "s1", t: 1, speaker: "Ben", text: "Sealed line" });
    expect(await db.getTranscriptProtection("m_badge")).toEqual({ lines: 2, sealed: 1, pending: 1 });
    expect(await state("m_badge")).toBe("sealing");

    await sealAll();
    expect(await state("m_badge")).toBe("encrypted");

    delete process.env.AUTH_SECRET;
    await db.upsertMeeting(meeting("m_badge_dev"));
    await db.appendTranscriptSegment("bot_m_badge_dev", { id: "s1", t: 0, speaker: "Ana", text: "Dev line" });
    expect(await state("m_badge_dev")).toBe("off");
  });
});
