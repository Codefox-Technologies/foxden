import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
const mem = vi.hoisted(() => ({
  listMembers: (async () => []) as () => Promise<unknown[]>,
}));
vi.mock("@/lib/members", () => ({ listMembers: () => mem.listMembers() }));

/**
 * The CRM bridge's outbox, against a real Postgres: the queue's SQL (the
 * replace-on-conflict, the claim, the conditional settle) is the thing under
 * test, and an in-memory stand-in would agree with itself.
 *
 * Every clock here is in 2031, ahead of the real one, so a drain started on
 * the real clock (the integration case at the end) can never find these rows
 * due and race the case that owns them.
 */

const SECRET = "crm-webhook-secret-value";
const ENVS = [
  "CRM_WEBHOOK_URL",
  "CRM_WEBHOOK_SECRET",
  "CRM_WEBHOOK_FOLLOW_VISIBILITY",
  "CRM_WEBHOOK_SCOPED",
  "AUTH_URL",
  "ALLOWED_EMAIL_DOMAINS",
  "AUTH_SECRET",
] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "crm-outbox-test-secret-0000000000000000";
const db = await import("./db");
await db.applySchema();
const outbox = await import("./crm-outbox");
const raw = db.getDb()!;

const T0 = new Date("2031-01-01T00:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const HOUR = 60 * MIN;

/** What the fake receiver answers next; one entry per POST, the last repeats. */
let answers: number[];
let posts: { body: string; headers: Headers }[];
/** Runs while a POST is in flight, before it is answered. */
let duringPost: (() => Promise<void>) | null;

beforeEach(async () => {
  await raw`delete from crm_outbox`;
  await raw`delete from meetings`;
  process.env.CRM_WEBHOOK_URL = "https://pmc.example.test/api/webhooks/acme-meet";
  process.env.CRM_WEBHOOK_SECRET = SECRET;
  process.env.AUTH_URL = "https://meet.example.test";
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  delete process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY;
  delete process.env.CRM_WEBHOOK_SCOPED;
  mem.listMembers = async () => [];
  answers = [200];
  posts = [];
  duringPost = null;
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ body: String(init?.body ?? ""), headers: new Headers(init?.headers) });
    if (duringPost) await duringPost();
    const status = answers.length > 1 ? answers.shift()! : answers[0]!;
    return new Response("{}", { status });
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

const TRANSCRIPT_LINE = "The settlement figure is 4.2 million, keep it quiet";

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_codefox_ai",
    createdBy: "u_owner",
    botId: `bot_${id}`,
    visibility: "org",
    title: "Scoping call",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-09-24T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    invitedAttendees: [
      { email: "zoltan@codefox.ai", displayName: "Zoltan", responseStatus: "accepted", isOrgMember: true },
    ],
    rawNotes: "",
    enhancedNotes: null,
    summary: { tldr: "Agreed a fixed-scope audit.", decisions: [], actionItems: [], topics: [] },
    transcript: [],
    ...over,
  };
}

/** A meeting with one transcript line, stored the way the bot's webhook stores it. */
async function seed(id: string, over: Partial<Meeting> = {}): Promise<Meeting> {
  const m = meeting(id, over);
  await db.upsertMeeting(m);
  await db.appendTranscriptSegment(m.botId!, { id: "s1", t: 12, tEnd: 16.5, speaker: "Zoltan", text: TRANSCRIPT_LINE });
  return m;
}

type Row = {
  meeting_id: string;
  org_id: string;
  kind: string;
  emitted_at: string;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  failed_at: string | null;
};
const rows = () => raw<Row[]>`select * from crm_outbox order by meeting_id`;
const row = async (id: string) => (await raw<Row[]>`select * from crm_outbox where meeting_id = ${id}`)[0];

