import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting, MeetingVisibility } from "./types";
import { createTestDatabase } from "../tests/pg";

// "Only you" at rest: what a copy of the tables shows, what the owner reads back, what search finds, and what
// a sweep, a rotation, a wrong key and a SQL patch do to it.

vi.mock("server-only", () => ({}));

const KEY_A = "private-seal-key-alpha-00000000000000000000000";
const KEY_B = "private-seal-key-bravo-11111111111111111111111";
const KEY_C = "private-seal-key-charlie-222222222222222222222";
const ENVS = ["AUTH_SECRET", "CALENDAR_TOKEN_KEY", "CALENDAR_TOKEN_KEY_PREVIOUS"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
const db = await import("./db");
const { createSearchExecutor } = await import("./search");
const { SealedContentError } = await import("./sealed-content");
const { PRESENCE_KEY } = await import("./meeting-seal");
const { sealAllContent } = await import("./transcript-sweep");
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

const ORG = "org_1";
const OWNER = { userId: "u_owner", orgId: ORG, role: "member" as const, email: "owner@acme.test" };

function meeting(id: string, visibility: MeetingVisibility, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: ORG,
    createdBy: OWNER.userId,
    visibility,
    title: "Zanzibarite acquisition review",
    platform: "google_meet",
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    startedAt: "2026-09-22T10:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: ["Quentin Participant"],
    invitedAttendees: [{ email: "guest@other.test", displayName: "Guest", responseStatus: "accepted", isOrgMember: false }],
    sharedWith: ["sharee@acme.test"],
    rawNotes: "Remember the Wombat clause",
    enhancedNotes: "## Notes\n- Marmoset covenant agreed",
    summary: { tldr: "Okapi pricing settled", decisions: ["Ship Narwhal edition"], actionItems: [], topics: ["Pangolin"] },
    speakerNames: { spk_1: "Hortensia Speaker" },
    transcript: [],
    ...over,
  };
}

const WORDS = ["zanzibarite", "wombat", "marmoset", "okapi", "narwhal", "pangolin", "quentin", "hortensia", "spoonbill"];

/** As the text a copy of the database would show. */
async function copyOfTables(): Promise<string> {
  const a = await raw<{ t: string }[]>`select m::text as t from meetings m`;
  const b = await raw<{ t: string }[]>`select c::text as t from meeting_chat_messages c`;
  return [...a, ...b].map((r) => r.t).join("\n").toLowerCase();
}

async function find(q: string, ctx = OWNER): Promise<string[]> {
  const { results } = await createSearchExecutor(raw).searchMeetings(ctx, { q });
  return results.map((r) => r.meeting.id).sort();
}

