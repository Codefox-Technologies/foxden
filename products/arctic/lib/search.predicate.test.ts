import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionCtx } from "./auth";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

// `lib/search.ts` opens with `import "server-only"`. Stub the guard so vitest
// can load the module — same pattern as lib/search.test.ts.
vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("./db");
const { createSearchExecutor } = await import("./search");
await applySchema();
const db = getDb()!;
afterAll(() => testDb.drop());

/**
 * The visibility predicate in lib/search.ts is written out FIVE times by hand
 * — `searchMeetings`, `listPeople`, and three rollups inside `getPerson`
 * (summary, topics, recentMeetings). Until this file there was no test of any
 * of them: a typo in one copy would silently leak another user's private
 * meeting through that one read path only.
 *
 * So every test below runs against a real Postgres database (the generated
 * tsvectors and jsonb rollups have no fake worth writing) and asserts on
 * all five paths, not just search. When the shared predicate-builder refactor
 * lands, this file is what says the five copies still agree.
 *
 * Fixture — one shared attendee across five meetings, so every people rollup
 * has something to leak if the predicate is wrong:
 *
 *   m_own_private    org_1  u_me      private
 *   m_own_org        org_1  u_me      org
 *   m_other_private  org_1  u_other   private
 *   m_other_org      org_1  u_other   org
 *   m_foreign_org    org_2  u_foreign org      (different tenant entirely)
 */

const SHARED_EMAIL = "shared@example.com";

async function seed(spec: {
  id: string;
  orgId: string;
  createdBy: string;
  visibility: "org" | "private";
  startedAt: string;
  extra?: Partial<Meeting>;
}): Promise<void> {
  // Topic is named after the meeting so a leak through the topics rollup is
  // legible in the failure message ("expected not to contain other-private").
  const topic = spec.id.replace(/^m_/, "").replace(/_/g, "-");
  const doc: Meeting = {
    id: spec.id,
    orgId: spec.orgId,
    createdBy: spec.createdBy,
    visibility: spec.visibility,
    title: `Quarterly review ${topic}`,
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: spec.startedAt,
    durationSec: 0,
    status: "done",
    participants: [],
    invitedAttendees: [
      {
        email: SHARED_EMAIL,
        displayName: "Shared Person",
        responseStatus: "accepted",
        isOrgMember: true,
      },
    ],
    rawNotes: "",
    enhancedNotes: null,
    summary: { tldr: "", decisions: [], actionItems: [], topics: [topic] },
    transcript: [],
    ...spec.extra,
  };
  await db`
    insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, data)
    values (${spec.id}, null, 'done', ${spec.startedAt}, ${spec.orgId}, ${spec.createdBy}, ${spec.visibility},
            ${db.json(doc as never)})`;
}

await seed({
  id: "m_own_private",
  orgId: "org_1",
  createdBy: "u_me",
  visibility: "private",
  startedAt: "2026-07-20T10:00:00.000Z",
});
await seed({
  id: "m_own_org",
  orgId: "org_1",
  createdBy: "u_me",
  visibility: "org",
  startedAt: "2026-07-21T10:00:00.000Z",
});
await seed({
  id: "m_other_private",
  orgId: "org_1",
  createdBy: "u_other",
  visibility: "private",
  startedAt: "2026-07-22T10:00:00.000Z",
});
await seed({
  id: "m_other_org",
  orgId: "org_1",
  createdBy: "u_other",
  visibility: "org",
  startedAt: "2026-07-23T10:00:00.000Z",
});
await seed({
  id: "m_foreign_org",
  orgId: "org_2",
  createdBy: "u_foreign",
  visibility: "org",
  startedAt: "2026-07-24T10:00:00.000Z",
});

// Their own org, so the visibility cases above keep their five meetings.
const importDoc = (kind: "upload" | "recording" | "drive" | "link"): Partial<Meeting> => ({
  source: "import",
  import: { kind, state: "done", name: kind, requestedAt: "2026-07-25T00:00:00Z", updatedAt: "2026-07-25T00:00:00Z" },
});
for (const [id, extra] of [
  ["m_src_notetaker", { source: "calendar" }],
  ["m_src_legacy", {}],
  ["m_src_upload", importDoc("upload")],
  ["m_src_recording", importDoc("recording")],
  ["m_src_drive", importDoc("drive")],
  ["m_src_link", importDoc("link")],
] as const) {
  await seed({ id, orgId: "org_src", createdBy: "u_src", visibility: "org", startedAt: "2026-07-25T10:00:00.000Z", extra });
}

