import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The Foxden playground's guardrails against a real Postgres (tests/pg.ts):
 * personal workspaces, the install-wide and invitation refusals, one
 * notetaker per person, the retention sweep and the daily AI allowance.
 *
 * Every route here resolves its caller through `getSessionCtx`, stubbed to a
 * playground workspace admin who is not one of the box's operators, which is
 * what every stranger with a free Cloud account is.
 */

const session = vi.hoisted(() => ({
  ctx: null as null | { userId: string; orgId: string; role: "admin" | "member"; email: string },
}));
vi.mock("./auth", () => ({ getSessionCtx: async () => session.ctx }));

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();

const PLAYGROUND_ENV = {
  PLAYGROUND_MODE: "on",
  PLAYGROUND_RETENTION_DAYS: "14",
  PLAYGROUND_MAX_MEETING_MINUTES: "45",
  PLAYGROUND_AI_DAILY_LIMIT: "3",
  CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/playground",
  ADMIN_EMAILS: "operator@codefox.ai",
};
const saved: Record<string, string | undefined> = {};
for (const key of [...Object.keys(PLAYGROUND_ENV), "AUTH_SECRET"]) saved[key] = process.env[key];
process.env.AUTH_SECRET ??= "recall-playground-test-secret-xxxxxxxxxxxx";

function playground(on: boolean) {
  for (const [key, value] of Object.entries(PLAYGROUND_ENV)) {
    if (on) process.env[key] = value;
    else delete process.env[key];
  }
}

const { applySchema, getDb, upsertMeeting } = await import("./db");
const { admitIdentity } = await import("./admission");
const limits = await import("./playground-limits");
type PlaygroundBotSlot = import("./playground-limits").PlaygroundBotSlot;
const { sweepExpiredPlaygroundMeetings } = await import("./playground-retention");
const { botOperatorRefusal } = await import("./bot-operator");
const { membersToolset } = await import("./mcp-members");
const { settingsToolset } = await import("./mcp-settings");
const { PLAYGROUND_INSTALL_REFUSAL, PLAYGROUND_INVITE_REFUSAL } = await import("./playground");
const MAX_MEETING_SEC = 45 * 60;
const clearFlights = () => (globalThis as { __playgroundDispatches?: Map<string, unknown> }).__playgroundDispatches?.clear();

await applySchema();

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await testDb.drop();
});

const WS_A = "pg_11111111-1111-4111-8111-111111111111";
const WS_B = "pg_22222222-2222-4222-8222-222222222222";
const WS_C = "pg_33333333-3333-4333-8333-333333333333";

async function reset(): Promise<void> {
  const db = getDb()!;
  await db`delete from meetings`;
  await db`delete from bookings`;
  await db`delete from booking_types`;
  await db`delete from notifications`;
  await db`delete from users`;
  await db`delete from user_invites`;
  await db`delete from organizations`;
  await db`delete from playground_ai_calls`;
  clearFlights();
}

beforeEach(async () => {
  playground(true);
  session.ctx = null;
  await reset();
});
afterEach(() => playground(false));

const noLink = vi.fn(async () => {});

async function signIn(email: string, orgId: string | undefined, name = "Someone") {
  return admitIdentity({ email, name, orgId }, noLink);
}

async function org(id: string) {
  const [row] = await getDb()!<{ id: string; domain: string; name: string }[]>`
    select id, domain, name from organizations where id = ${id}`;
  return row ?? null;
}

