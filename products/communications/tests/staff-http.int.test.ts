import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listStaff, login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { GET as staffGet, POST as staffPost } from "@/app/api/staff/route";
import { PATCH as staffPatch } from "@/app/api/staff/[id]/route";
import { POST as inboxGrantsPost } from "@/app/api/staff/[id]/inbox-grants/route";
import { PATCH as rolePatch } from "@/app/api/staff/[id]/role/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * `tests/staff.int.test.ts` drives `lib/auth/service` directly, so until this file nothing exercised
 * `/api/staff*` over HTTP at all: `requireSameOrigin` and `requireStaffAdmin(request, db, true)` were
 * unproven on every one of these four handlers. They are admin-only writes against accounts and access,
 * which is not a place to rest on "the routes all look the same" — so the guards are asserted once per
 * handler, from a table, rather than once on the route that happened to be added last.
 */

const BASE_URL = "https://communications.example.test";
const INBOX_ID = "00000000-0000-4000-8000-000000000001";
const PASSWORD = "a-long-test-password";
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

type Write = { name: string; handler: Handler; method: string; path: (id: string) => string; body: unknown };

/** The four admin-only staff writes, each with a body its schema accepts, so only the guards can refuse. */
const WRITES: Write[] = [
  {
    name: "POST /api/staff",
    handler: staffPost,
    method: "POST",
    path: () => "/api/staff",
    body: { email: "added@example.test", name: "Added", password: PASSWORD, role: "member" },
  },
  {
    name: "PATCH /api/staff/:id",
    handler: staffPatch,
    method: "PATCH",
    path: (id) => `/api/staff/${id}`,
    body: { active: false },
  },
  {
    name: "PATCH /api/staff/:id/role",
    handler: rolePatch,
    method: "PATCH",
    path: (id) => `/api/staff/${id}/role`,
    body: { role: "admin" },
  },
  {
    name: "POST /api/staff/:id/inbox-grants",
    handler: inboxGrantsPost,
    method: "POST",
    path: (id) => `/api/staff/${id}/inbox-grants`,
    body: { inboxId: INBOX_ID, action: "grant" },
  },
];

async function json(response: Response): Promise<Record<string, any>> {
  return response.json() as Promise<Record<string, any>>;
}