describe("a private meeting at rest", () => {
  it("leaves none of its words in any column, search_tsv included, and reads back whole", async () => {
    await db.upsertMeeting(meeting("m_priv", "private"));
    await db.appendChatMessage("bot_m_priv", { id: "c1", sender: "Ana", text: "the Spoonbill budget" });

    const copy = await copyOfTables();
    for (const w of WORDS) expect(copy, w).not.toContain(w);
    // The clear parts are still clear: SQL depends on them.
    expect(copy).toContain("guest@other.test");
    expect(copy).toContain("sharee@acme.test");

    const [row] = await raw<{ sealed: string; sealed_key_id: string; bi_terms: string[]; tsv: string }[]>`
      select sealed, sealed_key_id, bi_terms, search_tsv::text as tsv from meetings where id = 'm_priv'`;
    expect(row.sealed.startsWith("v1:")).toBe(true);
    expect(row.sealed_key_id).toMatch(/^[0-9a-f]{12}$/);
    for (const t of row.bi_terms) expect(t).toMatch(/^[0-9a-f]{16}$/);
    expect(row.tsv).not.toMatch(/zanzibarite|okapi|wombat/);

    const got = (await db.getMeeting("m_priv", ORG, OWNER.userId, OWNER.email))!;
    expect(got.title).toBe("Zanzibarite acquisition review");
    expect(got.rawNotes).toBe("Remember the Wombat clause");
    expect(got.enhancedNotes).toContain("Marmoset");
    expect(got.summary?.tldr).toBe("Okapi pricing settled");
    expect(got.participants).toEqual(["Quentin Participant"]);
    expect(got.speakerNames).toEqual({ spk_1: "Hortensia Speaker" });
    expect(got.chatMessages?.[0]?.text).toBe("the Spoonbill budget");
    expect((got as unknown as Record<string, unknown>)[PRESENCE_KEY]).toBeUndefined();
    expect(got.invitedAttendees).toHaveLength(1);
  });

  it("the owner lists and finds it by whole words of its title, notes, summary and chat; a stranger does not", async () => {
    const listed = await db.listMeetings(ORG, OWNER.userId, OWNER.email);
    const one = listed.find((m) => m.id === "m_priv")!;
    expect(one.title).toBe("Zanzibarite acquisition review");
    expect(one.enhancedNotes).toBeNull(); // The list strips the heavy field, sealed or not.

    for (const q of ["zanzibarite", "ACQUISITION review", "wombat", "marmoset", "okapi", "spoonbill"]) {
      expect(await find(q), q).toEqual(["m_priv"]);
    }
    expect(await find("zanzibarite absentword")).toEqual([]);
    const stranger = { ...OWNER, userId: "u_x", email: "x@acme.test" };
    expect(await find("zanzibarite", stranger)).toEqual([]);
    expect(await find("spoonbill", stranger)).toEqual([]);
  });

  it("the SQL readers still work: written-up flags, title match, ended event", async () => {
    const [flags] = await raw<{ s: boolean; n: boolean }[]>`
      select ${db.hasSummarySql(raw)} as s, ${db.hasNotesSql(raw)} as n from meetings where id = 'm_priv'`;
    expect(flags).toEqual({ s: true, n: true });
    const [title] = await raw<{ id: string; title: string | null; sealed: string; sealed_key_id: string }[]>`
      select id, data->>'title' as title, sealed, sealed_key_id from meetings where id = 'm_priv'`;
    expect(title.title).toBeNull();
    expect(db.openTitle(title)).toBe("Zanzibarite acquisition review");
    expect(PRESENCE_KEY).toBe("sealedHas"); // Spelled out in SQL (db.ts hasSummarySql).
  });

  it("goes to the org and back without losing or leaking anything", async () => {
    const m = (await db.getMeetingById("m_priv"))!;
    await db.upsertMeeting({ ...m, visibility: "org" });
    const [open] = await raw<{ sealed: string | null; bi_terms: string[] | null; data: Record<string, unknown> }[]>`
      select sealed, bi_terms, data from meetings where id = 'm_priv'`;
    expect(open.sealed).toBeNull();
    expect(open.bi_terms).toBeNull();
    expect(open.data.title).toBe("Zanzibarite acquisition review");
    expect(open.data[PRESENCE_KEY]).toBeUndefined();
    expect((await copyOfTables()).includes("zanzibarite")).toBe(true);
    expect((await db.getMeetingById("m_priv"))?.rawNotes).toBe("Remember the Wombat clause");
    expect(await find("zanzibarite", { ...OWNER, userId: "u_x", email: "x@acme.test" })).toEqual(["m_priv"]);

    await db.upsertMeeting({ ...(await db.getMeetingById("m_priv"))!, visibility: "private" });
    for (const w of WORDS.slice(0, 6)) expect(await copyOfTables(), w).not.toContain(w);
    expect((await db.getMeetingById("m_priv"))?.summary?.tldr).toBe("Okapi pricing settled");
  });
});

describe("chat is sealed for every meeting", () => {
  it("seals an org meeting's chat, leaves no tsvector behind, and finds it by whole word", async () => {
    await db.upsertMeeting(meeting("m_org", "org", { title: "Weekly sync" }));
    await db.appendChatMessage("bot_m_org", { id: "c_x", sender: "Ana", text: "Quokka link https://example.com/x" });
    const [row] = await raw<{ text: string; key_id: string; bi_terms: string[]; search_tsv: string | null }[]>`
      select text, key_id, bi_terms, search_tsv::text from meeting_chat_messages where meeting_id = 'm_org'`;
    expect(row.text).not.toContain("Quokka");
    expect(row.key_id).toMatch(/^[0-9a-f]{12}$/);
    expect(row.search_tsv).toBeNull();
    expect((await db.getMeetingById("m_org"))?.chatMessages?.[0]?.text).toBe("Quokka link https://example.com/x");
    expect(await find("quokka")).toEqual(["m_org"]);
    // Redelivery is a no-op, and the same message does not decrypt under another meeting's id.
    await db.appendChatMessage("bot_m_org", { id: "c_x", sender: "Ana", text: "Quokka link https://example.com/x" });
    expect((await db.getMeetingById("m_org"))?.chatMessages).toHaveLength(1);
    await raw`update meeting_chat_messages set meeting_id = 'm_priv' where meeting_id = 'm_org'`;
    await expect(db.getMeetingById("m_priv")).rejects.toBeInstanceOf(SealedContentError);
    await raw`update meeting_chat_messages set meeting_id = 'm_org' where meeting_id = 'm_priv' and msg_id = 'c_x'`;
  });
});

