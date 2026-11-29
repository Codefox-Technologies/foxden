import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The stored half of lib/app-config.ts, against a real Postgres database — the parts
 * the pure tests can't reach: that a value survives encryption round-trip, that
 * clearing and resetting are different acts, and that a secret's value never
 * appears in what the settings API would send to a browser.
 */
const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "test-secret-for-at-rest-encryption";

// The schema is applied by scripts/migrate.mjs at boot; here, directly.
const { applySchema, closeDb, deleteAppSecret, getDb, loadAppSecrets, setAppSecret } = await import("./db");
await applySchema();

const { config, configStatus, configWithSource, setConfig } = await import("./app-config");

afterAll(() => testDb.drop());
/** AI keys an older build let an admin save in Settings → Install. No longer in the catalogue, so straight from the store. */
const RETIRED_AI_SETTINGS = ["ANTHROPIC_API_KEY", "AI_API_KEY", "AI_BASE_URL", "AI_MODEL_FAST", "AI_MODEL_BEST", "AI_MODEL_REALTIME", "ANTHROPIC_MODEL"];

/** Mail keys an older build let an admin save. lib/email.ts never read them; the server's environment sends mail. */
const SERVER_MAIL_KEYS = ["RESEND_API_KEY", "RESEND_FROM_EMAIL"];

beforeEach(async () => {
  for (const k of ["BOT_ZOOM_PASSWORD", "SUPPORT_EMAIL"]) {
    delete process.env[k];
    await setConfig(k, null);
  }
  for (const k of [...RETIRED_AI_SETTINGS, ...SERVER_MAIL_KEYS]) {
    delete process.env[k];
    await deleteAppSecret(k);
  }
});

describe("setConfig / config", () => {
  it("round-trips a secret through encryption at rest", async () => {
    await setConfig("BOT_ZOOM_PASSWORD", "pw_live-value");
    expect(config("BOT_ZOOM_PASSWORD")).toBe("pw_live-value");
    expect(configWithSource("BOT_ZOOM_PASSWORD").source).toBe("settings");
  });

  it("stores it ENCRYPTED — the raw row must not contain the key", async () => {
    await setConfig("BOT_ZOOM_PASSWORD", "pw_should-not-appear");
    const [raw] = await getDb()!<{ value: string }[]>`
      select value from app_secrets where key = 'BOT_ZOOM_PASSWORD'`;
    expect(raw!.value).not.toContain("pw_should-not-appear");
  });

  it("reads a stored value in a fresh process once loadAppSecrets has run", async () => {
    // config() is synchronous and reads a cache; boot (instrumentation.ts)
    // fills it. Closing the pool drops the cache, as a restart would.
    await setConfig("BOT_ZOOM_PASSWORD", "pw_survives-restart");
    await closeDb();
    expect(config("BOT_ZOOM_PASSWORD")).toBeUndefined();
    await loadAppSecrets();
    expect(config("BOT_ZOOM_PASSWORD")).toBe("pw_survives-restart");
  });

  it("overrides env once saved, and returns to env when reset to null", async () => {
    process.env.SUPPORT_EMAIL = "env@example.test";
    expect(configWithSource("SUPPORT_EMAIL")).toEqual({ value: "env@example.test", source: "env" });

    await setConfig("SUPPORT_EMAIL", "settings@example.test");
    expect(configWithSource("SUPPORT_EMAIL")).toEqual({
      value: "settings@example.test",
      source: "settings",
    });

    // null deletes the row — "go back to whatever the box was started with".
    await setConfig("SUPPORT_EMAIL", null);
    expect(configWithSource("SUPPORT_EMAIL")).toEqual({ value: "env@example.test", source: "env" });
  });

  it("lets an empty string switch something OFF that env still sets", async () => {
    // Distinct from null. Without this an admin could never disable a value the
    // box was provisioned with.
    process.env.SUPPORT_EMAIL = "env@example.test";
    await setConfig("SUPPORT_EMAIL", "");
    expect(configWithSource("SUPPORT_EMAIL")).toEqual({ value: undefined, source: "settings" });
  });

  it("refuses a key that is not in the catalogue", async () => {
    // Otherwise the endpoint becomes an arbitrary write into app_secrets.
    await expect(setConfig("DATABASE_URL", "postgres://evil/db")).rejects.toThrow("unknown_config_key");
  });
});

