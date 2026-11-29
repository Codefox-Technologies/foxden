import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./pg";
import type { Meeting } from "@/lib/types";

/**
 * /api/cron/crm-backfill at its HTTP boundary, against a real Postgres: the
 * secret gate the calendar tick uses, and what it queues. Sending is the
 * outbox's (lib/crm-outbox.test.ts); here the drain it starts is only counted.
 */
const mocks = vi.hoisted(() => ({ kick: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/crm-outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm-outbox")>()),
  kickCrmDrain: mocks.kick,
}));

const ENVS = ["CRON_SECRET", "CRM_WEBHOOK_URL", "CRM_WEBHOOK_SECRET", "ALLOWED_EMAIL_DOMAINS"] as const;
const saved = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

const testDb = await createTestDatabase();
const db = await import("@/lib/db");
await db.applySchema();
const raw = db.getDb()!;
const { GET, POST } = await import("@/app/api/cron/crm-backfill/route");

afterAll(async () => {
  await testDb.drop();
  for (const k of ENVS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const call = (handler: (req: Request) => Promise<Response>, query = "", secret: string | null = "the-cron-secret") =>
  handler(
    new Request(`http://app.test/api/cron/crm-backfill${query}`, {
      method: "POST",
      headers: secret === null ? {} : { "x-cron-secret": secret },
    }),
  );

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_acme_com",
    createdBy: "u_owner",
    botId: null,
    visibility: "org",
    title: `Meeting ${id}`,
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-09-24T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: { tldr: "t", decisions: [], actionItems: [], topics: [] },
    transcript: [],
    ...over,
  };
}

const queued = async () =>
  (await raw<{ meeting_id: string; kind: string }[]>`select meeting_id, kind from crm_outbox order by meeting_id`).map(
    (r) => `${r.meeting_id}:${r.kind}`,
  );

beforeEach(async () => {
  mocks.kick.mockReset();
  await raw`delete from crm_outbox`;
  await raw`delete from meetings`;
  process.env.CRON_SECRET = "the-cron-secret";
  process.env.CRM_WEBHOOK_URL = "https://pmc.example.test/api/webhooks/acme-meet";
  process.env.CRM_WEBHOOK_SECRET = "crm-webhook-secret-value";
  process.env.ALLOWED_EMAIL_DOMAINS = "acme.com";
  await db.upsertMeeting(meeting("m_aug", { startedAt: "2026-08-20T09:00:00.000Z" }));
  await db.upsertMeeting(meeting("m_sep", { startedAt: "2026-09-02T09:00:00.000Z" }));
  await db.upsertMeeting(meeting("m_other_org", { orgId: "org_codefox_ai" }));
  await db.upsertMeeting(meeting("m_private", { visibility: "private" }));
  await db.upsertMeeting(meeting("m_admins", { visibility: "admins" }));
  await db.upsertMeeting(meeting("m_no_notes", { summary: null }));
});

describe("/api/cron/crm-backfill gate", () => {
  it("answers 503 when no CRON_SECRET is configured, rather than running open", async () => {
    delete process.env.CRON_SECRET;
    expect((await call(POST, "", "anything")).status).toBe(503);
    expect(await queued()).toEqual([]);
  });

  it("refuses a missing or wrong secret without queuing anything", async () => {
    expect((await call(POST, "", null)).status).toBe(403);
    expect((await call(POST, "", "nope")).status).toBe(403);
    expect((await call(GET, "", "the-cron")).status).toBe(403);
    expect(await queued()).toEqual([]);
    expect(mocks.kick).not.toHaveBeenCalled();
  });

  it("refuses while the bridge has nowhere to send", async () => {
    delete process.env.CRM_WEBHOOK_SECRET;
    const res = await call(POST);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("CRM_WEBHOOK_URL");
    expect(await queued()).toEqual([]);
  });

  it("refuses a since that is not a calendar day", async () => {
    for (const since of ["yesterday", "2026-9-1", "2026-02-30", "2026-09-01T00:00:00Z"]) {
      expect((await call(POST, `?since=${encodeURIComponent(since)}`)).status).toBe(400);
    }
    expect(await queued()).toEqual([]);
  });
});

describe("/api/cron/crm-backfill", () => {
  it("queues meeting.enhanced for every org-shared meeting with notes, across orgs, and starts a drain", async () => {
    const res = await call(POST);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enqueued: 3 });
    expect(await queued()).toEqual(["m_aug:enhanced", "m_other_org:enhanced", "m_sep:enhanced"]);
    expect(mocks.kick).toHaveBeenCalledTimes(1);
  });

  it("answers GET the same way, like the other cron routes", async () => {
    expect(await (await call(GET)).json()).toEqual({ enqueued: 3 });
  });

  it("takes only meetings that started on or after since", async () => {
    const res = await call(POST, "?since=2026-09-01");
    expect(await res.json()).toEqual({ enqueued: 2 });
    expect(await queued()).toEqual(["m_other_org:enhanced", "m_sep:enhanced"]);
  });
});
