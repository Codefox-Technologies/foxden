import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/members", () => ({ listMembers: async () => [] }));

/**
 * Library's lane of the outbox (its brain files a call shared with the org as a page in the client's space), against
 * a real Postgres, as lib/crm-outbox.test.ts holds the CRM's: Library hears only org meetings with notes, never the
 * transcript; every re-push reaches it; a withdrawal always does, whatever the CRM is set to; and it is off until both
 * Library's origin and the pair's secret are set.
 */

const SECRET = "arctic-library-test-secret-of-at-least-32-chars";
const ENVS = ["CRM_WEBHOOK_URL", "CRM_WEBHOOK_SECRET", "CRM_WEBHOOK_FOLLOW_VISIBILITY", "CRM_WEBHOOK_SCOPED", "LIBRARY_ORIGIN", "LIBRARY_ARCTIC_SECRET", "CODEFOX_APEX", "AUTH_URL", "ALLOWED_EMAIL_DOMAINS", "AUTH_SECRET"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "library-outbox-test-secret-000000000000";
const db = await import("./db");
await db.applySchema();
const outbox = await import("./crm-outbox");
const notify = await import("./crm-notify");
const raw = db.getDb()!;

let posts: { url: string; body: string; headers: Headers }[];
let answers: number[];

beforeEach(async () => {
  await raw`delete from crm_outbox`;
  await raw`delete from library_outbox`;
  await raw`delete from meetings`;
  for (const k of ENVS) if (k !== "AUTH_SECRET") delete process.env[k];
  process.env.AUTH_URL = "https://meet.example.test";
  process.env.ALLOWED_EMAIL_DOMAINS = "example.test";
  process.env.CRM_WEBHOOK_URL = "https://crm.example.test/api/webhooks/arctic";
  process.env.CRM_WEBHOOK_SECRET = "crm-webhook-secret-value";
  process.env.LIBRARY_ORIGIN = "https://library.example.test";
  process.env.LIBRARY_ARCTIC_SECRET = SECRET;
  posts = [];
  answers = [200];
  // Every test drives the drain itself and reads what was posted. The drain each notify starts without waiting for it
  // (kickCrmDrain) could otherwise land after the next test's beforeEach and post into that test's list: on a loaded CI
  // box it did, as one stray CRM post in one test and a shifted 200/503 in another. The first test below spied on it
  // for the same reason; every test does now.
  vi.spyOn(outbox, "kickCrmDrain").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(input), body: String(init?.body ?? ""), headers: new Headers(init?.headers) });
    return new Response("{}", { status: answers.length > 1 ? answers.shift()! : answers[0]! });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    orgId: "org_example_test",
    createdBy: "u_owner",
    botId: `bot_${id}`,
    visibility: "org",
    title: "Quarterly review",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-11-04T10:00:00.000Z",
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

async function seed(id: string, over: Partial<Meeting> = {}): Promise<Meeting> {
  const m = meeting(id, over);
  await db.upsertMeeting(m);
  await db.appendTranscriptSegment(m.botId!, { id: "s1", t: 12, tEnd: 16.5, speaker: "Ana", text: TRANSCRIPT_LINE });
  return m;
}

const lanes = async () => ({
  crm: (await raw<{ meeting_id: string; kind: string }[]>`select meeting_id, kind from crm_outbox order by meeting_id`).map((r) => `${r.meeting_id}:${r.kind}`),
  library: (await raw<{ meeting_id: string; kind: string }[]>`select meeting_id, kind from library_outbox order by meeting_id`).map((r) => `${r.meeting_id}:${r.kind}`),
});
const toLibrary = () => posts.filter((p) => p.url === "https://library.example.test/api/suite/arctic");
const FAR = new Date("2031-01-01T00:00:00.000Z");

describe("Library's lane", () => {
  it("is off without the pair's secret, and on with Library's origin (named, or library.<apex>) and the secret", () => {
    expect(notify.libraryDestination({ CODEFOX_APEX: "example.test" })).toBeNull();
    // The apex places Library like every product; the pair's secret is what turns the lane on.
    expect(notify.libraryDestination({ CODEFOX_APEX: "example.test", LIBRARY_ARCTIC_SECRET: SECRET })).toEqual({ url: "https://library.example.test/api/suite/arctic", secret: SECRET });
    expect(notify.libraryDestination({ LIBRARY_ARCTIC_SECRET: SECRET })).toBeNull();
    expect(notify.libraryDestination({ LIBRARY_ORIGIN: "https://library.example.test" })).toBeNull();
    expect(notify.libraryDestination({ LIBRARY_ORIGIN: "https://library.example.test/", LIBRARY_ARCTIC_SECRET: SECRET })).toEqual({ url: "https://library.example.test/api/suite/arctic", secret: SECRET });
  });

  it("an install without Library writes no row to Library's lane, whatever happens to a meeting", async () => {
    // Each notify starts a drain it does not wait for; left running, it empties the CRM's lane before the rows below
    // are counted whenever the box is slow. This test drives the drain itself.
    const kick = vi.spyOn(outbox, "kickCrmDrain").mockImplementation(() => {});
    for (const unpaired of [{}, { CODEFOX_APEX: "example.test" }, { LIBRARY_ARCTIC_SECRET: SECRET }, { LIBRARY_ORIGIN: "https://library.example.test" }]) {
      delete process.env.LIBRARY_ORIGIN;
      delete process.env.LIBRARY_ARCTIC_SECRET;
      delete process.env.CODEFOX_APEX;
      Object.assign(process.env, unpaired);
      const m = await seed("m_unpaired");
      await notify.notifyCrm(m);
      const redacted = { ...m, summary: { ...m.summary!, decisions: [] } };
      await db.upsertMeeting(redacted);
      await notify.notifyCrmRedacted(redacted);
      const taken = { ...redacted, visibility: "private" as const };
      await db.upsertMeeting(taken);
      await notify.notifyCrmUpdated(redacted, taken);
      await notify.notifyCrmUpdated(taken, redacted);
      await notify.notifyCrmDeleted(redacted);
      expect((await lanes()).library, JSON.stringify(unpaired)).toEqual([]);
      // The CRM's lane is untouched by Library's pairing.
      expect((await lanes()).crm.length, JSON.stringify(unpaired)).toBeGreaterThan(0);
      await outbox.drainCrmOutbox({ now: FAR });
      await raw`delete from crm_outbox`;
    }
    expect(kick).toHaveBeenCalled();
    kick.mockRestore();
    expect(toLibrary()).toEqual([]);
  });

  it("sends an org meeting with notes to both receivers, and a private one to neither", async () => {
    await notify.notifyCrm(await seed("m_shared"));
    await notify.notifyCrm(await seed("m_private", { visibility: "private" }));
    await outbox.drainCrmOutbox();
    const ids = (url: string) => posts.filter((p) => p.url.startsWith(url)).map((p) => (JSON.parse(p.body) as { id: string }).id);
    expect(ids("https://crm.example.test")).toEqual(["m_shared"]);
    expect(ids("https://library.example.test")).toEqual(["m_shared"]);
  });

  it("sends Library the meeting with its notes and no transcript, signed with the pair's secret", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_example_test", "enhanced", FAR, 0, "library");
    await outbox.drainCrmOutbox({ now: FAR });
    const [post] = toLibrary();
    expect(post).toBeDefined();
    expect(verifySignature(post!.body, SECRET, post!.headers.get("x-codefox-signature"))).toBe(true);
    const event = meetingEnhancedSchema.parse(JSON.parse(post!.body));
    expect(event).toMatchObject({ id: "m_1", notes: "## Context\n\nThey are hiring.", transcript: null, segments: null });
    expect(post!.body).not.toContain(TRANSCRIPT_LINE);
    expect((await lanes()).library).toEqual([]);
  });

  it("every re-push reaches Library, a redaction among them", async () => {
    const m = await seed("m_2");
    await notify.notifyCrm(m);
    await outbox.drainCrmOutbox();
    const redacted = { ...m, summary: { ...m.summary!, decisions: [] } };
    await db.upsertMeeting(redacted);
    await notify.notifyCrmRedacted(redacted);
    await outbox.drainCrmOutbox();
    const sent = toLibrary().map((p) => meetingEnhancedSchema.parse(JSON.parse(p.body)));
    expect(sent.map((e) => e.summary?.decisions)).toEqual([["Move the start to January."], []]);
  });

  it("a meeting taken from the org is withdrawn from Library even with CRM_WEBHOOK_FOLLOW_VISIBILITY off", async () => {
    // The switch this test is named for. Left at its default (on), the CRM is told too, and the test passed only while
    // that post came from the unwaited drain and landed after the assertions.
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "0";
    const before = await seed("m_3");
    const after = { ...before, visibility: "private" as const };
    await db.upsertMeeting(after);
    await notify.notifyCrmUpdated(before, after);
    await outbox.drainCrmOutbox({ now: FAR });
    const withdrawn = toLibrary().map((p) => meetingDeletedSchema.safeParse(JSON.parse(p.body)));
    expect(withdrawn.some((w) => w.success && w.data.id === "m_3")).toBe(true);
    // The CRM is told nothing: its box does not follow visibility.
    expect(posts.filter((p) => p.url.startsWith("https://crm.example.test")).length).toBe(0);
  });

  it("a deleted org meeting is withdrawn from Library; a deleted private one's id never leaves", async () => {
    await notify.notifyCrmDeleted(meeting("m_4"));
    await notify.notifyCrmDeleted(meeting("m_5", { visibility: "private" }));
    await outbox.drainCrmOutbox({ now: FAR });
    const ids = toLibrary().map((p) => (JSON.parse(p.body) as { id: string; type: string }));
    expect(ids).toEqual([expect.objectContaining({ id: "m_4", type: "meeting.deleted" })]);
  });

  it("a Library outage holds only Library's lane, and retries it", async () => {
    await seed("m_6");
    await outbox.enqueueCrm("m_6", "org_example_test", "enhanced", FAR, 0, "crm");
    await outbox.enqueueCrm("m_6", "org_example_test", "enhanced", FAR, 0, "library");
    answers = [200, 503];
    await outbox.drainCrmOutbox({ now: FAR });
    const left = await raw<{ attempts: number; last_error: string }[]>`select attempts, last_error from library_outbox where meeting_id = 'm_6'`;
    expect(left).toEqual([{ attempts: 1, last_error: "http_503" }]);
    expect(await raw`select 1 from crm_outbox where meeting_id = 'm_6'`).toHaveLength(0);
  });
});
