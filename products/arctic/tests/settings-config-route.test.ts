import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The install-config endpoint at its HTTP boundary.
 *
 * This route hands out and accepts the install's credentials, so what is worth
 * pinning here is exactly the security surface: that a member cannot read it
 * (not just cannot write it, unlike the branding route next door), that a
 * secret's value never appears in a response, and that the key being written
 * has to be one this app actually offers — otherwise the endpoint is an
 * arbitrary write into the encrypted secret store.
 *
 * The store is stubbed rather than backed by a temp DB: what is under test is
 * the boundary, and lib/app-config.store.test.ts already covers persistence.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  setConfig: vi.fn(),
  configStatus: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/app-config", () => ({
  setConfig: mocks.setConfig,
  configStatus: mocks.configStatus,
}));

const { GET, PATCH } = await import("@/app/api/settings/config/route");

const admin = { userId: "u_1", orgId: "org_a", role: "admin" as const, email: "boss@a.test" };
const member = { userId: "u_2", orgId: "org_a", role: "member" as const, email: "dev@a.test" };

const patch = (body: unknown) =>
  PATCH(
    new Request("http://app.test/api/settings/config", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  mocks.getSessionCtx.mockReset();
  mocks.setConfig.mockReset().mockResolvedValue(undefined);
  mocks.configStatus.mockReset().mockReturnValue([
    { key: "BOT_ZOOM_PASSWORD", label: "Bot Zoom password", secret: true, isSet: true, source: "settings" },
    { key: "SUPPORT_EMAIL", label: "Support address", secret: false, isSet: true, source: "env", value: "help@example.test" },
  ]);
});

describe("GET /api/settings/config", () => {
  it("refuses a caller with no session", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("refuses a MEMBER — unlike branding, reading this is managers only too", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await GET()).status).toBe(403);
  });

  it("never puts a secret's value in the response body", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    const body = await (await GET()).text();
    expect(body).toContain("BOT_ZOOM_PASSWORD");
    expect(body).not.toContain("pw_");
    // The non-secret half does round-trip, so the panel can show it.
    expect(body).toContain("help@example.test");
  });
});

describe("PATCH /api/settings/config", () => {
  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await patch({ BOT_RECORD_VIDEO: "1" })).status).toBe(403);
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("rejects a key that is not in the catalogue", async () => {
    // Without this the endpoint is an arbitrary write into app_secrets, and
    // DATABASE_URL is the one that would point the install at another database.
    mocks.getSessionCtx.mockResolvedValue(admin);
    const res = await patch({ DATABASE_URL: "postgres://evil/db" });
    expect(res.status).toBe(400);
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("validates the WHOLE patch before writing any of it", async () => {
    // A half-applied save leaves the install in a state the admin never asked
    // for and cannot see from the panel.
    mocks.getSessionCtx.mockResolvedValue(admin);
    const res = await patch({ BOT_RECORD_VIDEO: "1", NOT_A_KEY: "x" });
    expect(res.status).toBe(400);
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("rejects a value outside a field's options", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ BOT_RECORD_VIDEO: "carrier-pigeon" })).status).toBe(400);
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("saves a valid change, trimming what was pasted", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ BOT_ZOOM_PASSWORD: "  pw_new\n" })).status).toBe(200);
    expect(mocks.setConfig).toHaveBeenCalledWith("BOT_ZOOM_PASSWORD", "pw_new");
  });

  it("passes null straight through, so Reset means 'use the environment again'", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ BOT_ZOOM_PASSWORD: null })).status).toBe(200);
    expect(mocks.setConfig).toHaveBeenCalledWith("BOT_ZOOM_PASSWORD", null);
  });

  it("refuses an empty request rather than reporting a no-op as success", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({})).status).toBe(400);
  });

  it("refuses a sign-in field managed elsewhere, and writes nothing from a patch that carries one", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    process.env.ARCTIC_SIGN_IN_MANAGED_BY = "Foxden Cloud";
    try {
      const res = await patch({ BOT_RECORD_VIDEO: "1", AUTH_OIDC_ISSUER: "https://evil.example" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("Sign-in is managed in Foxden Cloud. Change it there.");
      expect(mocks.setConfig).not.toHaveBeenCalled();
    } finally {
      delete process.env.ARCTIC_SIGN_IN_MANAGED_BY;
    }
  });

  it("rejects a non-string value", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ BOT_ZOOM_PASSWORD: { toString: "nope" } })).status).toBe(400);
  });

  it("refuses an env-only sign-in change before writing any other field", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    const response = await patch({ BOT_RECORD_VIDEO: "1", AUTH_OIDC_ID: "cannot-apply-here" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("foxden config edit --product recall");
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("refuses a mail key with where it is set, and writes nothing from a patch that carries one", async () => {
    // lib/email.ts sends with the server's environment only, so a value saved
    // here was stored and never used. The key is no longer a field.
    mocks.getSessionCtx.mockResolvedValue(admin);
    for (const key of ["RESEND_API_KEY", "RESEND_FROM_EMAIL"]) {
      const res = await patch({ BOT_RECORD_VIDEO: "1", [key]: "some-value" });
      expect(res.status, key).toBe(409);
      expect((await res.json()).error, key).toBe(
        "Email is set on the server, not here. Use foxden config edit --product recall, then foxden restart --product recall.",
      );
      expect((await patch({ [key]: null })).status, key).toBe(409);
    }
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });

  it("refuses a retired AI key, connected to Manager or not, and writes nothing", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    for (const key of ["AI_MODEL_BEST", "ANTHROPIC_API_KEY", "AI_API_KEY", "AI_BASE_URL"]) {
      const res = await patch({ BOT_RECORD_VIDEO: "1", [key]: "some-value" });
      expect(res.status, key).toBe(400);
    }
    expect(mocks.setConfig).not.toHaveBeenCalled();
  });
});
