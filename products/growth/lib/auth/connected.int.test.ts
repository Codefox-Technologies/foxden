import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.hoisted(() => {
  Object.assign(process.env, {
    CODEFOX_AUTH_ISSUER: "https://admin.growth.test",
    CODEFOX_AUTH_ORIGIN: "https://admin.growth.test",
    CODEFOX_AUTH_FEED_SECRET: "growth-connected-feed-secret-0123456789abcdef",
    ACCESS_ENFORCEMENT: "enforce",
    PEOPLE_MANAGED_BY: "admin",
    SEED_OWNER_EMAIL: "owner@growth.test",
  });
});

vi.mock("next/headers", async () => (await import("@/lib/test/next")).nextHeaders);
vi.mock("next/navigation", async () => (await import("@/lib/test/next")).nextNavigation);
vi.mock("next/cache", async () => (await import("@/lib/test/next")).nextCache);
vi.mock("@/lib/auth/codefox", async (original) => ({
  ...(await original<typeof import("@/lib/auth/codefox")>()),
  codefoxAuthClient: () => fakeAssertionClient(),
}));

const { ADMIN_ORIGIN, admin, adminFetch, fakeAssertionClient } = await import("@/lib/test/admin");
const { hop, jar, view } = await import("@/lib/test/next");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { decideAccess } = await import("@/lib/access/feed");
const { emptyAccessChangeState } = await import("@codefox/shared/contracts/revocations.ts");
const { centralDirectory } = await import("@codefox/shared/access/directory.ts");
const { firstBoot } = await import("@/lib/auth/codefox");
const { settingsInAdmin } = await import("@/lib/settings/in-admin");
const { settingsMenu } = await import("@/lib/settings/pages");
const { serverSetupUrl, workspaceAdminUrl, profileUrl, peopleRuntime } = await import("@/lib/settings/workspace");
const { GET: callback } = await import("@/app/api/auth/codefox/callback/route");
const { POST: setup } = await import("@/app/api/auth/setup/route");
const { default: SignedInLayout } = await import("@/app/(app)/layout");
const { default: LoginPage } = await import("@/app/login/page");
const { default: SetupPage } = await import("@/app/setup/page");
const { default: PeoplePage } = await import("@/app/(app)/settings/people/page");
const { default: UpdatesPage } = await import("@/app/(app)/settings/updates/page");
const { saveAddressAction } = await import("@/app/(app)/settings/sending/actions");
const { default: SendingPage } = await import("@/app/(app)/settings/sending/page");
const { ADDRESS_IN_ADMIN, companyAddress, ownCompanyAddress, refuseWithoutAddress, setCompanyAddress, setOwnAddress } = await import("@/lib/company/address");
const { startSteps } = await import("@/lib/home/start");
const { callTool } = await import("@/lib/mcp/tools");
const { formPost } = await import("@/lib/test/next");

const STATE = { state: "st-connected", verifier: "v-connected" };

async function signIn(who: { sub: string; email: string; role?: string }) {
  admin.signingIn = { role: "member", ...who };
  jar.cookies.set("growth_codefox_oauth", JSON.stringify(STATE));
  const res = await callback(new Request(`http://localhost:3000/api/auth/codefox/callback?code=c&state=${STATE.state}`));
  const [user] = await getDb().select().from(users).where((await import("drizzle-orm")).eq(users.email, who.email));
  return { res, user };
}

const drawn = async (page: unknown) => {
  const stream = await renderToReadableStream(page as ReactElement);
  await stream.allReady;
  return new Response(stream).text();
};
const home = () => view("/", () => SignedInLayout({ children: null }));
const login = (params: Record<string, string> = {}) => view("/login", () => LoginPage({ searchParams: Promise.resolve(params) }));

