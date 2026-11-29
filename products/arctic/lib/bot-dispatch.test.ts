import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

// Same reason as bot-stop.test.ts: `import "server-only"` isn't resolvable under
// vitest; stub it rather than weaken the source guard.
vi.mock("server-only", () => ({}));

// The fleet picker phones real hosts if we don't stub it — force a single fake
// bot-service so we exercise dispatch logic, not the picker.
vi.mock("./bot/fleet", () => ({
  botServiceUrls: () => ["http://bot-service:4000"],
  pickInstances: async () => ["http://bot-service:4000"],
  pickDispatch: async () => ({ urls: ["http://bot-service:4000"], allBusy: false }),
}));

const { createBot } = await import("./bot");

const ORIGINAL_ENV = { ...process.env };

function envReset() {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.APP_URL;
  delete process.env.BOT_SERVICE_SECRET;
}

interface Dispatch {
  url: string;
  body: Record<string, unknown>;
}

/** Capture the POST body the app would send to bot-service. */
function stubBotServiceOK(): Dispatch[] {
  const seen: Dispatch[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    return new Response(JSON.stringify({ id: "bot_test123" }), { status: 200 });
  });
  return seen;
}

beforeEach(envReset);
afterEach(() => {
  vi.unstubAllGlobals();
  envReset();
});

describe("createBot — public app URL guardrails", () => {
  it("refuses to dispatch when PUBLIC_BASE_URL is an internal Docker hostname and APP_URL is unset", async () => {
    // Real prod-ish shape: internal hostname for the callback, nothing for the public URL.
    process.env.PUBLIC_BASE_URL = "http://app:3000";
    // APP_URL deliberately unset.
    stubBotServiceOK();
    await expect(
      createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" })
    ).rejects.toThrow(/APP_URL must be set/);
  });

  it("refuses to dispatch when APP_URL is also internal", async () => {
    process.env.PUBLIC_BASE_URL = "http://app:3000";
    process.env.APP_URL = "http://app:3000"; // operator error — copied the wrong var
    stubBotServiceOK();
    await expect(
      createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" })
    ).rejects.toThrow(/APP_URL must be set/);
  });

  it("refuses to dispatch when APP_URL points to a private IP", async () => {
    process.env.PUBLIC_BASE_URL = "http://app:3000";
    process.env.APP_URL = "http://10.0.0.42:3000";
    stubBotServiceOK();
    await expect(
      createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" })
    ).rejects.toThrow(/APP_URL must be set/);
  });

  it("dispatches when APP_URL is a public origin and threads it in the POST body", async () => {
    process.env.PUBLIC_BASE_URL = "http://app:3000";
    process.env.APP_URL = "https://recall.example.com";
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", {
      meetingId: "m_abc123def456",
      meetingTitle: "Weekly sync",
      visibility: "private",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("http://bot-service:4000/bots");
    expect(seen[0].body).toMatchObject({
      meetingId: "m_abc123def456",
      callbackUrl: "http://app:3000/api/webhooks/bot",
      appUrl: "https://recall.example.com",
      // Precomputed nice share URL — bot posts this verbatim on @recall link.
      shareUrl: "https://recall.example.com/m/weekly-sync-abc123def456",
      visibility: "private",
    });
  });

  it("defaults visibility to org when the app doesn't set it", async () => {
    process.env.PUBLIC_BASE_URL = "https://recall.example.com";
    // APP_URL absent but PUBLIC_BASE_URL is already public — dev shape.
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" });
    expect(seen[0].body.visibility).toBe("org");
    expect(seen[0].body.appUrl).toBe("https://recall.example.com");
  });

  it("permits localhost in dev (localhost IS the public URL there)", async () => {
    process.env.PUBLIC_BASE_URL = "http://localhost:3000";
    // Deliberately no APP_URL — dev flow should not require it.
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" });
    expect(seen[0].body.appUrl).toBe("http://localhost:3000");
  });

  // No database under vitest, so these resolve through the env fallback —
  // the same config() path a saved setting takes.
  it("omits recordingNotice by default, so the bot posts its own default notice", async () => {
    process.env.PUBLIC_BASE_URL = "https://recall.example.com";
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" });
    expect(seen[0].body).not.toHaveProperty("recordingNotice");
  });

  it("sends a manager's notice text, and an empty notice when it is turned off", async () => {
    process.env.PUBLIC_BASE_URL = "https://recall.example.com";
    process.env.BOT_RECORDING_NOTICE_TEXT = "Acme records this call. Stay on to consent.";
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" });
    expect(seen[0].body.recordingNotice).toBe("Acme records this call. Stay on to consent.");

    process.env.BOT_RECORDING_NOTICE = "off";
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_2", meetingTitle: "Weekly sync" });
    expect(seen[1].body.recordingNotice).toBe("");
  });

  it("permits a tunnel URL as the callback base", async () => {
    process.env.PUBLIC_BASE_URL = "https://acme.ngrok.app";
    const seen = stubBotServiceOK();
    await createBot("https://meet.google.com/abc-defg-hij", { meetingId: "m_1", meetingTitle: "Weekly sync" });
    expect(seen[0].body.appUrl).toBe("https://acme.ngrok.app");
  });
});
