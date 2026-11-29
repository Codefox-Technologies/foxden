import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./bot/fleet", () => ({
  botServiceUrls: () => ["http://bot-service:4000"],
  pickInstances: async () => ["http://bot-service:4000"],
  pickDispatch: async () => ({ urls: ["http://bot-service:4000"], allBusy: false }),
}));

/**
 * The playground's notetaker limits at the dispatch seam (lib/bot.ts
 * `createBot`, lib/meeting-dispatch.ts): the per-call cap travels to the
 * bot-service, and a person's second notetaker is refused with words the
 * dialog and the MCP tool show. The in-memory store, so no database: the
 * in-flight slot is what refuses here; lib/playground.pg.test.ts covers the
 * database half.
 */

const { createBot } = await import("./bot");
const { dispatchNewMeeting } = await import("./meeting-dispatch");
const { PlaygroundBotLimitError } = await import("./playground-limits");

const ORIGINAL_ENV = { ...process.env };
const WS = "pg_44444444-4444-4444-8444-444444444444";

function env(playground: boolean) {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.DATABASE_URL;
  process.env.PUBLIC_BASE_URL = "http://app:3000";
  process.env.APP_URL = "https://203.0.113.212:8441";
  process.env.BOT_SERVICE_URL = "http://bot-service:4000";
  if (playground) {
    Object.assign(process.env, {
      PLAYGROUND_MODE: "on",
      PLAYGROUND_RETENTION_DAYS: "14",
      PLAYGROUND_MAX_MEETING_MINUTES: "45",
      PLAYGROUND_AI_DAILY_LIMIT: "20",
    });
  }
}

let bodies: Record<string, unknown>[];
beforeEach(() => {
  (globalThis as { __playgroundDispatches?: Map<string, unknown> }).__playgroundDispatches?.clear();
  bodies = [];
  let n = 0;
  vi.stubGlobal("fetch", async (_input: string | URL, init?: RequestInit) => {
    bodies.push(init?.body ? JSON.parse(String(init.body)) : {});
    return new Response(JSON.stringify({ id: `bot_${++n}` }), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("createBot on the playground", () => {
  it("sends the per-call cap to the bot-service", async () => {
    env(true);
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Sync", orgId: WS });
    expect(bodies[0]?.maxMeetingSec).toBe(45 * 60);
  });

  it("refuses a person's second notetaker, and another person's goes", async () => {
    env(true);
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Sync", orgId: WS });
    await expect(
      createBot("https://meet.google.com/xyz-defg-hij", { meetingId: "m_2", meetingTitle: "Other", orgId: WS }),
    ).rejects.toThrow(PlaygroundBotLimitError);
    expect(bodies).toHaveLength(1);
    await createBot("https://meet.google.com/xyz-defg-hij", {
      meetingId: "m_3",
      meetingTitle: "Theirs",
      orgId: "pg_55555555-5555-4555-8555-555555555555",
    });
    expect(bodies).toHaveLength(2);
  });

  it("refuses a dispatch with no workspace rather than counting it against nobody", async () => {
    env(true);
    await expect(createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Sync" })).rejects.toThrow(
      PlaygroundBotLimitError,
    );
  });

  it("says the refusal in the dispatch result the dialog and MCP read", async () => {
    env(true);
    const caller = { userId: "u_1", orgId: WS };
    const first = await dispatchNewMeeting(caller, { meetingUrl: "https://meet.google.com/abc-defg-hij" });
    expect(first.ok).toBe(true);
    const second = await dispatchNewMeeting(caller, { meetingUrl: "https://meet.google.com/xyz-defg-hij" });
    expect(second).toMatchObject({ ok: false, status: 429, reason: "playground_limit" });
    if (!second.ok) expect(second.error).toMatch(/one notetaker per person/);
  });
});

describe("createBot off the playground", () => {
  it("sends no cap and holds nobody to one notetaker", async () => {
    env(false);
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Sync", orgId: WS });
    await createBot("https://meet.google.com/xyz-defg-hij", { meetingId: "m_2", meetingTitle: "Other", orgId: WS });
    expect(bodies).toHaveLength(2);
    expect(bodies.every((b) => !("maxMeetingSec" in b))).toBe(true);
  });
});
