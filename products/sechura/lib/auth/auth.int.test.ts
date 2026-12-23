import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { resetAccessFeedForTests } from "@/lib/access/feed";
import { syncPeopleFromAdmin } from "@/lib/people/from-admin";
import { withCommandTx } from "@/lib/db/tx";
import { loadActor, loadSystemPrincipal, systemActor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { createPrincipal, setPrincipalActive } from "@/lib/principals/commands";
import { resetDb } from "@/lib/test/db";
import { setEnv } from "@/lib/test/env";
import { addMember, makeBoard, makePrincipal, makeType, seedWorkspace, type Seed } from "@/lib/test/factories";
import { principalForGoogle } from "./google";
import { renderToStaticMarkup } from "react-dom/server";
import MagicLinkPage from "@/app/login/magic/page";
import { consumeMagicLink, requestMagicLink } from "./magic-link";
import { actorFromSessionToken, createSession, destroySession } from "./session";
import { principalForCodefox } from "./sso";

// Admin manages people for the whole file; only the Codefox door reads it.
afterAll(setEnv({
  CODEFOX_AUTH_ISSUER: "https://admin.fixture.test", CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test",
  CODEFOX_AUTH_FEED_SECRET: "fixture-feed-secret-0123456789abcdef0123", ACCESS_ENFORCEMENT: "enforce",
  PEOPLE_MANAGED_BY: "admin", SEED_OWNER_EMAIL: "owner@codefox.test",
}));

// A Workspace account by default: `hd` is the address's own domain.
const identity = (subject: string, email: string, over: { hostedDomain?: string | null; emailVerified?: boolean } = {}) => ({
  provider: "google" as const, subject, email, emailVerified: over.emailVerified ?? true, name: "G", picture: null,
  hostedDomain: over.hostedDomain === undefined ? email.split("@")[1]! : over.hostedDomain,
});

describe("sign-in chassis", () => {
  let seed: Seed;
  beforeEach(async () => {
    await resetDb();
    seed = await seedWorkspace();
  });

  it("a session resolves to a ui Actor with recent auth, and ends on sign-out or deactivation", async () => {
    const m = await makePrincipal(seed);
    const { token } = await withCommandTx((tx) => createSession(tx, m.principal.id, "magic_link"));
    const actor = await actorFromSessionToken(token);
    expect(actor).toMatchObject({ channel: "ui", recentAuth: true, principal: { id: m.principal.id } });
    expect(await actorFromSessionToken(token + "x")).toBeNull();
    await destroySession(token);
    expect(await actorFromSessionToken(token)).toBeNull();
    const { token: t2 } = await withCommandTx((tx) => createSession(tx, m.principal.id, "magic_link"));
    await withCommandTx((tx) => setPrincipalActive(tx, seed.system, { principalId: m.principal.id, active: false }));
    expect(await actorFromSessionToken(t2)).toBeNull();
  });

  it("recent auth lapses after 12 hours", async () => {
    const { token } = await withCommandTx((tx) => createSession(tx, seed.admin.principal.id, "google"));
    await withCommandTx((tx) => tx.execute(sql`UPDATE session SET authed_at = now() - interval '13 hours'`));
    expect((await actorFromSessionToken(token))?.recentAuth).toBe(false);
  });

  it("magic links: existing people or allowed domains only, single use", async () => {
    expect(await requestMagicLink("stranger@elsewhere.example", ["test.example"])).toBeNull();
    const link = await requestMagicLink("ADMIN@test.example", []);
    expect(await consumeMagicLink(link!.token, [])).toBe(seed.admin.principal.id);
    expect(await consumeMagicLink(link!.token, [])).toBeNull();
    // An allowed domain admits a new member, only once the link is used.
    const fresh = await requestMagicLink("new@allowed.example", ["allowed.example"]);
    const count = async () => (await withCommandTx((tx) => tx.execute(sql`SELECT count(*)::int AS n FROM principal WHERE email = 'new@allowed.example'`)) as unknown as Array<{ n: number }>)[0]!.n;
    expect(await count()).toBe(0);
    expect(await consumeMagicLink(fresh!.token, ["allowed.example"])).toBeTruthy();
    expect(await count()).toBe(1);
  });

  it("Google: links by (issuer, subject); email fallback only for an unlinked principal", async () => {
    const id = await principalForGoogle(identity("sub-1", "admin@test.example"), []);
    expect(id).toBe(seed.admin.principal.id);
    // Same subject, new email: still the same principal.
    expect(await principalForGoogle(identity("sub-1", "renamed@test.example"), [])).toBe(seed.admin.principal.id);
    // A different Google account claiming the admin's email can't take it over.
    expect(await principalForGoogle(identity("sub-2", "admin@test.example"), [])).toBeNull();
  });

  it("Google email fallback needs a verified address and a matching Workspace hd claim (F-review 8)", async () => {
    const links = async () => (await withCommandTx((tx) => tx.execute(sql`SELECT count(*)::int AS n FROM oidc_identity`)) as unknown as Array<{ n: number }>)[0]!.n;
    // A consumer "conflicting account" made with the admin's Workspace address: no hd.
    expect(await principalForGoogle(identity("consumer", "admin@test.example", { hostedDomain: null }), ["test.example"])).toBeNull();
    expect(await principalForGoogle(identity("other-hd", "admin@test.example", { hostedDomain: "evil.example" }), ["test.example"])).toBeNull();
    expect(await principalForGoogle(identity("unverified", "admin@test.example", { emailVerified: false }), ["test.example"])).toBeNull();
    // Nor does it admit a newcomer on an allowed domain.
    expect(await principalForGoogle(identity("consumer-new", "new@test.example", { hostedDomain: null }), ["test.example"])).toBeNull();
    expect(await links()).toBe(0);
    expect(await principalForGoogle(identity("workspace", "admin@test.example", { hostedDomain: "TEST.example" }), ["test.example"])).toBe(seed.admin.principal.id);
    expect(await links()).toBe(1);
  });

  it("the magic-link landing page names the account before the confirm click, and doesn't use the link (F-review 8)", async () => {
    const render = async (token: string) => renderToStaticMarkup(await MagicLinkPage({ searchParams: Promise.resolve({ token }) }));
    const link = await requestMagicLink("admin@test.example", []);
    const page = await render(link!.token);
    expect(page).toContain("admin@test.example");
    expect(page).toContain('action="/api/auth/magic/verify"');
    // Rendering didn't consume it; the confirm POST does.
    expect(await consumeMagicLink(link!.token, [])).toBe(seed.admin.principal.id);
    const used = await render(link!.token);
    expect(used).not.toContain("admin@test.example");
    expect(used).not.toContain('action="/api/auth/magic/verify"');
    expect(await render("mlk_nonsense")).not.toContain("<form");
  });

  it("the last admin can't be deactivated", async () => {
    await expect(withCommandTx((tx) => setPrincipalActive(tx, seed.system, { principalId: seed.admin.principal.id, active: false })))
      .rejects.toMatchObject({ details: { reason: "last_admin" } });
  });
});

describe("signing in while Foxden Admin manages people", () => {
  const ISSUER = "https://admin.fixture.test";
  let entries: Array<Record<string, unknown> & { cursor: string }> = [];
  const push = (kind: "granted" | "revoked", id: string, role = "member") => {
    const n = entries.length + 1, at = new Date().toISOString();
    entries.push({ kind, id: `e${n}`, orgId: "org", identityId: "idn", app: "sechura", externalUserId: id, cursor: String(n).padStart(20, "0"),
      ...(kind === "granted" ? { grantedAt: at, role, expiresAt: null } : { revokedAt: at, reason: "identity_suspended" }) });
  };
  const signIn = (email: string, app_role = "member") =>
    principalForCodefox({ iss: ISSUER, sub: `idn_${email}`, email, name: null, app_role, app_user_id: null } as unknown as AssertionClaims);

  beforeEach(async () => {
    await resetDb();
    entries = [];
    resetAccessFeedForTests();
    vi.stubGlobal("fetch", async (input: string) => {
      const since = new URL(input).searchParams.get("since") ?? "0";
      const fresh = entries.filter((e) => e.cursor > since);
      return Response.json({ entries: fresh, nextCursor: fresh.at(-1)?.cursor ?? since.padStart(20, "0"), servedAt: new Date().toISOString(), switchOffAfter: "0".padStart(20, "0") });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("the only manager still gets in when Admin names them a member, and stays the manager", async () => {
    const owner = await signIn("owner@codefox.test");
    expect(owner).toEqual(expect.any(String));
    expect(await signIn("owner@codefox.test")).toBe(owner);
    const [row] = await withCommandTx((tx) => tx.execute(sql`SELECT role FROM principal WHERE id = ${owner as string}`)) as unknown as Array<{ role: string }>;
    expect(row!.role).toBe("admin");
  });

  it("somebody Admin let in need not wait for the owner, whose account is made for them to find", async () => {
    // A guest's restricted assertion still sets nothing up.
    expect(await signIn("gus@client.test", "guest")).toEqual({ refuse: "setup_required" });
    const mo = await signIn("mo@codefox.test");
    expect(mo).toEqual(expect.any(String));
    const people = () => withCommandTx((tx) => tx.execute(sql`SELECT id, email, name, role FROM principal WHERE kind = 'member' ORDER BY email`)) as unknown as Promise<Array<{ id: string; email: string; name: string; role: string }>>;
    expect(await people()).toMatchObject([{ id: mo, role: "member" }, { email: "owner@codefox.test", name: "Owner", role: "admin" }]);
    const owner = await principalForCodefox({ iss: ISSUER, sub: "idn_owner", email: "owner@codefox.test", name: "Olive Hart", app_role: "admin", app_user_id: null } as unknown as AssertionClaims);
    expect(await people()).toMatchObject([{ id: mo }, { id: owner, name: "Olive Hart", role: "admin" }]);
  });

  it("somebody suspended is refused, and let back in is in at once", async () => {
    await signIn("owner@codefox.test", "admin");
    const mo = (await signIn("mo@codefox.test")) as string;
    push("revoked", mo);
    await syncPeopleFromAdmin();
    expect(await signIn("mo@codefox.test")).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    push("granted", mo);
    expect(await signIn("mo@codefox.test")).toBe(mo);
  });

  const kindOf = async (id: string) => (await withCommandTx((tx) => tx.execute(sql`SELECT kind, role FROM principal WHERE id = ${id}`)) as unknown as Array<{ kind: string; role: string | null }>)[0];
  const changes = async (id: string) => (await withCommandTx((tx) => tx.execute(sql`
    SELECT detail->>'from' AS a, detail->>'to' AS b FROM security_event WHERE subject_id = ${id} AND kind = 'principal.role_changed' ORDER BY at, id`)) as unknown as Array<{ a: string; b: string }>).map((x) => `${x.a}>${x.b}`);
  const reads = (id: string) => withCommandTx(async (tx) => [...(await loadAccessScope(tx, await loadActor(tx, id))).grants.keys()].length);

  it("a guest made a member in Admin becomes one, a member made a guest keeps only the boards they are on, and each is logged", async () => {
    const owner = (await signIn("owner@codefox.test", "admin")) as string;
    const kim = (await signIn("kim@out.test", "guest")) as string;
    const boards = await withCommandTx(async (tx) => {
      const admin = await loadActor(tx, owner, { recentAuth: true });
      return { workspaceId: admin.principal.workspaceId, admin, system: systemActor(await loadSystemPrincipal(tx, admin.principal.workspaceId)) };
    });
    const type = await makeType(boards, "job", "JOB");
    await makeBoard(boards, type.id, "open", { visibility: "org" });
    const shared = await makeBoard(boards, type.id, "shared", { visibility: "private" });
    await addMember(boards, shared.id, await withCommandTx((tx) => loadActor(tx, kim)));
    expect(await reads(kim)).toBe(1);

    expect(await signIn("kim@out.test")).toBe(kim);
    expect(await kindOf(kim)).toEqual({ kind: "member", role: "member" });
    expect(await reads(kim)).toBe(2);

    // At the next read of the feed, with nobody at the door; an open session does not carry the wider access on.
    const { token } = await withCommandTx((tx) => createSession(tx, kim, "codefox"));
    push("granted", kim, "guest");
    await syncPeopleFromAdmin();
    expect(await kindOf(kim)).toEqual({ kind: "guest", role: null });
    expect(await reads(kim)).toBe(1);
    expect(await actorFromSessionToken(token)).toBeNull();
    expect(await signIn("kim@out.test", "guest")).toBe(kim);
    await new Promise((r) => setTimeout(r, 5));
    push("granted", kim, "admin");
    resetAccessFeedForTests();
    await syncPeopleFromAdmin();
    expect(await kindOf(kim)).toEqual({ kind: "member", role: "admin" });
    expect(await changes(kim)).toEqual(["guest>member", "member>guest", "guest>admin"]);
  });

  it("a sign-in through Admin is as recent as the one Admin vouches for", async () => {
    const { id } = (await seedWorkspace()).admin.principal;
    const recent = async (authTime?: number) => {
      const { token } = await withCommandTx((tx) => createSession(tx, id, "codefox", { authTime }));
      return (await actorFromSessionToken(token))!.recentAuth;
    };
    const now = Math.floor(Date.now() / 1000);
    expect(await recent(now - 60)).toBe(true);
    expect(await recent(now - 13 * 3600)).toBe(false);
    expect(await recent()).toBe(false);
  });

  it("an address alone never makes a guest a member, nor hands a guest a member's account", async () => {
    const seed = await seedWorkspace();
    const guest = await withCommandTx((tx) => createPrincipal(tx, seed.system, { kind: "guest", name: "Added here", email: "added@out.test" }));
    expect(await signIn("added@out.test")).toBe(guest.id);
    push("granted", guest.id);
    await syncPeopleFromAdmin();
    expect(await signIn("added@out.test")).toBe(guest.id);
    expect(await kindOf(guest.id)).toEqual({ kind: "guest", role: null });

    const member = await withCommandTx((tx) => createPrincipal(tx, seed.system, { kind: "member", name: "Works here", email: "works@test.example" }));
    expect(await signIn("works@test.example", "guest")).toBeNull();
    expect(await kindOf(member.id)).toEqual({ kind: "member", role: "member" });
  });

  it("the last manager made a guest is refused, and changes nothing", async () => {
    const owner = (await signIn("owner@codefox.test", "admin")) as string;
    expect(await signIn("owner@codefox.test", "guest")).toBeNull();
    expect(await kindOf(owner)).toEqual({ kind: "member", role: "admin" });
  });
});
