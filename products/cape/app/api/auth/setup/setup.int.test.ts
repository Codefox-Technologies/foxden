import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stage 11 P0e (D36): first boot made whoever reached `/setup` first the admin — and Cape's admin can buy numbers and
 * place calls. With `CAPE_SETUP_TOKEN` set, the form and the route refuse without it; the founder opens
 * `/setup?token=…`, creates the admin, then removes the variable. Unset, first boot is as it was (a dev box, a test).
 */
const TOKEN = "setup-token-for-the-integration-test";
process.env.CAPE_SETUP_TOKEN = TOKEN;
afterAll(() => { delete process.env.CAPE_SETUP_TOKEN; });
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { needsSetup } = await import("@/lib/auth/bootstrap");
const { POST: setup } = await import("./route");

let ip = 0;
const post = (fields: Record<string, string>) => setup(new Request(`${env().BASE_URL}/api/auth/setup`, { method: "POST",
  headers: { origin: env().BASE_URL, "x-forwarded-for": `10.0.0.${++ip}`, "user-agent": "cape-setup-test" },
  body: new URLSearchParams({ email: "founder@codefox.ai", name: "Founder", password: "correct-horse-battery", ...fields }) }));

beforeEach(async () => { await resetDb(); });

describe("stage 11 P0e: the first manager needs the setup token when one is set", () => {
  // Review F5 (screens M1): every refusal goes back to the setup screen with its reason — the token kept where the
  // form had it — never a bare text or JSON page.
  const setupUrl = (query: string) => `${env().BASE_URL}/setup?${query}`;
  it("no token → back to /setup with setup_token_required, and no user", async () => {
    const r = await post({});
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(setupUrl("error=setup_token_required"));
    expect(await needsSetup(db)).toBe(true);
  });
  it("a wrong token → setup_token_required, the wrong token not echoed, and no user", async () => {
    const r = await post({ token: TOKEN.slice(0, -1) + "x" });
    expect(r.headers.get("location")).toBe(setupUrl("error=setup_token_required"));
    expect(await needsSetup(db)).toBe(true);
  });
  it("the right token but a short password → back to the form, token kept, with weak_password", async () => {
    const r = await post({ token: TOKEN, password: "short" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(setupUrl(`token=${TOKEN}&error=weak_password`));
    expect(await needsSetup(db)).toBe(true);
  });
  it("a blank name → missing_details, token and next kept", async () => {
    const r = await post({ token: TOKEN, name: " ", next: "/admin" });
    expect(r.headers.get("location")).toBe(setupUrl(`token=${TOKEN}&error=missing_details&next=%2Fadmin`));
  });
  it("the right token → the manager is created; after that → the sign-in screen, token or not", async () => {
    expect((await post({ token: TOKEN })).status).toBe(303);
    expect(await needsSetup(db)).toBe(false);
    const again = await post({ token: TOKEN, email: "second@codefox.ai" });
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toBe(`${env().BASE_URL}/login`);
  });
});
