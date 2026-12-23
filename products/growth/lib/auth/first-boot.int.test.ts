import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

/**
 * First boot of a Growth running alone (no Admin, no door that proves an address): the password form at `/setup`
 * makes the first person, who can manage Growth, signs them in and lets them in at once; a second visit is refused;
 * and `/`, `/login` and `/setup` send a visitor along without ever sending them round in a circle (Library's #2116).
 * Each hop is asserted as Next answers it: a page's `redirect()` is a 307 to its Location, a route's own Response is
 * as it is.
 */
vi.mock("next/headers", async () => (await import("@/lib/test/next")).nextHeaders);
vi.mock("next/navigation", async () => (await import("@/lib/test/next")).nextNavigation);

const { formPost, hop, jar, view } = await import("@/lib/test/next");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { auditEvents, users } = await import("@/lib/db/schema");
const { decideAccess } = await import("@/lib/access/feed");
const { SESSION_COOKIE } = await import("@/lib/auth/cookies");
const { firstBoot } = await import("@/lib/auth/codefox");
const { POST: setup } = await import("@/app/api/auth/setup/route");
const { default: SignedInLayout } = await import("@/app/(app)/layout");
const { default: HomePage } = await import("@/app/(app)/page");
const { default: LoginPage } = await import("@/app/login/page");
const { default: SetupPage } = await import("@/app/setup/page");

const home = () => view("/", async () => {
  await SignedInLayout({ children: null });
  await HomePage();
});
const login = (params: Record<string, string> = {}) => view("/login", () => LoginPage({ searchParams: Promise.resolve(params) }));
const setupPage = (params: Record<string, string> = {}) => view("/setup", () => SetupPage({ searchParams: Promise.resolve(params) }));
const firstAccount = { token: "any-token-in-a-test", name: "Ada Owner", email: "Ada@Growth.Test", password: "correct-horse-battery-staple" };

beforeEach(async () => {
  await resetDb();
  jar.clear();
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

describe("first boot, alone", () => {
  it("is the password form: no door through Admin proves an address here", () => {
    expect(firstBoot()).toEqual({ by: "password" });
  });

  it("sends an empty install's visitor to /setup from / and /login, and /setup draws the form", async () => {
    expect(await home()).toEqual({ status: 307, location: "/setup" });
    expect(await login()).toEqual({ status: 307, location: "/setup" });
    expect(await setupPage({ token: firstAccount.token })).toEqual({ status: 200, location: null });
    // Without the link's token the page still draws (it asks for the link); it never sends anybody on.
    expect(await setupPage()).toEqual({ status: 200, location: null });
  });

  it("makes the first person a manager, signs them in and lets them in at once", async () => {
    const res = await setup(formPost("/api/auth/setup", firstAccount));
    expect(hop(res)).toEqual({ status: 303, location: "/" });
    expect(jar.cookies.has(SESSION_COOKIE)).toBe(true);

    const [made] = await getDb().select().from(users);
    expect(made).toMatchObject({ email: "ada@growth.test", name: "Ada Owner", role: "admin", kind: "person" });
    expect(made!.passwordHash).toMatch(/^\$argon2/);
    expect(await decideAccess(made!.id)).toMatchObject({ allow: true });
    expect(await getDb().select({ action: auditEvents.action }).from(auditEvents).where(eq(auditEvents.actorId, made!.id))).toEqual([{ action: "user.first_manager" }]);

    // The hop the browser takes next, signed in: Home draws. /setup and /login send it home, once each, and stop.
    expect(await home()).toEqual({ status: 200, location: null });
    expect(await setupPage()).toEqual({ status: 307, location: "/login" });
    expect(await login()).toEqual({ status: 307, location: "/" });
  });

  it("refuses a second first boot, and the install stays with its one manager", async () => {
    expect(hop(await setup(formPost("/api/auth/setup", firstAccount))).status).toBe(303);
    jar.clear();
    const again = await setup(formPost("/api/auth/setup", { ...firstAccount, email: "mallory@growth.test" }));
    expect(again.status).toBe(403);
    expect(await again.json()).toEqual({ code: "already_set_up" });
    expect((await getDb().select({ email: users.email }).from(users)).map((u) => u.email)).toEqual(["ada@growth.test"]);
  });

  it("after first boot, a signed-out visitor goes / to /login, which draws the sign-in card: no loop", async () => {
    await setup(formPost("/api/auth/setup", firstAccount));
    jar.clear();
    expect(await home()).toEqual({ status: 307, location: "/login" });
    expect(await login()).toEqual({ status: 200, location: null });
    expect(await setupPage()).toEqual({ status: 307, location: "/login" });
    // A deeper page keeps where it was going.
    expect(await view("/settings/sending", () => SignedInLayout({ children: null }))).toEqual({ status: 307, location: "/login?next=%2Fsettings%2Fsending" });
  });

  it("refuses a form from another site, and a short password, without making anybody", async () => {
    const foreign = new Request("http://localhost:3000/api/auth/setup", {
      method: "POST",
      headers: { origin: "https://elsewhere.test" },
      body: new URLSearchParams(firstAccount),
    });
    expect((await setup(foreign)).status).toBe(403);
    expect(hop(await setup(formPost("/api/auth/setup", { ...firstAccount, password: "short" })))).toEqual({
      status: 303,
      location: "/setup?error=password_length&token=any-token-in-a-test&name=Ada+Owner&email=Ada%40Growth.Test",
    });
    expect(await getDb().select().from(users)).toEqual([]);
  });
});