describe("the sweep", () => {
  it("seals pre-existing plaintext private meetings and chat rows, and leaves public ones alone", async () => {
    // As the SQLite import or an older build leaves them: clear.
    for (const [id, vis] of [["m_old_priv", "private"], ["m_old_org", "org"]] as const) {
      const m = meeting(id, vis, { title: "Legacy Capybara plan" });
      await raw`insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, data)
                values (${id}, ${m.botId}, 'done', ${m.startedAt}, ${ORG}, ${OWNER.userId}, ${vis}, ${raw.json(m as never)})`;
      await raw`insert into meeting_chat_messages (meeting_id, msg_id, text) values (${id}, 'c1', 'legacy Axolotl chat')`;
    }
    expect(await copyOfTables()).toContain("capybara");

    const r = await sealAllContent();
    expect(r.unreadable).toBe(0);
    expect(r.sealed).toBeGreaterThanOrEqual(3);

    const copy = await copyOfTables();
    expect(copy).not.toContain("axolotl");
    const [priv] = await raw`select sealed, data from meetings where id = 'm_old_priv'`;
    expect(priv.sealed).not.toBeNull();
    expect(JSON.stringify(priv.data).toLowerCase()).not.toContain("capybara");
    const [pub] = await raw`select sealed, data from meetings where id = 'm_old_org'`;
    expect(pub.sealed).toBeNull();
    expect(pub.data.title).toBe("Legacy Capybara plan");
    expect((await db.getMeetingById("m_old_priv"))?.title).toBe("Legacy Capybara plan");
    expect(await find("capybara", { ...OWNER, userId: "u_x", email: "x@acme.test" })).toEqual(["m_old_org"]);
    expect(await find("capybara")).toEqual(["m_old_org", "m_old_priv"]);
    expect((await sealAllContent()).sealed).toBe(0);
  });

  it("folds stale sealed columns back into a meeting that is no longer private", async () => {
    // What an older build leaves when it takes a meeting out of private: its doc has no content, and the sealed
    // columns stay.
    await raw`update meetings set visibility = 'org' where id = 'm_priv'`;
    expect((await db.getMeetingById("m_priv"))?.title).toBe("Zanzibarite acquisition review");
    await sealAllContent();
    const [row] = await raw`select sealed, sealed_key_id, bi_terms, data from meetings where id = 'm_priv'`;
    expect(row.sealed).toBeNull();
    expect(row.bi_terms).toBeNull();
    expect(row.data.title).toBe("Zanzibarite acquisition review");
    await raw`update meetings set visibility = 'private' where id = 'm_priv'`;
    await sealAllContent();
    const [back] = await raw`select sealed from meetings where id = 'm_priv'`;
    expect(back.sealed).not.toBeNull();
  });
});

