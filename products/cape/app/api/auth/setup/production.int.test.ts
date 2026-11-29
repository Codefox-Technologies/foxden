import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * Full review (security I1): with `CAPE_SETUP_TOKEN` blank, first boot was open to whoever posted first — and
 * `/api/healthz` said publicly when an instance was waiting (`setupPending`). In production a blank token now refuses
 * (`setup_token_required`), so the safe state no longer depends on someone remembering the line; and the public health
 * answer no longer says whether anyone has set the instance up.
 */
const keep = { NODE_ENV: process.env.NODE_ENV, CAPE_SETUP_TOKEN: process.env.CAPE_SETUP_TOKEN };
(process.env as Record<string, string | undefined>).NODE_ENV = "production";
delete process.env.CAPE_SETUP_TOKEN;
afterAll(() => { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { needsSetup } = await import("@/lib/auth/bootstrap");
const { POST: setup } = await import("./route");
const healthz = await import("@/app/api/healthz/route");

describe("security I1: production never opens first boot without a setup token", () => {
  it("no token configured, no users → refused (setup_token_required), and no user", async () => {
    await resetDb();
    expect(env().NODE_ENV).toBe("production");
    const r = await setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
      headers: { origin: env().BASE_URL, "x-forwarded-for": "10.9.0.1" },
      body: new URLSearchParams({ email: "founder@codefox.ai", name: "Founder", password: "correct-horse-battery" }) }));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`${env().BASE_URL}/setup?error=setup_token_required`);
    expect(await needsSetup(db)).toBe(true);
  });
  it("the health answer does not say the instance is waiting for its first manager", async () => {
    await resetDb();
    const body = await (await healthz.GET()).json();
    expect(body).not.toHaveProperty("setupPending");
  });
});