describe("enqueue", () => {
  it("keeps one row per meeting, and the latest intent wins", async () => {
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "deleted", at(5 * MIN));
    expect(await rows()).toEqual([
      expect.objectContaining({
        meeting_id: "m_1",
        kind: "deleted",
        emitted_at: at(5 * MIN).toISOString(),
        attempts: 0,
        next_attempt_at: at(5 * MIN).toISOString(),
      }),
    ]);
  });

  it("starts a given-up row again from nothing", async () => {
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await raw`update crm_outbox set attempts = 20, last_error = 'http_503', failed_at = ${at(HOUR).toISOString()}`;
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(2 * HOUR));
    expect(await row("m_1")).toMatchObject({ attempts: 0, last_error: null, failed_at: null });
  });

  it("never lets a held-back intent put off one that was due sooner", async () => {
    // A redaction's push, then a rename a moment later (held a minute).
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(1000), MIN);
    expect(await row("m_1")).toMatchObject({ next_attempt_at: at(0).toISOString(), emitted_at: at(1000).toISOString() });
    // Alone, or after a row that gave up, it is held.
    await outbox.enqueueCrm("m_2", "org_codefox_ai", "enhanced", at(0), MIN);
    expect((await row("m_2"))!.next_attempt_at).toBe(at(MIN).toISOString());
    await raw`update crm_outbox set attempts = 20, failed_at = ${at(HOUR).toISOString()} where meeting_id = 'm_2'`;
    await outbox.enqueueCrm("m_2", "org_codefox_ai", "enhanced", at(2 * HOUR), MIN);
    expect(await row("m_2")).toMatchObject({ next_attempt_at: at(2 * HOUR + MIN).toISOString(), failed_at: null });
  });

  it("never gives a replacing intent an emittedAt that is not later", async () => {
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(MIN));
    // Same millisecond, then a clock that stepped back: still strictly later.
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "deleted", at(MIN));
    expect((await row("m_1"))!.emitted_at).toBe(at(MIN + 1).toISOString());
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    expect((await row("m_1"))!.emitted_at).toBe(at(MIN + 2).toISOString());
  });
});