const exec = createSearchExecutor(db);

function ctx(userId: string, orgId = "org_1"): SessionCtx {
  return { userId, orgId, role: "member", email: `${userId}@example.com` };
}

const ME = ctx("u_me");
const OTHER = ctx("u_other");
const STRANGER = ctx("u_stranger"); // in org_1, owns nothing

async function searchIds(
  viewer: SessionCtx,
  filters: Parameters<typeof exec.searchMeetings>[1] = {}
): Promise<string[]> {
  const { results } = await exec.searchMeetings(viewer, filters);
  return results.map((r) => r.meeting.id).sort();
}

describe("search.ts visibility predicate — all five read paths", () => {
  it("never returns another user's private meeting from searchMeetings", async () => {
    expect(await searchIds(STRANGER)).toEqual(["m_other_org", "m_own_org"]);
  });

  it("never returns another user's private meeting from a full-text searchMeetings", async () => {
    // The full-text branch adds a match clause; assert the tenancy AND survives it.
    expect(await searchIds(STRANGER, { q: "quarterly" })).toEqual([
      "m_other_org",
      "m_own_org",
    ]);
  });

  it("never counts private meetings in the listPeople rollup", async () => {
    const { people } = await exec.listPeople(STRANGER, {});
    const person = people.find((p) => p.email === SHARED_EMAIL);
    // Two org-visible meetings in org_1 — not the two private ones, not the
    // foreign-org one.
    expect(person?.meetingCount).toBe(2);
  });

  it("never counts private meetings in the getPerson summary rollup", async () => {
    const person = await exec.getPerson(STRANGER, SHARED_EMAIL);
    expect(person?.meetingCount).toBe(2);
  });

  it("never surfaces a private meeting's topics in the getPerson topics rollup", async () => {
    const person = await exec.getPerson(STRANGER, SHARED_EMAIL);
    expect(person?.topics.sort()).toEqual(["other-org", "own-org"]);
  });

  it("never lists a private meeting in getPerson recentMeetings", async () => {
    const person = await exec.getPerson(STRANGER, SHARED_EMAIL);
    expect(person?.recentMeetings.map((m) => m.id).sort()).toEqual([
      "m_other_org",
      "m_own_org",
    ]);
  });

  it("shows an owner their own private meeting on every path", async () => {
    expect(await searchIds(ME)).toEqual([
      "m_other_org",
      "m_own_org",
      "m_own_private",
    ]);
    const person = await exec.getPerson(ME, SHARED_EMAIL);
    expect(person?.meetingCount).toBe(3);
    expect(person?.topics.sort()).toEqual(["other-org", "own-org", "own-private"]);
    expect(person?.recentMeetings.map((m) => m.id).sort()).toEqual([
      "m_other_org",
      "m_own_org",
      "m_own_private",
    ]);
    const { people } = await exec.listPeople(ME, {});
    expect(people.find((p) => p.email === SHARED_EMAIL)?.meetingCount).toBe(3);
  });

  it("never crosses the org boundary on any path", async () => {
    const foreign = ctx("u_foreign", "org_2");
    expect(await searchIds(foreign)).toEqual(["m_foreign_org"]);
    expect(await searchIds(ME)).not.toContain("m_foreign_org");
    const person = await exec.getPerson(ME, SHARED_EMAIL);
    expect(person?.recentMeetings.map((m) => m.id)).not.toContain("m_foreign_org");
  });
});

describe("searchMeetings scope filter", () => {
  it("scope=mine returns the user's own ORG-visible meetings too, not only private ones", async () => {
    // The bug this replaces: the "Only mine" chip mapped to
    // visibility:'private', which hid every org meeting the user dispatched.
    const ids = await searchIds(ME, { scope: "mine" });
    expect(ids).toEqual(["m_own_org", "m_own_private"]);
  });

  it("scope=org includes other people's org meetings and excludes the user's own private ones", async () => {
    expect(await searchIds(ME, { scope: "org" })).toEqual([
      "m_other_org",
      "m_own_org",
    ]);
  });

  it("scope never widens — no scope value reveals another user's private meeting", async () => {
    for (const scope of ["mine", "org", undefined] as const) {
      expect(await searchIds(STRANGER, { scope })).not.toContain("m_other_private");
      expect(await searchIds(STRANGER, { scope })).not.toContain("m_own_private");
      expect(await searchIds(OTHER, { scope })).not.toContain("m_own_private");
    }
  });

  it("scope=mine returns nothing for a user who created nothing", async () => {
    expect(await searchIds(STRANGER, { scope: "mine" })).toEqual([]);
  });

  it("ignores an unrecognised scope instead of throwing", async () => {
    // The route's parseScope drops unknown values before they reach here; if
    // one ever slips through it must behave as "no filter", not blow up a 500.
    const ids = await searchIds(ME, {
      scope: "bogus" as unknown as "mine",
    });
    expect(ids).toEqual(["m_other_org", "m_own_org", "m_own_private"]);
  });

  it("composes with the other filters rather than replacing them", async () => {
    const ids = await searchIds(ME, { scope: "mine", visibility: "private" });
    expect(ids).toEqual(["m_own_private"]);
  });
});

