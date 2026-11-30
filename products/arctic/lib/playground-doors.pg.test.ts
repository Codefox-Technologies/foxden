import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The doors the playground keeps shut (lib/playground.ts), against a real
 * Postgres: the notetaker's name and picture and the workspace's branding, the
 * in-meeting reminders and the public share links, each on every surface that
 * reaches it (page route, API route, MCP tool, library function) and each with
 * a row written before the mode was on, which must read as nothing.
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
const brand = await import("./org-brand");
const reminders = await import("./reminders");
const links = await import("./meeting-links");
const { settingsToolset } = await import("./mcp-settings");
const { recallToolset } = await import("./mcp-tools");
const {
  PLAYGROUND_NOTETAKER_REFUSAL,
  PLAYGROUND_PUBLIC_LINK_REFUSAL,
  PLAYGROUND_REMINDER_REFUSAL,
  PlaygroundClosedError,
} = await import("./playground");

await applySchema();

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await testDb.drop();
});

const WS = "pg_11111111-1111-4111-8111-111111111111";
const ada = { userId: "u_ada", orgId: WS, role: "admin" as const, email: "ada@gmail.com" };
const mcp = { ...ada, clientName: "test", tokenId: "tok" };

beforeEach(async () => {
  playground(true);
  session.ctx = ada;
  const db = getDb()!;
  await db`delete from meeting_reminders`;
  await db`delete from meeting_share_links`;
  await db`delete from org_branding`;
  await db`delete from meetings`;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${WS}, ${`${WS}.playground.invalid`}, 'Ada')`;
  await db`insert into users (id, email, name, org_id, role) values (${ada.userId}, ${ada.email}, 'Ada', ${WS}, 'admin')`;
});
afterEach(() => playground(false));

const settingsTool = (name: string) => settingsToolset.find((t) => t.def.name === name)!.handler;
const meetingTool = (name: string) => recallToolset.find((t) => t.def.name === name)!.handler;
const jsonRequest = (method: string, body: unknown) =>
  new Request("http://localhost/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const words = (r: { content: unknown }) => JSON.stringify(r.content);

function meeting(id: string) {
  const now = new Date().toISOString();
  return {
    id,
    orgId: WS,
    createdBy: ada.userId,
    title: "Weekly sync",
    platform: "google_meet" as const,
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    botDispatchedAt: now,
    startedAt: now,
    durationSec: 0,
    status: "done" as const,
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

describe("the notetaker and the workspace's branding are fixed", () => {
  it("the notetaker route refuses a rename and a new picture, and reads read-only", async () => {
    const route = await import("../app/api/settings/notetaker/route");
    for (const body of [{ botName: "Acme Legal" }, { botImage: "data:image/png;base64,AAAA" }, { botName: null }]) {
      const res = await route.PATCH(jsonRequest("PATCH", body));
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe(PLAYGROUND_NOTETAKER_REFUSAL);
    }
    const read = (await (await route.GET()).json()) as { canEdit: boolean; custom: { botName: boolean } };
    expect(read.canEdit).toBe(false);
    expect(read.custom.botName).toBe(false);
    expect(await brand.getOrgBranding(WS)).toBeNull();
  });

  it("the workspace branding route refuses, and reads read-only", async () => {
    const route = await import("../app/api/settings/branding/route");
    const res = await route.PATCH(jsonRequest("PATCH", { productName: "Acme" }));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe(PLAYGROUND_NOTETAKER_REFUSAL);
    expect(((await (await route.GET()).json()) as { canEdit: boolean }).canEdit).toBe(false);
  });

  it("over MCP, set_notetaker and set_workspace_branding refuse in words and save nothing", async () => {
    for (const [name, args] of [
      ["set_notetaker", { bot_name: "Acme Legal" }],
      ["set_notetaker", { picture: "data:image/png;base64,AAAA" }],
      ["set_workspace_branding", { product_name: "Acme" }],
    ] as const) {
      const r = await settingsTool(name)(mcp, args);
      expect(r.isError, name).toBe(true);
      expect(words(r)).toContain("fixed");
    }
    expect(await getDb()!`select 1 from org_branding`).toHaveLength(0);
  });

  it("the library refuses too, so a surface nobody guarded still cannot write", async () => {
    await expect(brand.setOrgBranding(WS, { botName: "Acme" }, ada.email)).rejects.toThrow(PlaygroundClosedError);
    await expect(brand.setOrgBranding(WS, { botImage: null }, ada.email)).rejects.toThrow(PLAYGROUND_NOTETAKER_REFUSAL);
    await expect(brand.setOrgBranding(WS, { productName: "Acme" }, ada.email)).rejects.toThrow(PlaygroundClosedError);
  });

  it("a name, picture and product name stored before the mode was on never reach a call", async () => {
    playground(false);
    await brand.setOrgBranding(WS, { botName: "Acme Legal", botImage: "data:image/png;base64,AAAA", productName: "Acme" }, ada.email);
    expect(await brand.orgBotIdentity(WS)).toMatchObject({ botName: "Acme Legal", custom: { botName: true } });
    playground(true);
    const identity = await brand.orgBotIdentity(WS);
    expect(identity.botImage).toBeNull();
    expect(identity.botName).not.toContain("Acme");
    expect(identity.custom).toEqual({ botName: false, botImage: false });
    expect((await brand.orgBrand(WS)).name).not.toBe("Acme");
  });

  it("off the playground, the same writes work as before", async () => {
    playground(false);
    const row = await brand.setOrgBranding(WS, { botName: "Acme Legal" }, ada.email);
    expect(row.botName).toBe("Acme Legal");
    const res = await (await import("../app/api/settings/notetaker/route")).PATCH(jsonRequest("PATCH", { botName: "Other" }));
    expect(res.status).toBe(200);
  });
});

describe("in-meeting reminders are off", () => {
  it("remind_in_meeting refuses in words and parks nothing", async () => {
    const r = await meetingTool("remind_in_meeting")(mcp, { text: "Ask about pricing" });
    expect(r.isError).toBe(true);
    expect(words(r)).toContain(PLAYGROUND_REMINDER_REFUSAL);
    expect(await getDb()!`select 1 from meeting_reminders`).toHaveLength(0);
    await expect(reminders.addReminder(ada, "x")).rejects.toThrow(PLAYGROUND_REMINDER_REFUSAL);
  });

  it("a reminder parked before the mode was on is never carried into a call", async () => {
    await upsertMeeting(meeting("m_rem"));
    playground(false);
    await reminders.addReminder(ada, "Ask about pricing");
    expect(await reminders.remindersForMeeting("m_rem")).toHaveLength(1);
    playground(true);
    expect(await reminders.remindersForMeeting("m_rem")).toEqual([]);
  });
});

describe("public share links are off", () => {
  it("the link route refuses to mint or change one, and reports none", async () => {
    await upsertMeeting(meeting("m_link"));
    const route = await import("../app/api/meetings/[id]/link/route");
    const ctx = { params: Promise.resolve({ id: "m_link" }) };
    for (const res of [await route.POST(jsonRequest("POST", {}), ctx), await route.PATCH(jsonRequest("PATCH", { expiresAt: null }), ctx)]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe(PLAYGROUND_PUBLIC_LINK_REFUSAL);
    }
    expect(((await (await route.GET(new Request("http://localhost/x"), ctx)).json()) as { link: unknown }).link).toBeNull();
    expect(await getDb()!`select 1 from meeting_share_links`).toHaveLength(0);
  });

  it("over MCP, create_meeting_link refuses in words, with or without rotate", async () => {
    await upsertMeeting(meeting("m_mcp"));
    for (const args of [{ meeting_id: "m_mcp" }, { meeting_id: "m_mcp", rotate: true }]) {
      const r = await meetingTool("create_meeting_link")(mcp, args);
      expect(r.isError).toBe(true);
      expect(words(r)).toContain(PLAYGROUND_PUBLIC_LINK_REFUSAL);
    }
    expect(await getDb()!`select 1 from meeting_share_links`).toHaveLength(0);
  });

  it("the library refuses, and a link minted before the mode was on resolves to nothing", async () => {
    await upsertMeeting(meeting("m_old"));
    await expect(links.createMeetingLink("m_old", ada.userId, null)).rejects.toThrow(PlaygroundClosedError);
    playground(false);
    const minted = (await links.createMeetingLink("m_old", ada.userId, null))!;
    expect(await links.resolveMeetingLink(minted.token)).toMatchObject({ meetingId: "m_old" });
    playground(true);
    expect(await links.resolveMeetingLink(minted.token)).toBeNull();
    expect(await links.getMeetingLink("m_old")).toBeNull();
    // The public page's recording route 404s on it.
    const recording = await import("../app/api/s/[token]/recording/route");
    const res = await recording.GET(new Request("http://localhost/x"), { params: Promise.resolve({ token: minted.token }) });
    expect(res.status).toBe(404);
  });
});