describe("a playground sign-in", () => {
  it("files the person in their own workspace, as its manager", async () => {
    const result = await signIn("ada@gmail.com", WS_A, "Ada");
    expect(result).toMatchObject({ ok: true, user: { orgId: WS_A, role: "admin", email: "ada@gmail.com" } });
    expect(await org(WS_A)).toEqual({ id: WS_A, domain: `${WS_A}.playground.invalid`, name: "Ada's workspace" });
  });

  it("gives two gmail.com people two workspaces, and no gmail.com org", async () => {
    const a = await signIn("ada@gmail.com", WS_A);
    const b = await signIn("bob@gmail.com", WS_B);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.user.orgId).toBe(WS_A);
    expect(b.user.orgId).toBe(WS_B);
    const rows = await getDb()!<{ id: string }[]>`select id from organizations order by id`;
    expect(rows.map((r) => r.id)).toEqual([WS_A, WS_B]);
  });

  it("keeps a returning person in the workspace they already have", async () => {
    await signIn("ada@gmail.com", WS_A);
    const again = await signIn("ada@gmail.com", WS_C, "Ada Again");
    expect(again).toMatchObject({ ok: true, user: { orgId: WS_A, role: "admin" } });
    expect(await org(WS_C)).toBeNull();
  });

  it("refuses an assertion with no personal workspace id, and writes nothing", async () => {
    for (const orgId of [undefined, "org_gmail_com", "acct_123", "pg_nope"]) {
      expect(await signIn("eve@gmail.com", orgId)).toEqual({ ok: false, reason: "access_denied" });
    }
    const [count] = await getDb()!<{ n: number }[]>`select count(*)::int as n from users`;
    expect(count?.n).toBe(0);
  });

  it("off the playground, the same sign-in lands where it always did", async () => {
    playground(false);
    const result = await signIn("ada@gmail.com", WS_A);
    expect(result).toMatchObject({ ok: true, user: { orgId: WS_A, role: "member" } });
    // The domain org path: no synthetic domain.
    expect((await org(WS_A))?.domain).toBe("gmail.com");
  });
});

const stranger = { userId: "u_ada", orgId: WS_A, role: "admin" as const, email: "ada@gmail.com" };
const operator = { userId: "u_op", orgId: WS_B, role: "admin" as const, email: "operator@codefox.ai" };

async function seedUsers() {
  const db = getDb()!;
  await db`insert into organizations ${db([
    { id: WS_A, domain: `${WS_A}.playground.invalid`, name: "Ada" },
    { id: WS_B, domain: `${WS_B}.playground.invalid`, name: "Op" },
  ])}`;
  await db`insert into users ${db([
    { id: stranger.userId, email: stranger.email, name: "Ada", org_id: WS_A, role: "admin" },
    { id: operator.userId, email: operator.email, name: "Op", org_id: WS_B, role: "admin" },
  ])}`;
}

async function status(response: Response) {
  return { status: response.status, body: (await response.json()) as { error?: string } };
}

const jsonRequest = (body: unknown) =>
  new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("deployment-wide powers on the playground", () => {
  beforeEach(seedUsers);

  it("installWideRefusal: operators only, and nobody refused off the playground", () => {
    expect(limits.installWideRefusal(stranger)).toBe(PLAYGROUND_INSTALL_REFUSAL);
    expect(limits.installWideRefusal(operator)).toBeNull();
    playground(false);
    expect(limits.installWideRefusal(stranger)).toBeNull();
  });

  it("refuses a manager the install config, updates, fleet, setup check and Connect", async () => {
    session.ctx = stranger;
    const config = await import("../app/api/settings/config/route");
    const updates = await import("../app/api/settings/updates/route");
    const fleet = await import("../app/api/settings/fleet/route");
    const onboarding = await import("../app/api/settings/onboarding/route");
    const connect = await import("../app/api/connect/route");
    const authz = await import("../app/api/connect/authz/route");
    const responses = [
      await config.GET(),
      await config.PATCH(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify({ key: "ADMIN_EMAILS", value: "ada@gmail.com" }) })),
      await updates.GET(),
      await updates.POST(jsonRequest({})),
      await updates.PATCH(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify({ autoUpdate: true }) })),
      await fleet.GET(),
      await onboarding.GET(),
      await connect.GET(),
      await connect.POST(jsonRequest({ action: "start" })),
    ];
    for (const response of responses) {
      const { status: code, body } = await status(response);
      expect(code).toBe(403);
      expect(body.error).toBe(PLAYGROUND_INSTALL_REFUSAL);
    }
    expect((await authz.GET()).status).toBe(403);
    // Nothing was written: ADMIN_EMAILS is not the stranger's to extend.
    const [secret] = await getDb()!<{ n: number }[]>`select count(*)::int as n from app_secrets`;
    expect(secret?.n).toBe(0);
  });

  it("lets an operator through the same gate", async () => {
    session.ctx = operator;
    const config = await import("../app/api/settings/config/route");
    expect((await config.GET()).status).toBe(200);
    expect(await botOperatorRefusal(operator)).toBeNull();
  });

  it("refuses bot operator powers even when the stranger's is the only workspace", async () => {
    const db = getDb()!;
    await db`delete from users where id = ${operator.userId}`;
    await db`delete from organizations where id = ${WS_B}`;
    expect(await botOperatorRefusal(stranger)).toBe(PLAYGROUND_INSTALL_REFUSAL);
    playground(false);
    // Off the playground a one-org box's admin is its operator, as before.
    expect(await botOperatorRefusal(stranger)).toBeNull();
  });

  it("refuses the MCP install tools and hides the install fields from get_settings", async () => {
    const mcp = { ...stranger, clientName: "test", tokenId: "tok" };
    const tool = (name: string) => settingsToolset.find((t) => t.def.name === name)!.handler;
    const setConfig = await tool("set_install_config")(mcp, { key: "ADMIN_EMAILS", value: "ada@gmail.com" });
    expect(setConfig.isError).toBe(true);
    expect(JSON.stringify(setConfig.content)).toContain("operators");
    const fleet = await tool("get_fleet_health")(mcp, {});
    expect(fleet.isError).toBe(true);
    const settings = await tool("get_settings")(mcp, {});
    const text = (settings.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text).install).toEqual({ canEdit: false, note: PLAYGROUND_INSTALL_REFUSAL });
  });

  it("refuses invitations, in the app and over MCP, and Admin's too", async () => {
    session.ctx = stranger;
    const members = await import("../app/api/settings/members/route");
    const invited = await status(await members.POST(jsonRequest({ email: "friend@gmail.com" })));
    expect(invited).toEqual({ status: 403, body: { error: PLAYGROUND_INVITE_REFUSAL } });

    const mcp = { ...stranger, clientName: "test", tokenId: "tok" };
    const invite = membersToolset.find((t) => t.def.name === "invite_member")!.handler;
    const result = await invite(mcp, { email: "friend@gmail.com" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Playground workspaces are personal");

    const [count] = await getDb()!<{ n: number }[]>`select count(*)::int as n from user_invites`;
    expect(count?.n).toBe(0);
  });
});

