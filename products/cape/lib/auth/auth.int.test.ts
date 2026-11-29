import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { bootstrapAdmin } from "./bootstrap";
import { SESSION_COOKIE } from "./cookies";
import { createSession, destroySession, getSessionUser } from "./session";
import { db } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";

const cookieWrites = vi.hoisted(
  () =>
    [] as Array<{
      name: string;
      value: string;
      options?: Record<string, unknown>;
    }>,
);

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => undefined,
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      cookieWrites.push({ name, value, options });
    },
  }),
}));

const BASE_URL = "http://localhost:3000";
const PASSWORD = "correct-horse-battery";

function loginRequest(
  fields: Record<string, string>,
  ip: string,
): Request {
  return new Request(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: {
      origin: BASE_URL,
      "x-forwarded-for": ip,
      "user-agent": "cape-auth-test",
    },
    body: new URLSearchParams(fields),
  });
}

async function admin(email = "admin@codefox.ai") {
  return bootstrapAdmin(db, {
    email,
    name: "Cape Admin",
    password: PASSWORD,
  });
}

beforeEach(async () => {
  await resetDb();
  cookieWrites.length = 0;
});

// First boot open on an empty database: setup.int, first-owner.int, agents.int. A bootstrapped manager's password signing in:
// "creates a session cookie" below, and app/api/auth/setup's tests.
describe("operator auth internals", () => {
  it("refuses a second bootstrap", async () => {
    await admin();
    await expect(admin("second@codefox.ai")).rejects.toThrow(/closed/i);
  });

  it("round-trips and destroys a session", async () => {
    const user = await admin();
    const { token } = await createSession(db, user.id, {
      ip: "192.0.2.10",
      userAgent: "cape-auth-test",
    });
    expect((await getSessionUser(db, token))?.id).toBe(user.id);
    await destroySession(db, token);
    expect(await getSessionUser(db, token)).toBeNull();
  });
});

describe("login route", () => {
  it("creates a session cookie and redirects a valid login to the console", async () => {
    const user = await admin();
    const response = await login(
      loginRequest({ email: user.email, password: PASSWORD }, "192.0.2.20"),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/console`);
    expect(cookieWrites).toHaveLength(1);
    expect(cookieWrites[0]).toMatchObject({
      name: SESSION_COOKIE,
      options: { httpOnly: true, sameSite: "lax", path: "/" },
    });
    expect(cookieWrites[0].value).toMatch(/^ses_/);
    expect((await getSessionUser(db, cookieWrites[0].value))?.id).toBe(user.id);
  });

  // Where a refusal lands: the sign-in screen with the reason, the typed address kept, `next` only if the
  // return-path rule takes it (`@codefox/shared/auth/product-auth`), never the password.
  const refusal = (response: Response) => {
    const to = new URL(response.headers.get("location")!);
    return { path: `${to.origin}${to.pathname}`, error: to.searchParams.get("error"), email: to.searchParams.get("email"), next: to.searchParams.get("next"), password: to.search.includes("incorrect") };
  };

  it("rate limits the eleventh attempt from one IP", async () => {
    await admin();
    const attempt = (n: number) => login(loginRequest({ email: `nobody-${n}@codefox.ai`, password: "incorrect-password" }, "192.0.2.22"));
    for (let n = 0; n < 10; n += 1) expect(refusal(await attempt(n)).error).toBe("invalid");
    const response = await attempt(10);
    expect(response.status).toBe(303);
    // `too_many` is the suite's word; the sign-in screen still reads Cape's old `rate_limited` the same.
    expect(refusal(response).error).toBe("too_many");
    expect(cookieWrites).toHaveLength(0);
  });

  // The other hostile forms, a case-insensitive address, a wrong password, a refusal's `next` and the lockout are the shared
  // kit's own (packages/shared/tests/product-auth.test.ts, return-path.test.ts, password-lockout.test.ts); this is Cape's wiring.
  it.each([
    ["dot-segment double slash", "/.//evil.com", "192.0.2.23"],
  ])("rejects a %s next target", async (_case, next, ip) => {
    const user = await admin();
    const response = await login(
      loginRequest(
        {
          email: user.email,
          password: PASSWORD,
          next,
        },
        ip,
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/console`);
    expect(cookieWrites[0]?.name).toBe(SESSION_COOKIE);
  });

  it("honors a same-origin next target", async () => {
    const user = await admin();
    const response = await login(
      loginRequest(
        { email: user.email, password: PASSWORD, next: "/forms/abc" },
        "192.0.2.28",
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/forms/abc`);
    expect(cookieWrites[0]?.name).toBe(SESSION_COOKIE);
  });
});
