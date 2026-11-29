import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/access")>()),
  decideAccess: vi.fn(async () => ({ allow: true, wouldDeny: false })),
}));

/**
 * The attack: a stranger finds a freshly installed production box before its owner has signed in, and posts the
 * first-run form. Against a real Postgres, so "no account yet" is a fact about rows rather than a mock.
 */

const { createTestDatabase } = await import("@/tests/pg");
const testDb = await createTestDatabase();
const saved = { ...process.env };
const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PW = "a long enough password";

const { applySchema, getDb } = await import("@/lib/db");
const { POST } = await import("@/app/api/auth/password/setup/route");

await applySchema();

function db() {
  return getDb()!;
}

function production(token: string | undefined) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_SECRET", "arctic-setup-route-test-secret-0123456789");
  vi.stubEnv("APP_URL", "https://meet.acme.test");
  vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "acme.test");
  vi.stubEnv("ARCTIC_SETUP_TOKEN", token ?? "");
}

function post(fields: Record<string, string>, ip = "203.0.113.9") {
  return POST(
    new Request("https://meet.acme.test/api/auth/password/setup", {
      method: "POST",
      headers: { origin: "https://meet.acme.test", "x-forwarded-for": ip, "x-real-ip": ip },
      body: new URLSearchParams(fields),
    }),
  );
}

const form = (extra: Record<string, string> = {}) => ({
  email: "owner@acme.test",
  name: "Owner",
  password: PW,
  confirm: PW,
  ...extra,
});

const location = (res: Response) => new URL(res.headers.get("location")!);
const userCount = async () => Number((await db()`select count(*)::int as n from users`)[0]!.n);

beforeEach(async () => {
  vi.unstubAllEnvs();
  await db()`delete from users`;
  await db()`delete from organizations`;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await testDb.drop();
});

describe("first run on a fresh production box", () => {
  it("a stranger with no setup token cannot create the manager", async () => {
    production(TOKEN);
    const res = await post(form());
    expect(res.status).toBe(303);
    expect(location(res).pathname).toBe("/signin");
    expect(location(res).searchParams.get("error")).toBe("setup_token");
    expect(await userCount()).toBe(0);
  });

  it("a stranger guessing a token cannot, and the guess is not echoed back", async () => {
    production(TOKEN);
    const res = await post(form({ token: `${TOKEN.slice(0, -1)}0` }));
    expect(location(res).searchParams.get("error")).toBe("setup_token");
    expect(location(res).search).not.toContain(TOKEN.slice(0, 8));
    expect(await userCount()).toBe(0);
  });

  it("with no token configured at all, first run is closed to everyone, even one sending a token", async () => {
    production(undefined);
    for (const fields of [form(), form({ token: "" }), form({ token: "anything" })]) {
      const res = await post(fields, "203.0.113.10");
      expect(location(res).searchParams.get("error")).toBe("setup_token");
    }
    expect(await userCount()).toBe(0);
  });

  it("the setup link's token creates the manager, as a manager", async () => {
    production(TOKEN);
    const res = await post(form({ token: TOKEN }));
    expect(res.status).toBe(303);
    expect(location(res).searchParams.get("error")).toBeNull();
    const rows = await db()`select email, role from users`;
    expect(rows.map((r) => ({ ...r }))).toEqual([{ email: "owner@acme.test", role: "admin" }]);
  });

  it("a refusal about the details keeps the setup link usable", async () => {
    production(TOKEN);
    const res = await post(form({ token: TOKEN, confirm: "something else entirely" }), "203.0.113.11");
    expect(location(res).pathname).toBe("/signin");
    expect(location(res).searchParams.get("error")).toBe("mismatch");
    expect(location(res).searchParams.get("setup")).toBe(TOKEN);
    expect(await userCount()).toBe(0);
  });
});

describe("a box that already has a manager", () => {
  it("answers closed with or without a token, and creates nothing", async () => {
    production(TOKEN);
    expect(location(await post(form({ token: TOKEN }), "203.0.113.12")).searchParams.get("error")).toBeNull();
    expect(await userCount()).toBe(1);

    for (const fields of [form({ email: "b@acme.test" }), form({ email: "b@acme.test", token: TOKEN })]) {
      const res = await post(fields, "203.0.113.13");
      expect(location(res).searchParams.get("error")).toBe("closed");
    }
    expect(await userCount()).toBe(1);
  });

  it("needs no token on a box that never had one configured", async () => {
    production(TOKEN);
    await post(form({ token: TOKEN }), "203.0.113.14");
    production(undefined);
    const res = await post(form({ email: "b@acme.test" }), "203.0.113.15");
    expect(location(res).searchParams.get("error")).toBe("closed");
    expect(await userCount()).toBe(1);
  });
});

describe("a dev box with no token", () => {
  it("still opens, as before", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_SECRET", "arctic-setup-route-test-secret-0123456789");
    vi.stubEnv("APP_URL", "https://meet.acme.test");
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "acme.test");
    vi.stubEnv("ARCTIC_SETUP_TOKEN", "");
    const res = await post(form(), "203.0.113.16");
    expect(location(res).searchParams.get("error")).toBeNull();
    expect(await userCount()).toBe(1);
  });
});