describe("drain", () => {
  it("sends the meeting as it is now and deletes the row once the CRM has it", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    const result = await outbox.drainCrmOutbox({ now: at(0) });

    expect(result).toEqual({ delivered: 1, failed: 0, gaveUp: 0, dropped: 0 });
    expect(posts).toHaveLength(1);
    const event = meetingEnhancedSchema.parse(JSON.parse(posts[0]!.body));
    expect(event).toMatchObject({ id: "m_1", orgId: "org_codefox_ai", emittedAt: at(0).toISOString() });
    expect(event.transcript).toBe(`Zoltan: ${TRANSCRIPT_LINE}`);
    expect(event.segments).toEqual([{ id: "s1", t: 12, tEnd: 16.5, speaker: "Zoltan", text: TRANSCRIPT_LINE }]);
    expect(verifySignature(posts[0]!.body, SECRET, posts[0]!.headers.get("x-codefox-signature"))).toBe(true);
    expect(await rows()).toEqual([]);
  });

  it("sends nothing that is not due yet", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(MIN));
    expect(await outbox.drainCrmOutbox({ now: at(0) })).toEqual({ delivered: 0, failed: 0, gaveUp: 0, dropped: 0 });
    expect(posts).toHaveLength(0);
  });

  it("backs off 1 min, 5 min, 15 min, 1 h, 3 h, then every 6 h", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = [503];
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));

    const waits: number[] = [];
    let now = at(0);
    for (let attempt = 1; attempt <= 8; attempt++) {
      // A drain a moment early sends nothing.
      if (attempt > 1) {
        await outbox.drainCrmOutbox({ now: new Date(now.getTime() - 1) });
        expect(posts).toHaveLength(attempt - 1);
      }
      expect(await outbox.drainCrmOutbox({ now })).toMatchObject({ failed: 1 });
      const r = (await row("m_1"))!;
      expect(r).toMatchObject({ attempts: attempt, last_error: "http_503", failed_at: null });
      const next = new Date(r.next_attempt_at);
      waits.push(next.getTime() - now.getTime());
      now = next;
    }
    expect(waits).toEqual([MIN, 5 * MIN, 15 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 6 * HOUR, 6 * HOUR]);
  });

  it("gives up after twenty attempts, says so once, and sends no more", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = [500];
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await raw`update crm_outbox set attempts = 19`;

    expect(await outbox.drainCrmOutbox({ now: at(0) })).toMatchObject({ gaveUp: 1, failed: 0 });
    expect(await row("m_1")).toMatchObject({ attempts: 20, last_error: "http_500", failed_at: at(0).toISOString() });
    const lines = error.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("gave up"));
    expect(lines).toEqual([expect.stringContaining("m_1")]);
    expect(lines[0]).toContain("http_500");
    expect(lines[0]).not.toContain(TRANSCRIPT_LINE);

    await outbox.drainCrmOutbox({ now: at(1000 * HOUR) });
    expect(posts).toHaveLength(1);
  });

  it("keeps emittedAt, and the whole event, the same across retries", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = [503, 200];
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });
    await outbox.drainCrmOutbox({ now: at(MIN) });

    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[1]!.body).emittedAt).toBe(at(0).toISOString());
    expect(posts[1]!.body).toBe(posts[0]!.body);
    expect(posts[1]!.headers.get("x-idempotency-key")).toBe(posts[0]!.headers.get("x-idempotency-key"));
    expect(await rows()).toEqual([]);
  });

  it("withdraws a meeting made private before it was sent, by default", async () => {
    const m = await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await db.upsertMeeting({ ...m, visibility: "private" });
    await outbox.drainCrmOutbox({ now: at(0) });

    expect(posts).toHaveLength(1);
    const event = meetingDeletedSchema.parse(JSON.parse(posts[0]!.body));
    expect(event).toMatchObject({ type: "meeting.deleted", id: "m_1", orgId: "org_codefox_ai" });
    expect(posts[0]!.body).not.toContain("Scoping call");
    expect(await rows()).toEqual([]);
  });

  it("drops it, sending nothing, when the box switched following visibility off", async () => {
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "0";
    const m = await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await db.upsertMeeting({ ...m, visibility: "private" });
    expect(await outbox.drainCrmOutbox({ now: at(0) })).toMatchObject({ dropped: 1, delivered: 0 });
    expect(posts).toHaveLength(0);
    expect(await rows()).toEqual([]);
  });

  it("withdraws a meeting deleted before it was sent, by default", async () => {
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "1";
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await db.deleteMeeting("m_1", "org_codefox_ai");
    await outbox.drainCrmOutbox({ now: at(0) });
    expect(meetingDeletedSchema.parse(JSON.parse(posts[0]!.body)).id).toBe("m_1");
  });

  it("sends a withdrawal for a meeting that no longer exists, under the org it was queued for", async () => {
    await outbox.enqueueCrm("m_gone", "org_acme_com", "deleted", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });
    const event = meetingDeletedSchema.parse(JSON.parse(posts[0]!.body));
    expect(event).toMatchObject({ id: "m_gone", orgId: "org_acme_com", emittedAt: at(0).toISOString() });
    expect(Object.keys(event).sort()).toEqual(["emittedAt", "id", "orgId", "source", "type", "v"]);
    expect(await rows()).toEqual([]);
  });

  it("does not lose an intent queued while the previous one was being sent", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    // The owner deletes the meeting while the push is on the wire.
    duringPost = async () => {
      duringPost = null;
      await outbox.enqueueCrm("m_1", "org_codefox_ai", "deleted", at(0));
    };
    await outbox.drainCrmOutbox({ now: at(0), limit: 1 });

    expect(posts).toHaveLength(1);
    expect(await row("m_1")).toMatchObject({ kind: "deleted", attempts: 0, emitted_at: at(1).toISOString() });
    await outbox.drainCrmOutbox({ now: at(0) });
    expect(meetingDeletedSchema.parse(JSON.parse(posts[1]!.body)).emittedAt).toBe(at(1).toISOString());
    expect(await rows()).toEqual([]);
  });

  it("counts no failure, and logs no attempt, against an intent queued while the failed one was on the wire", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = [503];
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    duringPost = async () => {
      duringPost = null;
      await outbox.enqueueCrm("m_1", "org_codefox_ai", "deleted", at(0));
    };
    const result = await outbox.drainCrmOutbox({ now: at(0), limit: 1 });

    expect(posts).toHaveLength(1);
    expect(result).toMatchObject({ failed: 0, delivered: 0 });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("attempt 1 of 20"));
    expect(await row("m_1")).toMatchObject({
      kind: "deleted",
      attempts: 0,
      last_error: null,
      emitted_at: at(1).toISOString(),
      next_attempt_at: at(0).toISOString(),
    });
  });

  it("runs one drain at a time: a second call joins the first rather than sending twice", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    const first = outbox.drainCrmOutbox({ now: at(0) });
    const second = outbox.drainCrmOutbox({ now: at(0) });
    expect(second).toBe(first);
    await first;
    expect(posts).toHaveLength(1);
  });

  it("forgets the row when the bridge was switched off since it was queued", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    delete process.env.CRM_WEBHOOK_URL;
    await outbox.drainCrmOutbox({ now: at(0) });
    expect(posts).toHaveLength(0);
    expect(await rows()).toEqual([]);
  });

  it("does not hold a row whose event cannot be built for longer than one attempt", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    // Production with no public URL: a link to localhost is refused.
    vi.stubEnv("NODE_ENV", "production");
    for (const k of ["APP_URL", "AUTH_URL", "PUBLIC_BASE_URL"]) vi.stubEnv(k, "");
    try {
      await outbox.drainCrmOutbox({ now: at(0) });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(posts).toHaveLength(0);
    expect(await row("m_1")).toMatchObject({ attempts: 1, last_error: "build_failed" });
  });
});