describe("a build from before this change, and a SQL patch, against a sealed row", () => {
  it("an older build's upsert (no content keys in its doc) loses nothing, rolling forward", async () => {
    const before = await db.getMeetingById("m_priv");
    // An older build writes `data` back without naming the sealed columns.
    await raw`update meetings set data = data || jsonb_build_object('status', 'failed'), status = 'failed' where id = 'm_priv'`;
    const after = (await db.getMeetingById("m_priv"))!;
    expect(after.status).toBe("failed");
    expect(after.title).toBe(before!.title);
    expect(after.summary).toEqual(before!.summary);
  });

  it("a content key an older build writes in the clear is newer and wins; the sweep seals the merged result", async () => {
    await raw`update meetings set data = data || jsonb_build_object('enhancedNotes', 'Newer clear notes about Ibex') where id = 'm_priv'`;
    const read = (await db.getMeetingById("m_priv"))!;
    expect(read.enhancedNotes).toBe("Newer clear notes about Ibex");
    expect(read.title).toBe("Zanzibarite acquisition review");
    expect(await copyOfTables()).toContain("ibex");

    await sealAllContent();
    expect(await copyOfTables()).not.toContain("ibex");
    expect((await db.getMeetingById("m_priv"))?.enhancedNotes).toBe("Newer clear notes about Ibex");
    expect(await find("ibex")).toEqual(["m_priv"]);
  });

  it("a SQL patch to a content key is never shadowed by the stale copy in the blob", async () => {
    await raw`update meetings set data = jsonb_set(data, '{title}', '"Patched Lemur title"') where id = 'm_priv'`;
    expect((await db.getMeetingById("m_priv"))?.title).toBe("Patched Lemur title");
    expect(db.openTitle((await raw`select id, data->>'title' as title, sealed, sealed_key_id from meetings where id = 'm_priv'`)[0] as never)).toBe("Patched Lemur title");
    // The next app write seals what it read: the patch survives it.
    const m = (await db.getMeetingById("m_priv"))!;
    await db.upsertMeeting({ ...m, status: "done" });
    expect((await db.getMeetingById("m_priv"))?.title).toBe("Patched Lemur title");
    expect(await copyOfTables()).not.toContain("lemur");
  });

  it("the sweep never overwrites a row that changed after it read it", async () => {
    // A sweep writes only if `data` is still what it read. The row is changed from a second connection while the
    // sweep waits behind a lock.
    await raw`insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, data)
              values ('m_race', 'bot_race', 'done', '2026-09-22T10:00:00.000Z', ${ORG}, ${OWNER.userId}, 'private',
                      ${raw.json(meeting("m_race", "private", { title: "Race Gecko" }) as never)})`;
    const holder = await raw.reserve();
    await holder`begin`;
    await holder`update meetings set data = data || '{"rawNotes": "edited mid-sweep Tapir"}'::jsonb where id = 'm_race'`;
    const sweep = db.sealMeetingBatch(50);
    await new Promise((r) => setTimeout(r, 300));
    await holder`commit`;
    holder.release();
    await sweep;
    expect((await db.getMeetingById("m_race"))?.rawNotes).toBe("edited mid-sweep Tapir");
    await sealAllContent();
    expect((await db.getMeetingById("m_race"))?.rawNotes).toBe("edited mid-sweep Tapir");
    expect(await copyOfTables()).not.toContain("tapir");
  });
});