beforeEach(async () => {
  await resetDb();
  jar.clear();
  admin.reset();
  const bag = (globalThis as { __codefoxAccess?: Record<string, { state: unknown; polledAt: number }> }).__codefoxAccess;
  if (bag?.growth) Object.assign(bag.growth, { state: emptyAccessChangeState(), polledAt: 0 });
  vi.stubGlobal("fetch", adminFetch);
  const heard = (globalThis as { __codefoxWorkspaceProfile?: Record<string, unknown> }).__codefoxWorkspaceProfile?.growth;
  if (heard) Object.assign(heard, { profile: null, askedAt: 0, inFlight: null });
  admin.grant("idn_owner", "admin");
  admin.grant("idn_ana", "member");
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

describe("first boot through Foxden Admin", () => {
  it("names the owner and Admin's door: no password is asked for, and /setup's form makes nobody", async () => {
    expect(firstBoot()).toEqual({ by: "sign_in", door: "codefox", owner: "owner@growth.test" });
    expect(hop(await setup(formPost("/api/auth/setup", { token: "x".repeat(16), name: "Eve", email: "eve@growth.test", password: "correct-horse-battery-staple" })))).toEqual({
      status: 303,
      location: "/setup",
    });
    expect(await getDb().select().from(users)).toEqual([]);
  });

  it("sends an empty install's visitor on to the door, never by way of /setup", async () => {
    expect((await home()).location).toMatch(/^\/login/);
    expect(await view("/setup", () => SetupPage({ searchParams: Promise.resolve({}) }))).toEqual({ status: 307, location: "/login" });
    expect(await login()).toEqual({ status: 307, location: "/api/auth/codefox/start" });
  });

  it("lets a teammate in before the owner has ever come, and keeps the owner's account for them", async () => {
    const { res, user } = await signIn({ sub: "idn_ana", email: "ana@growth.test" });
    expect(hop(res)).toEqual({ status: 303, location: "/" });
    expect(user).toMatchObject({ role: "member", kind: "person" });
    expect(await home()).toEqual({ status: 200, location: null });
    const [waiting] = (await getDb().select().from(users)).filter((u) => u.id !== user!.id);
    expect(waiting).toMatchObject({ email: "owner@growth.test", name: "owner", role: "admin", passwordHash: null });
    jar.clear();
    const owner = await signIn({ sub: "idn_owner", email: "owner@growth.test", role: "admin" });
    expect(owner.user).toMatchObject({ id: waiting!.id, role: "admin" });
    expect(await getDb().select().from(users)).toHaveLength(2);
  });

  it("makes the owner's first sign-in the first manager, admitted on the first request", async () => {
    const { res, user } = await signIn({ sub: "idn_owner", email: "owner@growth.test", role: "admin" });
    expect(hop(res)).toEqual({ status: 303, location: "/" });
    expect(user).toMatchObject({ role: "admin", kind: "person", passwordHash: null });
    expect(await decideAccess(user!.id)).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(await home()).toEqual({ status: 200, location: null });
  });
});

describe("signing in once Growth is set up", () => {
  beforeEach(async () => {
    await signIn({ sub: "idn_owner", email: "owner@growth.test", role: "admin" });
    jar.clear();
  });

  it("lets a person Admin grants in on their first sign-in, at Admin's level, with no wait for the next poll", async () => {
    const { res, user } = await signIn({ sub: "idn_ana", email: "ana@growth.test", role: "member" });
    expect(hop(res)).toEqual({ status: 303, location: "/" });
    expect(user).toMatchObject({ role: "member", kind: "person" });
    expect(admin.feed.at(-1)).toMatchObject({ kind: "granted", externalUserId: user!.id });
    expect(await decideAccess(user!.id)).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(await home()).toEqual({ status: 200, location: null });
  });

  it("turns away a person Admin holds no grant for, with the suite's sentence and the way to ask for it", async () => {
    const { user } = await signIn({ sub: "idn_stranger", email: "stranger@growth.test" });
    expect(await decideAccess(user!.id)).toEqual({ allow: false, wouldDeny: true, reason: "no_grant" });
    expect(await home()).toEqual({ status: 307, location: "/login?error=refused" });

    expect(await login({ error: "refused" })).toEqual({ status: 200, location: null });
    const html = renderToStaticMarkup((await LoginPage({ searchParams: Promise.resolve({ error: "refused" }) })) as ReactElement);
    expect(html).toContain("have access to this app yet. An Owner can give it to you.");
    expect(html).toContain("/profile?ask=growth");
  });
});

describe("what a connected Growth hands to Admin", () => {
  beforeEach(async () => {
    await signIn({ sub: "idn_owner", email: "owner@growth.test", role: "admin" });
  });

  it("People and Company are Admin's pages, and the Updates row leaves the menu", async () => {
    const peopleAt = centralDirectory({ CODEFOX_AUTH_ISSUER: ADMIN_ORIGIN, CODEFOX_AUTH_ORIGIN: ADMIN_ORIGIN })!.adminUrl;
    expect(settingsInAdmin()).toEqual({ people: peopleAt, company: workspaceAdminUrl() });
    expect(settingsInAdmin().company).toMatch(new RegExp(`^${ADMIN_ORIGIN}/`));
    expect(serverSetupUrl()).toMatch(new RegExp(`^${ADMIN_ORIGIN}/`));

    const menu = settingsMenu({ manage: true, inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl(), profileUrl: profileUrl(), opensAdmin: true });
    const rows = menu.flatMap((g) => g.rows);
    expect(rows.map((r) => r.id)).not.toContain("updates");
    expect(rows.find((r) => r.id === "people")).toMatchObject({ href: peopleAt, inAdmin: true });
    expect(rows.find((r) => r.id === "company")).toMatchObject({ href: workspaceAdminUrl(), inAdmin: true });
    expect(rows.find((r) => r.id === "account")).toMatchObject({ href: profileUrl(), inAdmin: true });
    // Running alone, neither has a page: the company's name is on Sending.
    const alone = settingsMenu({ manage: true, inAdmin: { people: null, company: null }, serverUrl: null, profileUrl: null, opensAdmin: false });
    expect(alone.flatMap((g) => g.rows.map((r) => r.id))).not.toEqual(expect.arrayContaining(["account"]));
    expect(alone.flatMap((g) => g.rows.map((r) => r.id))).not.toEqual(expect.arrayContaining(["company"]));
    expect(rows.find((r) => r.id === "server")).toMatchObject({ href: serverSetupUrl(), inAdmin: true });
  });

  it("the postal address is Admin's: the one kept here stays in use until Admin has one, and nothing here changes it", async () => {
    const db = getDb();
    const [owner] = await db.select().from(users);
    await setOwnAddress(db, owner!, "4 Quay Street\nBristol");
    expect(await companyAddress(db)).toBe("4 Quay Street\nBristol");

    expect(await setCompanyAddress(db, owner!, "Elsewhere")).toEqual({ error: ADDRESS_IN_ADMIN });
    const tool = (args: Record<string, unknown>) => callTool({ user: owner!, keyRef: "foxden_gateway" }, "set_company_address", args);
    expect(await tool({ address: "Elsewhere", refuse_to_send_without: true })).toMatchObject({ isError: true });
    expect(await refuseWithoutAddress(db)).toBe(false);
    expect((await tool({ refuse_to_send_without: true })).structuredContent).toMatchObject({ changed: true, address: "4 Quay Street\nBristol", refuse_to_send_without: true });
    const rule = new FormData();
    rule.set("refuse", "off");
    expect(await saveAddressAction({}, rule)).toEqual({ notice: "Saved. Emails go without an address, with a note in Before it goes." });
    const html = await drawn(await SendingPage());
    expect(html).toContain("Kept here until Foxden Admin has one.");
    expect(html).toContain(`href="${workspaceAdminUrl()}"`);
    expect(html).not.toContain('name="address"');

    admin.workspace = { v: 1, name: "Larkmoor Supply Co.", domain: null, brand: null, postalAddress: "1 Harbour Road\nRotterdam" };
    Object.assign((globalThis as unknown as { __codefoxWorkspaceProfile: Record<string, object> }).__codefoxWorkspaceProfile.growth!, { askedAt: 0 });
    expect(await companyAddress(db)).toBe("1 Harbour Road\nRotterdam");
    expect(await ownCompanyAddress(db)).toBe("4 Quay Street\nBristol");
    expect(await drawn(await SendingPage())).toContain("1 Harbour Road\nRotterdam");
  });

  it("Home's first step leads to Admin for the name and the address both", async () => {
    const [owner] = await getDb().select().from(users);
    admin.people = { v: 1, people: [{ email: owner!.email, owner: true }, { email: "ana@growth.test" }] };
    await peopleRuntime.refreshNow();
    const { user: member } = await signIn({ sub: "idn_ana", email: "ana@growth.test" });
    const first = await startSteps(getDb(), owner!);
    expect(first.steps[0]).toMatchObject({ id: "company", done: false, href: workspaceAdminUrl(), external: true });
    for (const id of ["company", "postal"]) {
      expect(first.shared.find((s) => s.id === id)).toMatchObject({ href: workspaceAdminUrl(), external: true });
    }
    for (const role of ["member", "admin"] as const) {
      const other = await startSteps(getDb(), { ...member!, role });
      expect(other.steps[0]!.href).toBeNull();
      for (const id of ["company", "postal"]) {
        expect(other.shared.find((s) => s.id === id)).toMatchObject({ href: null, detail: expect.stringContaining("Owner") });
      }
    }
  });

  it("their own addresses lead to Admin: one home for each setting", async () => {
    expect(await view("/settings/people", () => PeoplePage())).toEqual({ status: 307, location: settingsInAdmin().people });
    expect(await view("/settings/updates", () => UpdatesPage())).toEqual({ status: 307, location: serverSetupUrl() });
  });
});
