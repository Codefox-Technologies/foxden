import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { calculateJwkThumbprint, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BUG_INTAKE_PATH } from "@codefox/shared/contracts/bug-report.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { signMemberInvitation, type MemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { GET as mirror } from "@/app/api/admin/mirror/route";
import { POST as members } from "@/app/api/admin/members/route";
import { GET as callback } from "@/app/api/auth/codefox/callback/route";
import { GET as start } from "@/app/api/auth/codefox/start/route";
import { POST as bugReport } from "@/app/api/bug-report/route";
import { accessCursor, decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";

const CODEFOX_OAUTH_COOKIE = auth.cookieNames.codefoxOauth;
import { getDb } from "@/lib/db/client";
import { accessFeed, audit, organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedDocPage, type Seeded } from "@/lib/test/factories";

/**
 * Library paired with Foxden Admin, end to end through its own routes: sign-in with an assertion
 * Admin signed for `library`, the link report and the feed that follows it, a revocation reaching a
 * signed-in person, the bug button's relay to Pulse, Admin's member invitation (an agent filed beside
 * its owner) and the Suite panel's mirror. Admin and Pulse are a fetch stub that checks every
 * signature with the secrets each side would hold; the database, the routes and the shared verifiers
 * are real.
 */

const ADMIN = "https://admin.pairing.test";
const PULSE = "https://pulse.pairing.test";
const FEED_SECRET = "library-feed-secret-of-at-least-32-characters";
const BUG_SECRET = "library-bug-intake-secret-of-32-characters";

const saved = vi.hoisted(() => {
  const keys = ["CODEFOX_AUTH_ISSUER", "CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET", "ACCESS_ENFORCEMENT", "PULSE_ORIGIN", "PULSE_BUG_INTAKE_SECRET"];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  // Set before anything reads the environment: `env()` parses once.
  Object.assign(process.env, {
    CODEFOX_AUTH_ISSUER: "https://admin.pairing.test",
    CODEFOX_AUTH_ORIGIN: "https://admin.pairing.test",
    CODEFOX_AUTH_FEED_SECRET: "library-feed-secret-of-at-least-32-characters",
    ACCESS_ENFORCEMENT: "enforce",
    PULSE_ORIGIN: "https://pulse.pairing.test",
    PULSE_BUG_INTAKE_SECRET: "library-bug-intake-secret-of-32-characters",
  });
  return before;
});

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => (value ? jar.set(name, value) : jar.delete(name)),
  }),
}));

// Admin's signing key, published as its JWKS is.
const key = generateKeyPairSync("ed25519");
let kid: string;
let jwk: JWK;

/** An assertion as Admin's issuer mints one: EdDSA over its claims, for one app. */
function assertion(claims: Record<string, unknown>): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const head = `${b64({ alg: "EdDSA", kid, typ: "JWT" })}.${b64(claims)}`;
  return `${head}.${edSign(null, Buffer.from(head), key.privateKey).toString("base64url")}`;
}

const cursor = (n: number) => String(n).padStart(20, "0");

/** What the fake Admin and Pulse have been asked, and what they will answer. */
const admin = {
  token: "",
  links: [] as Array<{ identityId: string; app: string; externalUserId: string }>,
  feed: [] as Array<Record<string, unknown>>,
  reports: [] as Array<Record<string, unknown>>,
};

function fakeSuite(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  const body = String(init?.body ?? "");
  const json = (status: number, value: unknown) => Response.json(value, { status });
  if (url.origin === ADMIN && url.pathname === "/.well-known/jwks.json") return json(200, { keys: [jwk] });
  if (url.origin === ADMIN && url.pathname === "/api/token") {
    expect(JSON.parse(body)).toMatchObject({ code: "code-1", client_id: "library" });
    return json(200, { assertion: admin.token, expires_in: 120 });
  }
  if (url.origin === ADMIN && url.pathname === "/api/link") {
    const ts = headers.get(TIMESTAMP_HEADER)!;
    if (!verifySignature(signedBodyPayload(ts, body), FEED_SECRET, headers.get(SIGNATURE_HEADER))) return json(401, { error: "bad_signature" });
    const link = JSON.parse(body);
    admin.links.push(link);
    // Admin re-emits the person's live grant against the id Library just reported.
    admin.feed.push({ kind: "granted", orgId: "org_x", id: `grt_${admin.feed.length}`, identityId: link.identityId, app: "library", externalUserId: link.externalUserId, grantedAt: new Date(Date.now() - 1000).toISOString(), role: "member", expiresAt: null, cursor: cursor(admin.feed.length + 1) });
    return json(200, { ok: true });
  }
  if (url.origin === ADMIN && url.pathname === "/api/feed/access-changes") {
    const path = url.pathname + url.search;
    if (!verifySignature(feedSigningPayload(headers.get(TIMESTAMP_HEADER)!, path), FEED_SECRET, headers.get(SIGNATURE_HEADER))) return json(401, { error: "bad_signature" });
    expect(url.searchParams.get("app")).toBe("library");
    const since = url.searchParams.get("since")!;
    const entries = admin.feed.filter((e) => (e.cursor as string) > since);
    return json(200, { entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: new Date().toISOString() });
  }
  if (url.origin === PULSE && url.pathname === BUG_INTAKE_PATH) {
    if (!verifySignature(body, BUG_SECRET, headers.get(SIGNATURE_HEADER))) return json(401, { error: "bad_signature" });
    admin.reports.push(JSON.parse(body));
    return json(200, { ref: "FOX-1" });
  }
  throw new Error(`unexpected fetch: ${url}`);
}