describe("configStatus", () => {
  it("never includes a secret's value, only whether one is set", async () => {
    await setConfig("BOT_ZOOM_PASSWORD", "pw_top-secret");
    const row = configStatus().find((f) => f.key === "BOT_ZOOM_PASSWORD")!;
    expect(row.isSet).toBe(true);
    expect(row.source).toBe("settings");
    expect(row.value).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain("pw_top-secret");
  });

  it("does include a non-secret's value, so the panel can show it", async () => {
    await setConfig("SUPPORT_EMAIL", "help@example.test");
    const row = configStatus().find((f) => f.key === "SUPPORT_EMAIL")!;
    expect(row.value).toBe("help@example.test");
  });
});

describe("a mail key saved in Settings before mail was the server's alone", () => {
  it("is ignored on read: the environment answers, it is listed nowhere, and a write is refused", async () => {
    for (const k of SERVER_MAIL_KEYS) await setAppSecret(k, `saved-${k}`);
    // A restart reloads every row, these included, without complaint.
    await closeDb();
    await expect(loadAppSecrets()).resolves.toBeUndefined();
    // The saved row never stood for the running value: lib/email.ts read the environment, and so does this.
    expect(configWithSource("RESEND_FROM_EMAIL")).toEqual({ value: undefined, source: "unset" });
    process.env.RESEND_FROM_EMAIL = "env@example.test";
    expect(configWithSource("RESEND_FROM_EMAIL")).toEqual({ value: "env@example.test", source: "env" });
    const status = configStatus();
    for (const k of SERVER_MAIL_KEYS) {
      expect(status.find((f) => f.key === k), k).toBeUndefined();
      await expect(setConfig(k, "x"), k).rejects.toThrow("locked_config_key");
    }
    expect(JSON.stringify(status)).not.toContain("saved-");
  });
});

describe("an AI value saved in Settings → Install before AI went through Managers only", () => {
  it("is ignored on read: loaded without error, listed nowhere, and refused on write", async () => {
    for (const k of RETIRED_AI_SETTINGS) await setAppSecret(k, `saved-${k}`);
    // A restart reloads every row, these included, without complaint.
    await closeDb();
    await expect(loadAppSecrets()).resolves.toBeUndefined();
    const status = configStatus();
    for (const k of RETIRED_AI_SETTINGS) {
      expect(status.find((f) => f.key === k), k).toBeUndefined();
      await expect(setConfig(k, "x"), k).rejects.toThrow("unknown_config_key");
    }
    expect(JSON.stringify(status)).not.toContain("saved-");
  });
});

describe("sign-in managed outside the app", () => {
  it("ignores a membership URL saved before the lock, refuses new writes, and marks the one access field listed", async () => {
    await setConfig("MEMBERSHIP_ADMIN_URL", "https://directory.example/admin");
    process.env.ARCTIC_SIGN_IN_MANAGED_BY = "Foxden Cloud";
    try {
      expect(configWithSource("MEMBERSHIP_ADMIN_URL")).toEqual({ value: undefined, source: "unset" });
      await expect(setConfig("ADMIN_EMAILS", "me@x.test")).rejects.toThrow("locked_config_key");
      const locked = configStatus().filter((f) => f.lockedBy).map((f) => f.key).sort();
      // The server's own sign-in keys are refused the same way and are not fields at all.
      expect(locked).toEqual(["MEMBERSHIP_ADMIN_URL"]);
    } finally {
      delete process.env.ARCTIC_SIGN_IN_MANAGED_BY;
    }
    // Unmanaged again, the saved value is back in force.
    expect(configWithSource("MEMBERSHIP_ADMIN_URL").source).toBe("settings");
    await setConfig("MEMBERSHIP_ADMIN_URL", null);
  });
});