describe("scoped export", () => {
  const owner = { id: "u_owner", email: "owner@codefox.ai", role: "member", status: "active" };
  const stranger = { id: "u_x", email: "x@codefox.ai", role: "member", status: "active" };
  beforeEach(() => {
    process.env.CRM_WEBHOOK_SCOPED = "1";
    mem.listMembers = async () => [owner, stranger];
  });

  it("sends a private meeting naming exactly who may read it", async () => {
    await seed("m_1", { visibility: "private", invitedAttendees: [] });
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });

    const event = meetingEnhancedSchema.parse(JSON.parse(posts[0]!.body));
    expect(event).toMatchObject({ visibility: "private", viewerEmails: ["owner@codefox.ai"] });
    expect(await rows()).toEqual([]);
  });

  it("reads the viewers at send time, so a narrowing queued later wins", async () => {
    const m = await seed("m_1", {
      visibility: "private",
      invitedAttendees: [],
      sharedWith: ["x@codefox.ai"],
    });
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await db.upsertMeeting({ ...m, sharedWith: [] });
    await outbox.drainCrmOutbox({ now: at(0) });

    expect(JSON.parse(posts[0]!.body).viewerEmails).toEqual(["owner@codefox.ai"]);
  });

  it("withdraws, sending no content, when nobody may read it", async () => {
    mem.listMembers = async () => [stranger];
    await seed("m_1", { visibility: "private", invitedAttendees: [] });
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });

    expect(meetingDeletedSchema.parse(JSON.parse(posts[0]!.body)).id).toBe("m_1");
    expect(posts[0]!.body).not.toContain("Scoping call");
  });

  it("withdraws when the viewers cannot be read, rather than leave a wider list standing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mem.listMembers = async () => {
      throw new Error("members down");
    };
    await seed("m_1", { visibility: "private", invitedAttendees: [] });
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });

    expect(meetingDeletedSchema.parse(JSON.parse(posts[0]!.body)).id).toBe("m_1");
  });

  it("withdraws a meeting that no longer exists, without FOLLOW_VISIBILITY", async () => {
    await outbox.enqueueCrm("m_gone", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });
    expect(meetingDeletedSchema.parse(JSON.parse(posts[0]!.body)).id).toBe("m_gone");
  });

  it("leaves an org meeting's event as it was", async () => {
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    await outbox.drainCrmOutbox({ now: at(0) });
    const body = JSON.parse(posts[0]!.body);
    expect("visibility" in body).toBe(false);
    expect("viewerEmails" in body).toBe(false);
  });

  it("backfills meetings at every rung", async () => {
    await seed("m_org");
    await seed("m_private", { visibility: "private" });
    await seed("m_admins", { visibility: "admins" });
    await outbox.enqueueCrmBackfill({ now: at(0) });
    expect((await rows()).map((r) => r.meeting_id)).toEqual(["m_admins", "m_org", "m_private"]);
  });

  it("backfills only org meetings when it is off", async () => {
    delete process.env.CRM_WEBHOOK_SCOPED;
    await seed("m_org");
    await seed("m_private", { visibility: "private" });
    await outbox.enqueueCrmBackfill({ now: at(0) });
    expect((await rows()).map((r) => r.meeting_id)).toEqual(["m_org"]);
  });
});

describe("what the outbox holds", () => {
  it("is ids, codes and times: no column can hold an event or transcript text", async () => {
    const columns = await raw<{ column_name: string }[]>`
      select column_name from information_schema.columns where table_name = 'crm_outbox' order by ordinal_position`;
    expect(columns.map((c) => c.column_name)).toEqual([
      "meeting_id",
      "org_id",
      "kind",
      "emitted_at",
      "attempts",
      "next_attempt_at",
      "last_error",
      "failed_at",
      "created_at",
      "updated_at",
    ]);
  });

  it("holds none of the meeting's content, before or after a failed attempt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answers = [502];
    await seed("m_1");
    await outbox.enqueueCrm("m_1", "org_codefox_ai", "enhanced", at(0));
    const before = await raw<{ r: string }[]>`select crm_outbox::text as r from crm_outbox`;
    await outbox.drainCrmOutbox({ now: at(0) });
    const after = await raw<{ r: string }[]>`select crm_outbox::text as r from crm_outbox`;

    expect(posts[0]!.body).toContain(TRANSCRIPT_LINE);
    for (const { r } of [...before, ...after]) {
      expect(r).not.toContain("settlement");
      expect(r).not.toContain("Scoping call");
      expect(r).not.toContain("fixed-scope");
    }
  });
});