let org: Seeded;
/** The seeded organisation's domain: its admin is `admin@<domain>`. */
let domain: string;

beforeAll(async () => {
  jwk = { ...(key.publicKey.export({ format: "jwk" }) as JWK), use: "sig", alg: "EdDSA" };
  kid = await calculateJwkThumbprint(jwk, "sha256");
  jwk.kid = kid;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => fakeSuite(input, init)));
  // The fake Admin's feed starts empty on every run, so its fold (kept in the database by origin, 0015) does too.
  await getDb().delete(accessFeed).where(eq(accessFeed.origin, ADMIN));
  // Past first boot: an organisation with its admin, which Admin's assertion will name.
  org = await seedDocPage();
  [{ domain }] = await getDb().select({ domain: organisations.domain }).from(organisations).where(eq(organisations.id, org.organisationId));
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("signing in through Foxden Admin", () => {
  const email = () => `ada@${domain}`;
  let adaId: string;

  async function signInWith(claims: Record<string, unknown>): Promise<string> {
    jar.clear();
    const begun = await start(new Request("http://localhost:3000/api/auth/codefox/start"));
    const authorize = new URL(begun.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe(`${ADMIN}/api/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe("library");
    expect(jar.has(CODEFOX_OAUTH_COOKIE)).toBe(true);
    const now = Math.floor(Date.now() / 1000);
    admin.token = assertion({ iss: ADMIN, aud: "library", sub: "idn_ada", iat: now, exp: now + 120, jti: newId("job"), email: email(), name: "Ada", orgId: org.organisationId, app_user_id: null, app_role: "member", grants: [{ app: "library", role: "member" }], ...claims });
    const back = await callback(new Request(`http://localhost:3000/api/auth/codefox/callback?code=code-1&state=${authorize.searchParams.get("state")}`));
    return back.headers.get("location")!;
  }

  it("refuses an assertion Admin minted for another product", async () => {
    expect(await signInWith({ aud: "fennec" })).toBe("http://localhost:3000/login?error=failed");
    expect(jar.has(SESSION_COOKIE)).toBe(false);
  });

  it("admits a person Admin granted Library, in the organisation the assertion names, and reports the link", async () => {
    expect(await signInWith({})).toBe("http://localhost:3000/");
    expect(jar.has(SESSION_COOKIE)).toBe(true);
    const [ada] = await getDb().select().from(users).where(eq(users.email, email()));
    expect(ada).toMatchObject({ organisationId: org.organisationId, kind: "person", role: "member" });
    adaId = ada!.id;
    expect(admin.links).toEqual([{ identityId: "idn_ada", app: "library", externalUserId: adaId }]);
  });

  it("folds the grant Admin re-emitted before the first page, so enforce lets them in", async () => {
    expect(await decideAccess(adaId)).toEqual({ allow: true, wouldDeny: false, reason: null });
  });

  it("relays a bug report to Pulse as Library, with the reporter and organisation from the session", async () => {
    const res = await bugReport(
      new Request("http://localhost:3000/api/bug-report", {
        method: "POST",
        body: JSON.stringify({ kind: "bug", severity: "low", description: "The page tree does not refresh.", context: { capturedAt: new Date().toISOString() } }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ref: "FOX-1" });
    expect(admin.reports).toHaveLength(1);
    expect(admin.reports[0]).toMatchObject({ source: "library", orgId: org.organisationId, reporter: { email: email(), name: "Ada" } });
  });

  it("ends a signed-in person's access when Admin revokes the grant", async () => {
    admin.feed.push({ kind: "revoked", orgId: "org_x", id: "rev_ada", identityId: "idn_ada", app: "library", externalUserId: adaId, revokedAt: new Date().toISOString(), reason: "grant_revoked", cursor: cursor(admin.feed.length + 1) });
    await refreshAccessNow();
    expect(await decideAccess(adaId)).toMatchObject({ allow: false, reason: "grant_revoked" });
    expect(await accessCursor()).toBe(cursor(admin.feed.length));
  });
});

describe("Admin's member invitation", () => {
  const post = (invitation: Omit<MemberInvitation, "v" | "app" | "identityId" | "role"> & { app?: "library" | "corsac" }, secret = FEED_SECRET) => {
    const signed = signMemberInvitation({ v: 1, app: "library", identityId: newId("job"), role: "member", ...invitation }, secret, Date.now() / 1000);
    return members(new Request("http://localhost:3000/api/admin/members", { method: "POST", headers: signed.headers, body: signed.body }));
  };

  it("takes a person whose domain no organisation holds without writing anything: their account is made at their first sign-in", async () => {
    // A domain an organisation holds makes the account at once and answers `created` (lib/auth/members-person.int.test.ts).
    const address = `new-${Date.now()}@unheld-${Date.now()}.test`;
    const res = await post({ email: address, name: "New", kind: "person" });
    expect(await res.json()).toEqual({ status: "invited", externalUserId: null });
    expect(await getDb().select().from(users).where(eq(users.email, address))).toEqual([]);
  });

  it("reports a person it already has, by their Library id", async () => {
    const res = await post({ email: `ADMIN@${domain}`, name: null, kind: "person" });
    expect(await res.json()).toEqual({ status: "exists", externalUserId: org.userId, deactivated: false });
  });

  it("makes an agent a member of its owner's organisation, with the owner recorded beside it", async () => {
    const address = `decks-${Date.now()}@agents.codefox.test`;
    const res = await post({ email: address, name: "Decks", kind: "agent", ownerAppUserId: org.userId });
    const answer = await res.json();
    expect(answer).toMatchObject({ status: "created" });
    const [agent] = await getDb().select().from(users).where(eq(users.id, answer.externalUserId));
    expect(agent).toMatchObject({ organisationId: org.organisationId, kind: "agent", role: "member", ownerUserId: org.userId, name: "Decks", passwordHash: null });
    const [made] = await getDb().select().from(audit).where(and(eq(audit.subjectId, agent!.id), eq(audit.action, "user.added")));
    expect(made).toMatchObject({ actorId: null, detail: { via: "codefox-admin", kind: "agent", owner: org.userId } });
    // Sent again (a re-send from the console), it is the same agent.
    expect(await (await post({ email: address, name: "Decks", kind: "agent", ownerAppUserId: org.userId })).json()).toEqual({ status: "exists", externalUserId: agent!.id, deactivated: false });
  });

  it("refuses to place an agent whose owner it has no person for, and makes nothing", async () => {
    const [agentOwner] = await getDb().select({ id: users.id }).from(users).where(and(eq(users.organisationId, org.organisationId), eq(users.kind, "agent")));
    for (const ownerAppUserId of [undefined, "usr_nobody", agentOwner!.id]) {
      const address = `ownerless-${Date.now()}@agents.codefox.test`;
      const res = await post({ email: address, name: "Ownerless", kind: "agent", ownerAppUserId });
      expect(res.status, String(ownerAppUserId)).toBe(409);
      expect(await res.json()).toEqual({ error: "owner_unknown" });
      expect(await getDb().select().from(users).where(eq(users.email, address))).toEqual([]);
    }
  });

  it("attack: an agent invitation for a person's address is a conflict, never that person", async () => {
    const res = await post({ email: `admin@${domain}`, name: "Impostor", kind: "agent", ownerAppUserId: org.userId });
    expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
  });

  it("attack: refuses an invitation signed with another secret, or for another product", async () => {
    expect((await post({ email: `x@${domain}`, name: null, kind: "person" }, "a-different-secret-of-at-least-32-characters")).status).toBe(401);
    const forCorsac = signMemberInvitation({ v: 1, app: "corsac", identityId: "idn_x", role: "member", email: `x@${domain}`, name: null, kind: "person" }, FEED_SECRET, Date.now() / 1000);
    const res = await members(new Request("http://localhost:3000/api/admin/members", { method: "POST", headers: forCorsac.headers, body: forCorsac.body }));
    expect(res.status).toBe(401);
  });
});

describe("Admin's Suite panel", () => {
  const probe = (secret = FEED_SECRET) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return mirror(new Request("http://localhost:3000/api/admin/mirror", { headers: { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: signBody(`${ts}./api/admin/mirror`, secret) } }));
  };

  it("reports Library's people, roles, feed cursor and mode to the console that holds its secret", async () => {
    const res = await probe();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ app: "library", feedCursor: await accessCursor(), enforcement: "enforce", peopleManagedBy: "library" });
    expect(body.roles[org.userId]).toBe("admin");
    expect(body.users).toBe(Object.keys(body.roles).length);
  });

  it("attack: answers nothing to a probe signed with another secret", async () => {
    expect((await probe("a-different-secret-of-at-least-32-characters")).status).toBe(401);
  });
});