function meeting(id: string, orgId: string, over: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id,
    orgId,
    createdBy: "u_x",
    title: `Meeting ${id}`,
    platform: "google_meet" as const,
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    botDispatchedAt: now,
    startedAt: now,
    durationSec: 0,
    status: "in_call" as const,
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

describe("one notetaker per person", () => {
  it("lets the first one go and refuses a second, naming where the first is", async () => {
    await upsertMeeting(meeting("m_live", WS_A));
    await expect(limits.claimPlaygroundBotSlot(WS_A, "m_new")).rejects.toThrow(/already in "Meeting m_live"/);
    // Another person is not held to Ada's notetaker.
    const other = await limits.claimPlaygroundBotSlot(WS_B, "m_b");
    expect(other).not.toBeNull();
  });

  it("does not count the meeting's own bot (a retry or rejoin), a finished one, or one past the cap", async () => {
    await upsertMeeting(meeting("m_same", WS_A));
    expect(await limits.claimPlaygroundBotSlot(WS_A, "m_same")).not.toBeNull();
    clearFlights();

    await upsertMeeting(meeting("m_same", WS_A, { status: "done" }));
    expect(await limits.claimPlaygroundBotSlot(WS_A, "m_other")).not.toBeNull();
    clearFlights();

    const longAgo = new Date(Date.now() - (MAX_MEETING_SEC + 20 * 60) * 1000).toISOString();
    await upsertMeeting(meeting("m_wedged", WS_A, { status: "in_call", botDispatchedAt: longAgo, startedAt: longAgo }));
    expect(await limits.claimPlaygroundBotSlot(WS_A, "m_third")).not.toBeNull();
  });

  it("refuses a second dispatch racing the first, until the first is settled", async () => {
    const [first, second] = await Promise.allSettled([
      limits.claimPlaygroundBotSlot(WS_A, "m_1"),
      limits.claimPlaygroundBotSlot(WS_A, "m_2"),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    // A failed dispatch hands the slot straight back.
    (first as PromiseFulfilledResult<PlaygroundBotSlot>).value.settle(false);
    const third = await limits.claimPlaygroundBotSlot(WS_A, "m_3");
    expect(third).not.toBeNull();
    // A successful one holds it until its row is written and visible.
    third!.settle(true);
    await expect(limits.claimPlaygroundBotSlot(WS_A, "m_4")).rejects.toThrow(limits.PlaygroundBotLimitError);
  });

  it("is not there at all off the playground", async () => {
    playground(false);
    await upsertMeeting(meeting("m_live", WS_A));
    expect(await limits.claimPlaygroundBotSlot(WS_A, "m_new")).toBeNull();
    expect(limits.playgroundMaxMeetingSec()).toBeUndefined();
  });

  it("caps each notetaker at PLAYGROUND_MAX_MEETING_MINUTES", () => {
    expect(limits.playgroundMaxMeetingSec()).toBe(45 * 60);
  });
});

describe("the retention sweep", () => {
  const DAY = 24 * 60 * 60_000;
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

  async function seedMeetings() {
    await upsertMeeting(meeting("m_old", WS_A, { status: "done", startedAt: at(15), botId: "bot_old" }));
    await upsertMeeting(meeting("m_fresh", WS_A, { status: "done", startedAt: at(13), botId: "bot_fresh" }));
    await upsertMeeting(meeting("m_old_b", WS_B, { status: "failed", startedAt: at(40), botId: null }));
    // Live, however old its row says it is: left for the next pass, as Delete refuses it.
    await upsertMeeting(meeting("m_old_live", WS_B, { status: "in_call", startedAt: at(20), botId: "bot_live" }));
    const db = getDb()!;
    await db`insert into transcript_segments (meeting_id, seg_id, t, speaker, text)
             values ('m_old', 's1', 1, 'Ada', 'hello'), ('m_fresh', 's1', 1, 'Ada', 'hi')`;
    await db`insert into playground_ai_calls (org_id, day, calls)
             values (${WS_A}, ${at(5).slice(0, 10)}, 3), (${WS_A}, ${at(0).slice(0, 10)}, 1)`;
  }

  async function ids(table: "meetings" | "transcript_segments") {
    const db = getDb()!;
    const rows =
      table === "meetings"
        ? await db<{ id: string }[]>`select id from meetings order by id`
        : await db<{ id: string }[]>`select meeting_id as id from transcript_segments order by meeting_id`;
    return rows.map((r) => r.id);
  }

  it("deletes meetings past PLAYGROUND_RETENTION_DAYS with their transcripts, and nothing newer or live", async () => {
    await seedMeetings();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const pass = await sweepExpiredPlaygroundMeetings();
    expect(pass).toEqual({ deleted: 2, failed: 0 });
    expect(await ids("meetings")).toEqual(["m_fresh", "m_old_live"]);
    expect(await ids("transcript_segments")).toEqual(["m_fresh"]);
    const counts = await getDb()!<{ day: string }[]>`select day from playground_ai_calls`;
    expect(counts.map((c) => c.day)).toEqual([at(0).slice(0, 10)]);
  });

  it("does nothing off the playground", async () => {
    await seedMeetings();
    playground(false);
    expect(await sweepExpiredPlaygroundMeetings()).toEqual({ deleted: 0, failed: 0 });
    expect(await ids("meetings")).toHaveLength(4);
  });
});

describe("the daily AI allowance", () => {
  const charge = (orgId: string | null, now?: Date) => limits.withAiPrincipal(orgId, () => limits.chargePlaygroundAiCall(now));

  it("allows PLAYGROUND_AI_DAILY_LIMIT calls per workspace per UTC day, then refuses", async () => {
    for (let i = 0; i < 3; i++) await charge(WS_A);
    await expect(charge(WS_A)).rejects.toThrow("playground_ai_daily_limit:3");
    // Another person has their own allowance.
    await expect(charge(WS_B)).resolves.toBeUndefined();
    // Tomorrow (UTC) starts again.
    await expect(charge(WS_A, new Date(Date.now() + 24 * 60 * 60_000))).resolves.toBeUndefined();
  });

  it("never lets concurrent calls overrun the limit", async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => charge(WS_A)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    const [row] = await getDb()!<{ calls: number }[]>`select calls from playground_ai_calls where org_id = ${WS_A}`;
    expect(row?.calls).toBe(3);
  });

  it("refuses a call nothing charged to a workspace", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(limits.chargePlaygroundAiCall()).rejects.toThrow(limits.PLAYGROUND_AI_UNATTRIBUTED_CODE);
    await expect(charge(null)).rejects.toThrow(limits.PLAYGROUND_AI_UNATTRIBUTED_CODE);
  });

  it("refuses everything at a limit of 0", async () => {
    process.env.PLAYGROUND_AI_DAILY_LIMIT = "0";
    await expect(charge(WS_A)).rejects.toThrow("playground_ai_daily_limit:0");
  });

  it("counts nothing off the playground", async () => {
    playground(false);
    await expect(limits.chargePlaygroundAiCall()).resolves.toBeUndefined();
    const [count] = await getDb()!<{ n: number }[]>`select count(*)::int as n from playground_ai_calls`;
    expect(count?.n).toBe(0);
  });
});