describe("searchMeetings chat-message matches (#502)", () => {
  const chatInsert = (meetingId: string, msgId: string, sender: string, text: string) => db`
    insert into meeting_chat_messages (meeting_id, msg_id, t, at, sender, text)
    values (${meetingId}, ${msgId}, 0, null, ${sender}, ${text})`;
  beforeAll(async () => {
    await chatInsert("m_own_org", "c_org", "Alice", "flamingo prototype: https://example.com/flamingo");
    await chatInsert("m_other_private", "c_priv", "Bob", "the flamingo budget is secret");
  });

  it("finds a meeting by a term that appears only in its chat", async () => {
    expect(await searchIds(STRANGER, { q: "flamingo" })).toEqual(["m_own_org"]);
  });

  it("a chat hit never overrides the visibility predicate", async () => {
    // m_other_private's chat matches too — the tenancy AND must still hide it
    // from everyone but its owner.
    expect(await searchIds(OTHER, { q: "flamingo" })).toEqual([
      "m_other_private",
      "m_own_org",
    ]);
    expect(await searchIds(STRANGER, { q: "flamingo" })).not.toContain("m_other_private");
  });

  it("matches a chat word by its prefix, still under the visibility predicate", async () => {
    expect(await searchIds(STRANGER, { q: "flam" })).toEqual(["m_own_org"]);
    expect(await searchIds(OTHER, { q: "flam" })).toEqual(["m_other_private", "m_own_org"]);
  });
});

