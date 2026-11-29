import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The machine-to-machine config pull at its HTTP boundary.
 *
 * This endpoint hands out the notetaker's Google password to a caller with no
 * session, so the auth check IS the feature. The cases that matter are the ones where a mistake serves credentials to the wrong caller:
 * an unset secret defaulting open, and the allowlist leaking the app's own keys
 * to the fleet.
 */
const mocks = vi.hoisted(() => ({ config: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/app-config", () => ({ config: mocks.config }));

const { GET } = await import("@/app/api/bot-config/route");

const get = (secret?: string) =>
  GET(
    new Request("http://app.test/api/bot-config", {
      headers: secret === undefined ? {} : { "x-bot-secret": secret },
    }),
  );

beforeEach(() => {
  process.env.BOT_SERVICE_SECRET = "the-shared-secret";
  // Every catalogue key resolves to a value, so if the allowlist were wrong the
  // app's own keys would show up in the response and the test would catch it.
  mocks.config.mockReset().mockImplementation((k: string) => `value-of-${k}`);
});

describe("GET /api/bot-config", () => {
  it("refuses a caller with no secret", async () => {
    expect((await get()).status).toBe(401);
  });

  it("refuses a wrong secret", async () => {
    expect((await get("nope")).status).toBe(401);
  });

  it("refuses a secret that is a PREFIX of the real one", async () => {
    // The padded comparison must still fail on a length mismatch.
    expect((await get("the-shared")).status).toBe(401);
  });

  it("refuses EVERYONE when no secret is configured, rather than defaulting open", async () => {
    // An unset secret meaning "no auth required" would serve the bot's
    // credentials to anything that could reach the port.
    delete process.env.BOT_SERVICE_SECRET;
    expect((await get("anything")).status).toBe(401);
    expect((await get()).status).toBe(401);
  });

  it("returns only fields marked for the fleet — never the app's own AI keys", async () => {
    const res = await get("the-shared-secret");
    expect(res.status).toBe(200);
    const { env } = await res.json();

    expect(env.BOT_RECORD_VIDEO).toBe("value-of-BOT_RECORD_VIDEO");
    expect(env.BOT_GOOGLE_PASSWORD).toBe("value-of-BOT_GOOGLE_PASSWORD");
    expect(env.BOT_ZOOM_EMAIL).toBe("value-of-BOT_ZOOM_EMAIL");
    expect(env.BOT_ZOOM_PASSWORD).toBe("value-of-BOT_ZOOM_PASSWORD");
    // #1463: applied by the bot in the call, so it has to reach the fleet.
    expect(env.BOT_MEET_AUDIO_ONLY).toBe("value-of-BOT_MEET_AUDIO_ONLY");
    expect(env.BOT_HIDE_VIDEO_TILES).toBe("value-of-BOT_HIDE_VIDEO_TILES");
    // ARC-164: the capture-side STT conditioning and its kill switch.
    expect(env.BOT_AUDIO_CLEANUP).toBe("value-of-BOT_AUDIO_CLEANUP");
    // Meet captions as the transcript, and its kill switch.
    expect(env.BOT_MEET_CAPTIONS_PRIMARY).toBe("value-of-BOT_MEET_CAPTIONS_PRIMARY");
    // The app's own keys are not the bot's business: the allowlist is on
    // `botService`, not on secrecy.
    expect(env.AUTH_OIDC_SECRET).toBeUndefined();
    expect(env.RESEND_API_KEY).toBeUndefined();
  });

  it("reports managed only for a managed deployment", async () => {
    vi.stubEnv("ARCTIC_DEPLOYMENT", "");
    vi.stubEnv("CODEFOX_AUTH_ORIGIN", "");
    try {
      expect((await (await get("the-shared-secret")).json()).managed).toBe(false);
      vi.stubEnv("ARCTIC_DEPLOYMENT", "managed");
      expect((await (await get("the-shared-secret")).json()).managed).toBe(true);
      vi.stubEnv("ARCTIC_DEPLOYMENT", "selfhost");
      expect((await (await get("the-shared-secret")).json()).managed).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("omits a field that has no value rather than sending an empty string", async () => {
    mocks.config.mockImplementation((k: string) => (k === "BOT_RECORD_VIDEO" ? "1" : undefined));
    const { env } = await (await get("the-shared-secret")).json();
    expect(env).toEqual({ BOT_RECORD_VIDEO: "1" });
  });
});