describe("backfill", () => {
  it("queues every org-shared meeting with notes, across orgs, and nothing else", async () => {
    await seed("m_org");
    await seed("m_other_org", { orgId: "org_acme_com" });
    await seed("m_no_notes", { summary: null });
    await seed("m_private", { visibility: "private" });
    await seed("m_admins", { visibility: "admins" });
    await seed("m_legacy", { orgId: undefined });

    expect(await outbox.enqueueCrmBackfill({ now: at(0) })).toBe(3);
    expect((await rows()).map((r) => [r.meeting_id, r.org_id, r.kind])).toEqual([
      ["m_legacy", "org_codefox_ai", "enhanced"],
      ["m_org", "org_codefox_ai", "enhanced"],
      ["m_other_org", "org_acme_com", "enhanced"],
    ]);
  });

  it("reads visibility the way the live push does, so a value off the ladder counts as org", async () => {
    // The column is `not null`, so a pre-column row cannot be NULL here; what
    // can reach it is a string the ladder does not know, which visibilityOf
    // (and so the live push) folds to `org`.
    const { visibilityOf } = await import("./types");
    await seed("m_unknown");
    await raw`update meetings set visibility = 'everyone' where id = 'm_unknown'`;
    const stored = (await db.getMeetingById("m_unknown"))!;
    expect(visibilityOf(stored)).toBe("org");

    expect(await outbox.enqueueCrmBackfill({ now: at(0) })).toBe(1);
    expect((await rows()).map((r) => r.meeting_id)).toEqual(["m_unknown"]);
  });

  it("re-arms a withdrawal that gave up, which the selection cannot see", async () => {
    await outbox.enqueueCrm("m_gone", "org_codefox_ai", "deleted", at(0));
    await raw`update crm_outbox set attempts = 20, last_error = 'HTTP 503', failed_at = ${at(HOUR).toISOString()}`;

    expect(await outbox.enqueueCrmBackfill({ since: "2026-09-01", now: at(2 * HOUR) })).toBe(1);
    expect(await row("m_gone")).toMatchObject({
      kind: "deleted",
      attempts: 0,
      last_error: null,
      failed_at: null,
      next_attempt_at: at(2 * HOUR).toISOString(),
    });
  });

  it("takes only meetings that started on or after `since`", async () => {
    await seed("m_old", { startedAt: "2026-08-31T23:59:59.000Z" });
    await seed("m_new", { startedAt: "2026-09-01T00:00:00.000Z" });
    expect(await outbox.enqueueCrmBackfill({ since: "2026-09-01", now: at(0) })).toBe(1);
    expect((await rows()).map((r) => r.meeting_id)).toEqual(["m_new"]);
  });
});

/**
 * notifyCrm with a database: the intent lands in the outbox first, and the
 * drain it starts (on the real clock) sends it without the caller waiting.
 */
describe("through lib/crm-notify", () => {
  it("queues, then sends straight away", async () => {
    const m = await seed("m_1");
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm((await db.getMeetingById(m.id))!);
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    expect(meetingEnhancedSchema.parse(JSON.parse(posts[0]!.body)).id).toBe("m_1");
    await vi.waitFor(async () => expect(await rows()).toEqual([]));
    // Let the drain this started finish before the database goes.
    await outbox.drainCrmOutbox();
  });

  it("holds an edit's push a minute, gathering the edits made in it, then sends one, as the meeting ends up", async () => {
    const before = (await db.getMeetingById((await seed("m_1")).id))!;
    const { notifyCrmUpdated } = await import("./crm-notify");

    const typed = { ...before, title: "Audit kick" };
    await db.upsertMeeting(typed);
    const t0 = Date.now();
    await notifyCrmUpdated(before, typed);
    const held = Date.parse((await row("m_1"))!.next_attempt_at);
    expect(held).toBeGreaterThanOrEqual(t0 + 60_000);

    const final = { ...typed, title: "Audit kickoff", speakerNames: { Zoltan: "Zoltan Lund" } };
    await db.upsertMeeting(final);
    await notifyCrmUpdated(typed, final);
    // The second edit joins the first's push rather than putting it off.
    expect(Date.parse((await row("m_1"))!.next_attempt_at)).toBe(held);

    // Nothing was started, and a drain before it is due sends nothing.
    expect(await outbox.drainCrmOutbox({ now: new Date(held - 1) })).toMatchObject({ delivered: 0 });
    expect(posts).toHaveLength(0);

    await outbox.drainCrmOutbox({ now: new Date(held) });
    expect(posts).toHaveLength(1);
    const event = meetingEnhancedSchema.parse(JSON.parse(posts[0]!.body));
    expect(event.title).toBe("Audit kickoff");
    expect(event.transcript).toBe(`Zoltan Lund: ${TRANSCRIPT_LINE}`);
    expect(await rows()).toEqual([]);
  });
});