describe("staff HTTP transport", () => {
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
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  async function cookie(user: StaffUser): Promise<string> {
    return `communications_session=${(await login(db, { email: user.email, password: PASSWORD })).token}`;
  }

  async function fixture() {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: PASSWORD, role: "member" });
    return { admin, member, adminCookie: await cookie(admin), memberCookie: await cookie(member) };
  }

  function call(write: Write, id: string, options: { cookie?: string; actorId?: string; origin?: string; body?: unknown } = {}): Promise<Response> {
    const headers = new Headers({ "content-type": "application/json" });
    if (options.cookie) headers.set("cookie", options.cookie);
    if (options.actorId) headers.set("X-Communications-User", options.actorId);
    if (options.origin) headers.set("origin", options.origin);
    const request = new Request(new URL(write.path(id), BASE_URL), {
      method: write.method,
      headers,
      body: JSON.stringify(options.body ?? write.body),
    });
    return write.handler(request, { params: Promise.resolve({ id }) });
  }

  /** Nothing the refusals below attempt may have landed: no new account, no role, status or grant change. */
  async function untouched(admin: StaffUser, memberId: string) {
    const staff = await listStaff(db, admin);
    expect(staff.map((entry) => entry.email)).toEqual(["admin@example.test", "member@example.test"]);
    expect(staff.find((entry) => entry.id === memberId)).toMatchObject({ role: "member", status: "active", inboxIds: [] });
  }

  it.each(WRITES)("$name refuses a request with no Origin header, and writes nothing", async (write) => {
    const { admin, member, adminCookie } = await fixture();
    const response = await call(write, member.id, { cookie: adminCookie, actorId: admin.id });
    expect(response.status).toBe(403);
    expect((await json(response)).error.code).toBe("request.invalid_origin");
    await untouched(admin, member.id);
  });

  it.each(WRITES)("$name refuses a request from another origin, and writes nothing", async (write) => {
    const { admin, member, adminCookie } = await fixture();
    const response = await call(write, member.id, { cookie: adminCookie, actorId: admin.id, origin: "https://unrelated.example" });
    expect(response.status).toBe(403);
    expect((await json(response)).error.code).toBe("request.invalid_origin");
    await untouched(admin, member.id);
  });

  it.each(WRITES)("$name refuses an unauthenticated request, and writes nothing", async (write) => {
    const { admin, member } = await fixture();
    const response = await call(write, member.id, { origin: BASE_URL });
    expect(response.status).toBe(401);
    expect((await json(response)).error.code).toBe("auth.unauthenticated");
    await untouched(admin, member.id);
  });

  it.each(WRITES)("$name refuses a signed-in member, and writes nothing", async (write) => {
    const { admin, member, memberCookie } = await fixture();
    const response = await call(write, member.id, { cookie: memberCookie, actorId: member.id, origin: BASE_URL });
    expect(response.status).toBe(403);
    expect((await json(response)).error.code).toBe("auth.forbidden");
    await untouched(admin, member.id);
  });

  // `guardRequired` is the third argument on every one of these writes: a mutation must name the account it
  // believes it is acting as, so a page left open after a re-sign-in cannot write as whoever signed in next.
  it.each(WRITES)("$name refuses a write that does not name the signed-in account, and writes nothing", async (write) => {
    const { admin, member, adminCookie } = await fixture();
    const response = await call(write, member.id, { cookie: adminCookie, origin: BASE_URL });
    expect(response.status).toBe(409);
    expect((await json(response)).error.code).toBe("staff_session_changed");
    await untouched(admin, member.id);
  });

  it.each(WRITES)("$name refuses a write naming a different account, and writes nothing", async (write) => {
    const { admin, member, adminCookie } = await fixture();
    const response = await call(write, member.id, { cookie: adminCookie, actorId: member.id, origin: BASE_URL });
    expect(response.status).toBe(409);
    expect((await json(response)).error.code).toBe("staff_session_changed");
    await untouched(admin, member.id);
  });

  it.each(WRITES)("$name accepts the same request from an administrator on this origin", async (write) => {
    const { admin, member, adminCookie } = await fixture();
    const response = await call(write, member.id, { cookie: adminCookie, actorId: admin.id, origin: BASE_URL });
    expect(response.status).toBe(200);
  });

  // The read is the one staff route without the identity guard — it changes nothing, and the workspace fetches
  // it on mount — so it must still answer an administrator who sends no `X-Communications-User`, and refuse
  // everybody else.
  it("gates the staff list on an administrator without requiring the identity guard", async () => {
    const { admin, member, adminCookie, memberCookie } = await fixture();
    const read = (options: { cookie?: string } = {}) =>
      staffGet(new Request(new URL("/api/staff", BASE_URL), { headers: options.cookie ? { cookie: options.cookie } : {} }));

    const listed = await read({ cookie: adminCookie });
    expect(listed.status).toBe(200);
    expect((await json(listed)).data.map((entry: { id: string }) => entry.id)).toEqual([admin.id, member.id]);
    expect((await json(await read({ cookie: memberCookie }))).error.code).toBe("auth.forbidden");
    expect((await read({ cookie: memberCookie })).status).toBe(403);
    expect((await read()).status).toBe(401);
  });

  it("carries a promotion, a demotion and the stranding answer the settings page reads", async () => {
    const { admin, member, adminCookie } = await fixture();
    const role = WRITES.find((write) => write.name === "PATCH /api/staff/:id/role")!;
    const patch = (id: string, body: unknown) => call(role, id, { cookie: adminCookie, actorId: admin.id, origin: BASE_URL, body });

    const promoted = await patch(member.id, { role: "admin" });
    expect(promoted.status).toBe(200);
    expect((await json(promoted)).data).toMatchObject({ id: member.id, role: "admin", inboxIds: [] });

    // The demotion that strands: an administrator who never held a grant becomes a member who can see nothing.
    // `inboxIds: []` beside `role: "member"` is exactly what the settings page turns into its notice.
    const demoted = await patch(member.id, { role: "member" });
    expect((await json(demoted)).data).toMatchObject({ id: member.id, role: "member", inboxIds: [] });

    const granted = await call(WRITES.find((write) => write.name === "POST /api/staff/:id/inbox-grants")!, member.id, {
      cookie: adminCookie, actorId: admin.id, origin: BASE_URL,
    });
    expect((await json(granted)).data).toEqual({ result: "granted" });
    // Promote and demote again: the grant survives, so this round trip does not strand and raises no notice.
    await patch(member.id, { role: "admin" });
    expect((await json(await patch(member.id, { role: "member" }))).data).toMatchObject({ role: "member", inboxIds: [INBOX_ID] });

    const lastAdmin = await patch(admin.id, { role: "member" });
    expect(lastAdmin.status).toBe(409);
    expect((await json(lastAdmin)).error.code).toBe("auth.last_admin");

    const unknownRole = await patch(member.id, { role: "owner" });
    expect(unknownRole.status).toBe(400);
    expect((await json(unknownRole)).error.code).toBe("invalid_request");
    expect((await listStaff(db, admin)).find((entry) => entry.id === member.id)).toMatchObject({ role: "member", status: "active" });
  });
});
