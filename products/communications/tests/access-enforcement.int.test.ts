import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createSession, provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayToken } from "./helpers/gateway";

vi.mock("@/lib/mcp/suite-auth", async (importOriginal) => (await import("./helpers/gateway")).withTestGateway(await importOriginal()));

/**
 * The guarantee the access-feed pairing exists for, end to end: a grant revoked in Codefox
 * Admin takes away the credentials **this product issued**, not just the sign-in door.
 *
 * Admin already refuses to assert somebody with no `communications` grant, so nobody gets a
 * first session without one. What it could not reach, before `lib/access/feed.ts`, is what
 * happens next: a staff session lasts 8 hours and a personal read key — the MCP credential —
 * never expires, and both resolve purely from the local `users.status`. Revoking the grant
 * ended neither. These cases drive real rows and real credentials through the real guards;
 * only Admin's feed is stubbed.
 */

const BASE_URL = "https://communications.example.test";
const CURSOR = "2".padStart(20, "0");

const revokedPage = (userId: string) => ({
  entries: [{
    kind: "revoked", id: "rev_1", cursor: CURSOR, orgId: "org_codefox", identityId: "idn_1",
    app: "communications", externalUserId: userId, revokedAt: "2026-10-27T10:00:00.000Z",
    reason: "grant_revoked",
  }],
  nextCursor: CURSOR,
  servedAt: "2026-10-27T10:00:05.000Z",
});

/** Admin's feed, answering that this user's grant is gone. */
function stubRevoked(userId: string) {
  vi.stubGlobal("fetch", async () =>
    new Response(JSON.stringify(revokedPage(userId)), { headers: { "content-type": "application/json" } }));
}

describe("a revocation in Admin reaches the credentials Culpeo issued", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });

  beforeEach(async () => {
    vi.resetModules();
    delete (globalThis as Record<string, unknown>).__codefoxAccess;
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "s".repeat(32);
    delete process.env.ACCESS_ENFORCEMENT;
    await resetTestDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await close();
  });

  const operator = () =>
    provisionUser(db, { email: "staff@example.test", name: "Staff", password: "a-fixture-password", role: "admin" });

  const withCookie = (token: string) =>
    new Request(new URL("/api/workspace", BASE_URL), { headers: { cookie: `communications_session=${token}` } });

  it("enforce refuses a live staff session whose grant was revoked", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const user = await operator();
    const session = await createSession(db, user.id);
    stubRevoked(user.id);

    const { requireStaff } = await import("@/lib/http/auth");
    // 401, not 403: the workspace sends a person to sign in on a 401, and Admin's own
    // `no_grant` refusal is the honest wall there.
    await expect(requireStaff(withCookie(session.token), db)).rejects.toMatchObject({
      code: "auth.access_revoked",
      status: 401,
    });
  });

  it("enforce refuses a gateway call for an operator whose grant was revoked", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const user = await operator();
    const key = gatewayToken(user.id);
    stubRevoked(user.id);

    const { requireGatewayActor } = await import("@/lib/http/auth");
    const request = new Request(new URL("/api/suite/tools", BASE_URL), { headers: { authorization: `Bearer ${key}` } });
    await expect(requireGatewayActor(request, db)).rejects.toMatchObject({
      code: "auth.access_revoked",
      status: 401,
    });
  });

  it("enforce refuses that operator in Slack too, linked or not, and tells them of nothing new", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const user = await operator();
    const other = await provisionUser(db, { email: "kept@example.test", name: "Kept", password: "a-fixture-password", role: "admin" });
    const inboxId = "00000000-0000-4000-8000-000000000001";
    const [connectionId, contactId, conversationId] = [randomUUID(), randomUUID(), randomUUID()];
    await db.execute(sql`insert into slack_connections (id, team_id, team_name, bot_user_id, bot_id, bot_token_box, signing_secret_box) values (${connectionId}, 'T0TEAM', 'Team', 'U0BOT', 'B0BOT', 'box', 'box')`);
    await db.execute(sql`insert into contacts (id, name) values (${contactId}, 'Priya')`);
    await db.execute(sql`insert into conversations (id, inbox_id, contact_id, subject, preview, handled_by) values (${conversationId}, ${inboxId}, ${contactId}, 'My order', 'My order', 'people')`);
    const { resolveSlackAuthor } = await import("@/lib/slack/identity");
    const backend = { userProfile: async (_token: string, id: string) => ({ kind: "ok", value: { teamId: "T0TEAM", email: id === "U1AAA" ? "staff@example.test" : "kept@example.test", isBot: false, deleted: false } }) };
    const from = (slackUserId: string) => resolveSlackAuthor(db, backend as never, { connectionId, teamId: "T0TEAM", token: "t", slackUserId, inboxId, conversationId });
    const granted = [user, other].map((who, i) => ({ kind: "granted", id: `grt_${i}`, cursor: "1".padStart(20, "0"), orgId: "org_codefox", identityId: `idn_${i + 1}`, app: "communications", externalUserId: who.id, role: "admin", grantedAt: "2026-10-01T10:00:00.000Z", expiresAt: null }));
    const feed = (page: { entries: unknown[]; nextCursor: string }) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ servedAt: "2026-10-27T10:00:05.000Z", ...page }), { headers: { "content-type": "application/json" } }));
    feed({ entries: granted, nextCursor: "1".padStart(20, "0") });
    expect(await from("U1AAA")).toMatchObject({ outcome: "ok", linked: true });

    vi.resetModules();
    delete (globalThis as Record<string, unknown>).__codefoxAccess;
    feed({ entries: [...granted, ...revokedPage(user.id).entries], nextCursor: CURSOR });
    const { resolveSlackAuthor: again } = await import("@/lib/slack/identity");
    const later = (slackUserId: string) => again(db, backend as never, { connectionId, teamId: "T0TEAM", token: "t", slackUserId, inboxId, conversationId });
    expect(await later("U1AAA")).toMatchObject({ outcome: "refused", reason: "no_account" });
    expect(await later("U1AAA")).toMatchObject({ outcome: "refused", reason: "no_account" });
    expect(await db.execute(sql`select 1 from slack_user_links`)).toHaveLength(0);
    expect(await later("U2BBB")).toMatchObject({ outcome: "ok" });

    const { notify } = await import("@/lib/domain/notifications");
    const { WAITING_KINDS } = await import("@/lib/domain/notification-words");
    await notify(db, { kind: WAITING_KINDS[0]!, conversationId, actorName: "Priya", to: "everyone" });
    expect((await db.execute(sql`select user_id::text as id from inbox_notices`)).map((r) => r.id)).toEqual([other.id]);
  });

  it("shadow lets the same revoked operator through — the default never locks anybody out", async () => {
    const user = await operator();
    const session = await createSession(db, user.id);
    const key = gatewayToken(user.id);
    stubRevoked(user.id);

    const { requireStaff, requireGatewayActor } = await import("@/lib/http/auth");
    expect((await requireStaff(withCookie(session.token), db)).id).toBe(user.id);
    const request = new Request(new URL("/api/suite/tools", BASE_URL), { headers: { authorization: `Bearer ${key}` } });
    expect((await requireGatewayActor(request, db)).id).toBe(user.id);
  });

  it("an unpaired instance never asks and never refuses, even under enforce", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const user = await operator();
    const session = await createSession(db, user.id);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("{}", { headers: { "content-type": "application/json" } });
    });

    const { requireStaff } = await import("@/lib/http/auth");
    expect((await requireStaff(withCookie(session.token), db)).id).toBe(user.id);
    // Most installs are this one, and this guard is now on every authenticated request.
    expect(calls).toEqual([]);
  });
});
