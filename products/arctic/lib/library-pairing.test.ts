import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import { signLibraryToArctic } from "@codefox/shared/contracts/library-arctic.ts";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/members", () => ({ listMembers: async () => [] }));

/**
 * What Library asks of Arctic (lib/library-pairing.ts), against a real Postgres: which calls it wants is Library's
 * admin's choice, and until Library asks, Arctic sends exactly what it did (an org meeting with notes); asked for every
 * matched call, it also sends a meeting not shared with the org that has someone from outside on it, never its
 * transcript; and past calls come a page at a time after Library's cursor, counted first. An Arctic with no Library
 * answers 503 and writes nothing.
 */

const SECRET = "arctic-library-test-secret-of-at-least-32-chars";
const ORG = "org_example_test";
const ENVS = ["CRM_WEBHOOK_URL", "CRM_WEBHOOK_SECRET", "CRM_WEBHOOK_FOLLOW_VISIBILITY", "CRM_WEBHOOK_SCOPED", "LIBRARY_ORIGIN", "LIBRARY_ARCTIC_SECRET", "CODEFOX_APEX", "AUTH_URL", "ALLOWED_EMAIL_DOMAINS", "AUTH_SECRET"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "library-pairing-test-secret-0000000000";
const db = await import("./db");
await db.applySchema();
const outbox = await import("./crm-outbox");
const notify = await import("./crm-notify");
const { POST } = await import("@/app/api/webhooks/library/route");
const raw = db.getDb()!;

let posts: { url: string; body: string }[];

beforeEach(async () => {
  await raw`delete from crm_outbox`;
  await raw`delete from library_outbox`;
  await raw`delete from library_wants`;
  await raw`delete from meetings`;
  for (const k of ENVS) if (k !== "AUTH_SECRET") delete process.env[k];
  process.env.AUTH_URL = "https://meet.example.test";
  process.env.ALLOWED_EMAIL_DOMAINS = "example.test";
  process.env.LIBRARY_ORIGIN = "https://library.example.test";
  process.env.LIBRARY_ARCTIC_SECRET = SECRET;
  posts = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await testDb.drop();
  for (const k of ENVS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const TRANSCRIPT_LINE = "The settlement figure is a secret, keep it quiet";

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: ORG,
    createdBy: "u_owner",
    botId: `bot_${id}`,
    visibility: "org",
    title: "Quarterly review",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-06-04T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    invitedAttendees: [
      { email: "ana@northwind.example", displayName: "Ana", responseStatus: "accepted", isOrgMember: false },
      { email: "sam@example.test", displayName: "Sam", responseStatus: "accepted", isOrgMember: true },
    ],
    rawNotes: "",
    enhancedNotes: "## Context\n\nThey are hiring.",
    summary: { tldr: "Renewal by December.", decisions: ["Move the start to January."], actionItems: [], topics: [] },
    transcript: [],
    ...over,
  };
}

const INTERNAL = [{ email: "sam@example.test", displayName: "Sam", responseStatus: "accepted", isOrgMember: true }] as Meeting["invitedAttendees"];

async function seed(id: string, over: Partial<Meeting> = {}): Promise<Meeting> {
  const m = meeting(id, over);
  await db.upsertMeeting(m);
  await db.appendTranscriptSegment(m.botId!, { id: "s1", t: 12, tEnd: 16.5, speaker: "Ana", text: TRANSCRIPT_LINE });
  return m;
}

/** A signed message from Library, as lib/brain/listen/arctic.ts sends it. */
function fromLibrary(message: Record<string, unknown>, secret = SECRET, now?: () => Date) {
  const body = JSON.stringify(message);
  return new Request("https://meet.example.test/api/webhooks/library", { method: "POST", body, headers: signLibraryToArctic(body, secret, now) });
}
const ask = (calls: "shared" | "matched", setAt = "2026-11-10T09:00:00.000Z") => POST(fromLibrary({ type: "library.calls", orgId: ORG, calls, setAt }));
const load = (over: Record<string, unknown> = {}) =>
  POST(fromLibrary({ type: "library.load", orgId: ORG, calls: "shared", setAt: "2026-11-10T09:00:00.000Z", since: null, after: null, limit: 25, dryRun: true, ...over }));

const queued = async () => (await raw<{ meeting_id: string; kind: string }[]>`select meeting_id, kind from library_outbox order by meeting_id`).map((r) => `${r.meeting_id}:${r.kind}`);
const toLibrary = () => posts.filter((p) => p.url === "https://library.example.test/api/suite/arctic").map((p) => JSON.parse(p.body) as { id: string; type: string; visibility?: string });
const FAR = new Date("2031-01-01T00:00:00.000Z");
/** Every queued intent kicks a drain of its own; this waits for it and sends whatever is left, held-back edits too. */
const settle = async () => {
  await outbox.drainCrmOutbox({ now: FAR });
  await outbox.drainCrmOutbox({ now: FAR });
};
const sent = () => toLibrary().map((e) => `${e.id}:${e.type === "meeting.deleted" ? "deleted" : (e.visibility ?? "org")}`);

describe("an Arctic with no Library", () => {
  it("answers 503 and writes nothing, whatever it is sent", async () => {
    delete process.env.LIBRARY_ORIGIN;
    const res = await ask("matched");
    expect(res.status).toBe(503);
    expect(await raw`select 1 from library_wants`).toHaveLength(0);
    await notify.notifyCrm(await seed("m_private", { visibility: "private" }));
    expect(await queued()).toEqual([]);
  });
});

describe("until Library asks", () => {
  it("sends exactly what it did: an org meeting, and no private one, outsider or not", async () => {
    await notify.notifyCrm(await seed("m_shared"));
    const priv = await seed("m_private", { visibility: "private" });
    await notify.notifyCrm(priv);
    const made = { ...priv, title: "Renamed" };
    await notify.notifyCrmUpdated(priv, made);
    await settle();
    expect(sent()).toEqual(["m_shared:org"]);
    // Library asked for shared calls only: the same, and a deleted private call's id never leaves.
    await ask("shared");
    await notify.notifyCrm(priv);
    await notify.notifyCrmDeleted(priv);
    await settle();
    expect(sent()).toEqual(["m_shared:org"]);
    expect(await queued()).toEqual([]);
  });

  it("a Library that never asked hears nothing of a private call, its deletion included: the id never leaves", async () => {
    const priv = await seed("m_private", { visibility: "private" });
    await notify.notifyCrm(priv);
    const redacted = { ...priv, summary: { ...priv.summary!, decisions: [] } };
    await notify.notifyCrmRedacted(redacted);
    await notify.notifyCrmUpdated(priv, { ...priv, invitedAttendees: INTERNAL });
    await notify.notifyCrmUpdated(priv, { ...priv, visibility: "admins" });
    await notify.notifyCrmDeleted(priv);
    await settle();
    expect(sent()).toEqual([]);
    expect(await raw`select 1 from library_wants`).toHaveLength(0);
  });

  it("where the ask cannot be read, a private call Library may hold is withdrawn: its deletion, a redaction, its last outsider gone, a visibility move", async () => {
    await ask("matched");
    const seeded = await Promise.all(["m_del", "m_red", "m_out", "m_vis"].map((id) => seed(id, { visibility: "private" })));
    await raw`alter table library_wants rename to library_wants_hidden`;
    try {
      const [del, red, out, vis] = seeded as [Meeting, Meeting, Meeting, Meeting];
      await notify.notifyCrmDeleted(del);
      await notify.notifyCrmRedacted({ ...red, summary: { ...red.summary!, decisions: [] } });
      await notify.notifyCrmUpdated(out, { ...out, invitedAttendees: INTERNAL });
      await notify.notifyCrmUpdated(vis, { ...vis, visibility: "admins" });
      // A private call with nobody from outside, or no notes, was never one Library could hold: nothing leaves.
      await notify.notifyCrmDeleted(await seed("m_internal", { visibility: "private", invitedAttendees: INTERNAL }));
      await notify.notifyCrmDeleted(await seed("m_bare", { visibility: "private", summary: undefined }));
      await settle();
    } finally {
      await raw`alter table library_wants_hidden rename to library_wants`;
    }
    expect(sent().sort()).toEqual(["m_del:deleted", "m_out:deleted", "m_red:deleted", "m_vis:deleted"]);
  });
});

describe("a narrowing always holds (H3 review)", () => {
  it("an older \"shared\" (a Library restored from a backup) still narrows a newer \"matched\"; only a newer \"matched\" widens again", async () => {
    expect(await (await ask("matched", "2026-11-10T12:00:00.000Z")).json()).toEqual({ calls: "matched" });
    expect(await (await ask("shared", "2026-11-01T09:00:00.000Z")).json()).toEqual({ calls: "shared" });
    // A matched older than the newest time Arctic has seen cannot widen it back.
    expect(await (await ask("matched", "2026-11-05T09:00:00.000Z")).json()).toEqual({ calls: "shared" });
    expect(await (await ask("matched", "2026-11-10T12:00:00.000Z")).json()).toEqual({ calls: "shared" });
    expect(await (await ask("matched", "2026-11-10T13:00:00.000Z")).json()).toEqual({ calls: "matched" });
    const [row] = await raw<{ set_at: string }[]>`select set_at from library_wants`;
    expect(row!.set_at).toBe("2026-11-10T13:00:00.000Z");
  });
});

describe("asked for every matched call", () => {
  it("also sends a meeting not shared with the org (admins) with someone from outside on it, as a scoped export with no transcript", async () => {
    expect(await (await ask("matched")).json()).toEqual({ calls: "matched" });
    await notify.notifyCrm(await seed("m_private", { visibility: "admins" }));
    await notify.notifyCrm(await seed("m_internal", { visibility: "admins", invitedAttendees: INTERNAL }));
    await settle();
    expect(sent()).toEqual(["m_private:admins"]);
    const [post] = posts.filter((p) => p.url.startsWith("https://library.example.test"));
    const event = meetingEnhancedSchema.parse(JSON.parse(post!.body));
    expect(event).toMatchObject({ id: "m_private", visibility: "admins", transcript: null, segments: null });
    expect(event.viewerEmails?.length).toBeGreaterThan(0);
    expect(post!.body).not.toContain(TRANSCRIPT_LINE);
  });

  it("keeps a meeting taken from the org there, withdraws one that loses its outsider, and withdraws a deleted private one", async () => {
    await ask("matched");
    const before = await seed("m_1");
    const after = { ...before, visibility: "admins" as const };
    await db.upsertMeeting(after);
    await notify.notifyCrmUpdated(before, after);
    await settle();
    expect(sent()).toEqual(["m_1:admins"]);
    const alone = { ...after, invitedAttendees: INTERNAL };
    await db.upsertMeeting(alone);
    await notify.notifyCrmUpdated(after, alone);
    await settle();
    expect(sent()).toEqual(["m_1:admins", "m_1:deleted"]);
    const other = await seed("m_2", { visibility: "admins" });
    await notify.notifyCrmDeleted(other);
    await settle();
    expect(sent()).toEqual(["m_1:admins", "m_1:deleted", "m_2:deleted"]);
  });

  it("never sends a private meeting, or one its organizer marked private in the calendar, in any mode", async () => {
    for (const calls of ["matched", "shared"] as const) {
      await raw`delete from library_wants`;
      await ask(calls);
      const priv = await seed(`m_priv_${calls}`, { visibility: "private" });
      const cal = await seed(`m_cal_${calls}`, { visibility: "org", organizerPrivate: true });
      await notify.notifyCrm(priv);
      await notify.notifyCrm(cal);
      await outbox.enqueueCrm(priv.id, ORG, "enhanced", FAR, 0, "library");
      await outbox.enqueueCrm(cal.id, ORG, "enhanced", FAR, 0, "library");
      await settle();
    }
    expect(sent().filter((e) => !e.endsWith(":deleted"))).toEqual([]);
    // Nor does a past-calls load pick one up.
    await raw`delete from library_wants`;
    await ask("matched", "2026-11-11T09:00:00.000Z");
    expect(await (await load({ calls: "matched", setAt: "2026-11-11T09:00:00.000Z" })).json()).toMatchObject({ count: 0 });
  });

  it("a private row queued before Library went back to shared calls is withdrawn when it is sent, not sent", async () => {
    await ask("matched", "2026-11-10T09:00:00.000Z");
    await seed("m_private", { visibility: "private" });
    // Queued while Library asked for it, and not yet sent.
    await outbox.enqueueCrm("m_private", ORG, "enhanced", FAR, 0, "library");
    await ask("shared", "2026-11-10T10:00:00.000Z");
    // An older message (a replay, or one that crossed the newer) changes nothing.
    expect(await (await ask("matched", "2026-11-10T09:30:00.000Z")).json()).toEqual({ calls: "shared" });
    await settle();
    const withdrawn = posts.filter((p) => p.url.startsWith("https://library.example.test")).map((p) => meetingDeletedSchema.safeParse(JSON.parse(p.body)).success);
    expect(withdrawn).toEqual([true]);
  });
});

describe("past calls", () => {
  it("counts first and queues nothing, then queues a page at a time after Library's cursor, for the choice it holds", async () => {
    for (let i = 0; i < 5; i++) await seed(`m_old_${i}`, { startedAt: `2026-0${i + 1}-10T10:00:00.000Z` });
    await seed("m_private", { visibility: "admins", startedAt: "2026-03-15T10:00:00.000Z" });
    await seed("m_no_notes", { summary: undefined });
    const counted = await (await load()).json();
    // Who from outside was on them (H3b): each set of outside addresses once, with how many calls have it; never a member.
    expect(counted).toEqual({ calls: "shared", count: 5, queued: 0, cursor: null, done: false, people: [{ emails: ["ana@northwind.example"], calls: 5 }], looked: 5 });
    expect(await queued()).toEqual([]);
    expect(await (await load({ since: "2026-03-01" })).json()).toMatchObject({ count: 3 });

    const first = await (await load({ dryRun: false, limit: 2 })).json();
    expect(first).toMatchObject({ count: 5, queued: 2, done: false });
    expect(first.cursor).toContain("m_old_1");
    const second = await (await load({ dryRun: false, limit: 2, after: first.cursor })).json();
    expect(second).toMatchObject({ count: 3, queued: 2, done: false });
    const third = await (await load({ dryRun: false, limit: 2, after: second.cursor })).json();
    expect(third).toMatchObject({ count: 1, queued: 1, done: true });
    await settle();
    expect(sent().sort()).toEqual(["m_old_0:org", "m_old_1:org", "m_old_2:org", "m_old_3:org", "m_old_4:org"]);
    expect(posts.map((p) => p.body).join("")).not.toContain(TRANSCRIPT_LINE);

    // Asked for every matched call, the one not shared with the org, with someone from outside, is counted too.
    expect(await (await load({ calls: "matched", setAt: "2026-11-10T11:00:00.000Z" })).json()).toMatchObject({ calls: "matched", count: 6 });
  });

  it("a dry run says who from outside was on the calls it counts, a set at a time, and nothing of a page that queues (H3b)", async () => {
    await seed("m_a", { startedAt: "2026-01-10T10:00:00.000Z" });
    await seed("m_b", { startedAt: "2026-02-10T10:00:00.000Z", invitedAttendees: [{ email: "Ana@Northwind.example", displayName: "Ana", responseStatus: "accepted", isOrgMember: false }, { email: "lee@harbour.example", displayName: "Lee", responseStatus: "accepted", isOrgMember: false }] });
    await seed("m_internal", { startedAt: "2026-03-10T10:00:00.000Z", invitedAttendees: INTERNAL });
    // An address a live push would drop (exportableEmail) is never sent: Library would refuse the whole answer for it.
    await seed("m_mangled", { startedAt: "2026-04-10T10:00:00.000Z", invitedAttendees: [{ email: "bob@acme", displayName: "Bob", responseStatus: "accepted", isOrgMember: false }, { email: " ana@northwind.example ", displayName: "Ana", responseStatus: "accepted", isOrgMember: false }] });
    const counted = await (await load()).json();
    expect(counted).toMatchObject({ count: 4, looked: 4, people: [{ emails: ["ana@northwind.example"], calls: 2 }, { emails: ["ana@northwind.example", "lee@harbour.example"], calls: 1 }] });
    expect(JSON.stringify(counted)).not.toContain("sam@example.test");
    expect(JSON.stringify(counted)).not.toContain("bob@acme");
    const page = await (await load({ dryRun: false, limit: 2 })).json();
    expect(page).not.toHaveProperty("people");
    expect(page).not.toHaveProperty("looked");
  });

  it("refuses a message it cannot trust: another secret, a stale timestamp, a body it does not read", async () => {
    expect((await POST(fromLibrary({ type: "library.calls", orgId: ORG, calls: "matched", setAt: "2026-11-10T09:00:00.000Z" }, "another-secret-of-at-least-32-characters"))).status).toBe(401);
    expect((await POST(fromLibrary({ type: "library.calls", orgId: ORG, calls: "matched", setAt: "2026-11-10T09:00:00.000Z" }, SECRET, () => new Date(Date.now() - 3_600_000)))).status).toBe(401);
    expect((await POST(fromLibrary({ type: "library.calls", orgId: ORG, calls: "everything", setAt: "2026-11-10T09:00:00.000Z" }))).status).toBe(400);
    expect(await raw`select 1 from library_wants`).toHaveLength(0);
  });
});