describe("searchMeetings full-text behaviour", () => {
  // Its own org, so nothing here changes what the fixture above returns.
  const VIEWER = ctx("u_ft", "org_ft");
  beforeAll(async () => {
    await seed({ id: "m_ft", orgId: "org_ft", createdBy: "u_ft", visibility: "org", startedAt: "2026-07-25T10:00:00.000Z" });
    await seed({ id: "m_ft_other", orgId: "org_ft", createdBy: "u_ft", visibility: "org", startedAt: "2026-07-26T10:00:00.000Z" });
    await db`update meetings set bot_id = 'bot_ft', data = data || '{"rawNotes": "Pricing for jane@acme.com, see (budget) notes"}'::jsonb
              where id = 'm_ft'`;
    await db`update meetings set bot_id = 'bot_ft_other' where id = 'm_ft_other'`;
    const { appendTranscriptSegment } = await import("./db");
    await appendTranscriptSegment("bot_ft", { id: "s1", t: 1, speaker: "Ann", text: "The acquisition closes Friday" });
    // One transcript-only word in both meetings, so the two hits tie at rank 0.
    await appendTranscriptSegment("bot_ft", { id: "s2", t: 2, speaker: "Ann", text: "Zeppelin launch" });
    await appendTranscriptSegment("bot_ft_other", { id: "s1", t: 1, speaker: "Ann", text: "Zeppelin launch" });
  });

  it("finds a meeting by words only its (encrypted) transcript holds, all words required", async () => {
    expect(await searchIds(VIEWER, { q: "acquisition friday" })).toEqual(["m_ft"]);
    expect(await searchIds(VIEWER, { q: "acquisition monday" })).toEqual([]);
  });

  it("ranks and highlights a meeting-text hit; a transcript-only hit ranks 0 with no snippet", async () => {
    const { results } = await exec.searchMeetings(VIEWER, { q: "budget" });
    expect(results.map((r) => r.meeting.id)).toEqual(["m_ft"]);
    expect(results[0].rank).toBeGreaterThan(0);
    expect(results[0].snippet).toContain("<mark>budget</mark>");
    const t = await exec.searchMeetings(VIEWER, { q: "acquisition" });
    expect(t.results[0]).toMatchObject({ rank: 0, snippet: null });
  });

  it("splits on punctuation: an email is searchable by its parts", async () => {
    expect(await searchIds(VIEWER, { q: "acme" })).toEqual(["m_ft"]);
    expect(await searchIds(VIEWER, { q: "jane@acme.com" })).toEqual(["m_ft"]);
  });

  it("reads operators as words, never as query syntax", async () => {
    // `|` and `!` are tsquery operators; the normalisation drops them before
    // any tsquery is built, so this is "pricing" AND "budget", not an OR/NOT.
    expect(await searchIds(VIEWER, { q: "pricing | !budget" })).toEqual(["m_ft"]);
    expect(await searchIds(VIEWER, { q: "pricing & nothere" })).toEqual([]);
    expect(await searchIds(VIEWER, { q: "'); drop table meetings; --" })).toEqual([]);
    expect(await searchIds(VIEWER, { q: " ,, " })).toEqual([]);
  });

  it("matches every word as a prefix, and highlights the whole word", async () => {
    const { results } = await exec.searchMeetings(VIEWER, { q: "pric" });
    expect(results.map((r) => r.meeting.id)).toEqual(["m_ft"]);
    expect(results[0].snippet).toContain("<mark>Pricing</mark>");
    expect(await searchIds(VIEWER, { q: "jan acm" })).toEqual(["m_ft"]);
    expect(await searchIds(VIEWER, { q: "pric budg" })).toEqual(["m_ft"]);
  });

  it("matches prefixes, never stems", async () => {
    // "price" is not a prefix of "pricing"; a stemmer would have joined them.
    expect(await searchIds(VIEWER, { q: "price" })).toEqual([]);
  });

  it("keeps the transcript arm whole-word: a keyed hash has no prefixes", async () => {
    expect(await searchIds(VIEWER, { q: "acqui" })).toEqual([]);
  });

  it("returns hits of equal rank newest first", async () => {
    // Both are transcript-only hits (rank 0); id order would put m_ft first.
    const { results } = await exec.searchMeetings(VIEWER, { q: "zeppelin" });
    expect(results.map((r) => [r.meeting.id, r.rank])).toEqual([
      ["m_ft_other", 0],
      ["m_ft", 0],
    ]);
  });

  it("pages with an opaque offset cursor", async () => {
    const first = await exec.searchMeetings(VIEWER, { limit: 1 });
    expect(first.results).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await exec.searchMeetings(VIEWER, { limit: 1, cursor: first.nextCursor! });
    expect(second.results.map((r) => r.meeting.id)).not.toEqual(first.results.map((r) => r.meeting.id));
    expect(second.nextCursor).toBeNull();
  });

  it("filters by attendee email and topic, case-insensitively", async () => {
    expect(await searchIds(VIEWER, { personEmail: "SHARED@example.com" })).toEqual(["m_ft", "m_ft_other"]);
    expect(await searchIds(VIEWER, { topic: "FT" })).toEqual(["m_ft"]);
  });
});

describe("listPeople / getPerson", () => {
  it("substring-matches display names and emails case-insensitively", async () => {
    expect((await exec.listPeople(STRANGER, { q: "SHARED per" })).people.map((p) => p.email)).toEqual([SHARED_EMAIL]);
    expect((await exec.listPeople(STRANGER, { q: "nobody" })).people).toEqual([]);
  });

  it("reads isOrgMember and the seen-at range", async () => {
    const person = await exec.getPerson(ME, SHARED_EMAIL);
    expect(person).toMatchObject({
      isOrgMember: true,
      firstSeenAt: "2026-07-20T10:00:00.000Z",
      lastSeenAt: "2026-07-23T10:00:00.000Z",
    });
  });
});

describe("search.ts source filter", () => {
  const SRC = ctx("u_src", "org_src");
  const cases: Array<[Parameters<typeof exec.searchMeetings>[1]["source"], string[]]> = [
    ["notetaker", ["m_src_legacy", "m_src_notetaker"]],
    ["imported", ["m_src_drive", "m_src_link", "m_src_recording", "m_src_upload"]],
    ["upload", ["m_src_upload"]],
    ["recording", ["m_src_recording"]],
    ["drive", ["m_src_drive"]],
    ["link", ["m_src_link"]],
  ];
  for (const [source, ids] of cases) {
    it(`source=${source} narrows to ${ids.length} meeting(s)`, async () => {
      expect(await searchIds(SRC, { source })).toEqual(ids);
    });
  }

  it("is no filter when absent", async () => {
    expect(await searchIds(SRC)).toHaveLength(6);
  });
});