describe("keys", () => {
  it("re-seals under a new root through CALENDAR_TOKEN_KEY_PREVIOUS, and searches under either", async () => {
    const [{ sealed_key_id: before }] = await raw<{ sealed_key_id: string }[]>`select sealed_key_id from meetings where id = 'm_priv'`;
    process.env.AUTH_SECRET = KEY_B;
    process.env.CALENDAR_TOKEN_KEY_PREVIOUS = KEY_A;
    // Mid-rotation: still readable and findable under the old key.
    expect((await db.getMeetingById("m_priv"))?.rawNotes).toBe("Remember the Wombat clause");
    expect(await find("wombat")).toContain("m_priv");

    const r = await sealAllContent();
    expect(r.unreadable).toBe(0);
    const [{ sealed_key_id: after }] = await raw<{ sealed_key_id: string }[]>`select sealed_key_id from meetings where id = 'm_priv'`;
    expect(after).not.toBe(before);
    const [chat] = await raw<{ key_id: string }[]>`select key_id from meeting_chat_messages where meeting_id = 'm_priv'`;
    expect(chat.key_id).not.toBe(before);

    delete process.env.CALENDAR_TOKEN_KEY_PREVIOUS;
    expect((await db.getMeetingById("m_priv"))?.rawNotes).toBe("Remember the Wombat clause");
    expect((await db.getMeetingById("m_priv"))?.chatMessages?.[0]?.text).toBe("the Spoonbill budget");
    expect(await find("wombat")).toContain("m_priv");
    expect(await find("spoonbill")).toEqual(["m_priv"]);
  });

  it("a wrong key fails loudly, never reads wrong text and loses nothing", async () => {
    process.env.AUTH_SECRET = KEY_C; // B was current, and is not configured any more.
    await expect(db.getMeetingById("m_priv")).rejects.toBeInstanceOf(SealedContentError);
    await expect(db.getMeeting("m_priv", ORG, OWNER.userId, OWNER.email)).rejects.toThrow(/not configured/);
    // The list still comes back, with this one locked and without content.
    const locked = (await db.listMeetings(ORG, OWNER.userId, OWNER.email)).find((m) => m.id === "m_priv")!;
    expect(locked).toMatchObject({ title: "Locked meeting", rawNotes: "", summary: null, participants: [] });
    // One unreadable meeting does not keep the others' bots from going out.
    await raw`update meetings set status = 'upcoming', calendar_event_id = 'ev_locked', bot_id = null where id = 'm_priv'`;
    await db.upsertMeeting(meeting("m_due", "org", { status: "upcoming", calendarEventId: "ev_due", botId: null }));
    expect((await db.listDueUpcomingMeetings("2099-01-01T00:00:00.000Z")).map((m) => m.id)).toEqual(["m_due"]);

    // No writer turns it into blank content: an upsert of the row is refused.
    const blank = meeting("m_priv", "private", { title: "", rawNotes: "", enhancedNotes: null, summary: null, participants: [], speakerNames: undefined });
    await expect(db.upsertMeeting(blank)).rejects.toBeInstanceOf(SealedContentError);

    // The sweep counts the rows it cannot open and changes none.
    const snapshot = JSON.stringify(await raw`select id, sealed, sealed_key_id, bi_terms, data from meetings where id = 'm_priv'`);
    const chatSnapshot = JSON.stringify(await raw`select text, key_id, bi_terms from meeting_chat_messages where meeting_id = 'm_priv'`);
    const r = await sealAllContent();
    expect(r.unreadable).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(await raw`select id, sealed, sealed_key_id, bi_terms, data from meetings where id = 'm_priv'`)).toBe(snapshot);
    expect(JSON.stringify(await raw`select text, key_id, bi_terms from meeting_chat_messages where meeting_id = 'm_priv'`)).toBe(chatSnapshot);

    process.env.AUTH_SECRET = KEY_B;
    const back = (await db.getMeetingById("m_priv"))!;
    expect(back.rawNotes).toBe("Remember the Wombat clause");
    expect(back.chatMessages?.[0]?.text).toBe("the Spoonbill budget");
  });

  it("a tampered blob fails authentication", async () => {
    process.env.AUTH_SECRET = KEY_B; // The rotation above left the rows under B.
    const [{ sealed }] = await raw<{ sealed: string }[]>`select sealed from meetings where id = 'm_priv'`;
    const parts = sealed.split(":");
    parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
    await raw`update meetings set sealed = ${parts.join(":")} where id = 'm_priv'`;
    await expect(db.getMeetingById("m_priv")).rejects.toBeInstanceOf(SealedContentError);
    await raw`update meetings set sealed = ${sealed} where id = 'm_priv'`;
    expect((await db.getMeetingById("m_priv"))?.title).toBe("Patched Lemur title");
  });

  it("with no root configured a private meeting is stored as 'plain' (readable), and sealed once a root appears", async () => {
    delete process.env.AUTH_SECRET;
    await db.upsertMeeting(meeting("m_plain", "private", { title: "Plain Heron meeting" }));
    const [row] = await raw<{ sealed_key_id: string; sealed: string }[]>`select sealed_key_id, sealed from meetings where id = 'm_plain'`;
    expect(row.sealed_key_id).toBe("plain");
    expect((await db.getMeetingById("m_plain"))?.title).toBe("Plain Heron meeting");
    expect(await find("heron")).toEqual(["m_plain"]);
    process.env.AUTH_SECRET = KEY_B;
    await sealAllContent();
    const [after] = await raw<{ sealed_key_id: string }[]>`select sealed_key_id from meetings where id = 'm_plain'`;
    expect(after.sealed_key_id).not.toBe("plain");
    expect(await copyOfTables()).not.toContain("heron");
    expect(await find("heron")).toEqual(["m_plain"]);
  });
});
