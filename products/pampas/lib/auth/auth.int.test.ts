import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { bootstrapAdmin, needsSetup } from "./bootstrap";
import { SESSION_COOKIE } from "./cookies";
import { verifyUserPassword } from "@codefox/shared/auth/password.ts";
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
      "user-agent": "pampas-auth-test",
    },
    body: new URLSearchParams(fields),
  });
}

async function admin(email = "admin@codefox.ai") {
  return bootstrapAdmin(db, {
    email,
    name: "Pampas Admin",
    password: PASSWORD,
  });
}

beforeEach(async () => {
  await resetDb();
  cookieWrites.length = 0;
});

describe("operator auth internals", () => {
  it("needs setup when the database has no users", async () => {
    expect(await needsSetup(db)).toBe(true);
  });

  it("bootstraps a manager whose password verifies", async () => {
    const user = await admin();
    expect(user.role).toBe("admin");
    expect(await verifyUserPassword(user.passwordHash, PASSWORD)).toBe(true);
    expect(await verifyUserPassword(user.passwordHash, "wrong-password")).toBe(false);
    expect(await needsSetup(db)).toBe(false);
  });

  it("refuses a second bootstrap", async () => {
    await admin();
    await expect(admin("second@codefox.ai")).rejects.toThrow(/closed/i);
  });

  it("round-trips and destroys a session", async () => {
    const user = await admin();
    const { token } = await createSession(db, user.id, {
      ip: "192.0.2.10",
      userAgent: "pampas-auth-test",
    });
    expect((await getSessionUser(db, token))?.id).toBe(user.id);
    await destroySession(db, token);
    expect(await getSessionUser(db, token)).toBeNull();
  });
});

describe("login route", () => {
  it("creates a session cookie and redirects a valid login to forms", async () => {
    const user = await admin();
    const response = await login(
      loginRequest({ email: user.email, password: PASSWORD }, "192.0.2.20"),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/forms`);
    expect(cookieWrites).toHaveLength(1);
    expect(cookieWrites[0]).toMatchObject({
      name: SESSION_COOKIE,
      options: { httpOnly: true, sameSite: "lax", path: "/" },
    });
    expect(cookieWrites[0].value).toMatch(/^ses_/);
    expect((await getSessionUser(db, cookieWrites[0].value))?.id).toBe(user.id);
  });

  it("sends a bad password back to the sign-in screen without setting a cookie", async () => {
    const user = await admin();
    const response = await login(
      loginRequest({ email: user.email, password: "incorrect-password" }, "192.0.2.21"),
    );

    expect(response.status).toBe(303);
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("error")).toBe("invalid");
    expect(cookieWrites).toHaveLength(0);
  });

  it("signs in an address typed in another case than the one stored", async () => {
    const user = await admin("owner@codefox.ai");
    const response = await login(loginRequest({ email: " Owner@CodeFox.ai ", password: PASSWORD }, "192.0.2.28"));
    expect(response.headers.get("location")).toBe(`${BASE_URL}/forms`);
    expect((await getSessionUser(db, cookieWrites[0]!.value))?.id).toBe(user.id);
  });

  it("locks an account after five wrong passwords from one address, even against the right one", async () => {
    const user = await admin();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await login(loginRequest({ email: user.email, password: `wrong-password-${attempt}` }, "192.0.2.29"));
    }
    const response = await login(loginRequest({ email: user.email, password: PASSWORD }, "192.0.2.29"));
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("too_many");
    expect(cookieWrites).toHaveLength(0);
  });

  it("rate limits the eleventh attempt from one IP", async () => {
    await admin();
    const attempt = (n: number) =>
      login(loginRequest({ email: `nobody-${n}@codefox.ai`, password: "incorrect-password" }, "192.0.2.22"));
    for (let n = 0; n < 10; n += 1) {
      expect(new URL((await attempt(n)).headers.get("location")!).searchParams.get("error")).toBe("invalid");
    }
    expect(new URL((await attempt(10)).headers.get("location")!).searchParams.get("error")).toBe("too_many");
    expect(cookieWrites).toHaveLength(0);
  });

  it.each([
    ["dot-segment double slash", "/.//evil.com", "192.0.2.23"],
    ["parent-segment double slash", "/..//evil.com", "192.0.2.24"],
    ["protocol-relative URL", "//evil.com", "192.0.2.25"],
    ["backslash-normalized URL", "/\\evil.com", "192.0.2.26"],
    ["absolute URL", "https://attacker.example/x", "192.0.2.27"],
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
    expect(response.headers.get("location")).toBe(`${BASE_URL}/forms`);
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
