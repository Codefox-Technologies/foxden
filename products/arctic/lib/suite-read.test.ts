import { randomUUID } from "node:crypto";
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { Meeting, MeetingVisibility } from "./types";

/**
 * Arctic's find and may-see for the suite graph (Library phase 4), against a real Postgres: the predicate is SQL,
 * and SQL is the half that can silently disagree with `canViewMeetingById`. Every leak test the plan names is
 * here, and the agreement test checks find, may-see and `canViewMeetingById` against each other for every reader
 * and every meeting.
 */

vi.mock("server-only", () => ({}));
const feed = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("./access", () => ({
  decideAccess: vi.fn(async (id: string) =>
    feed.denied.has(id) ? { allow: false, wouldDeny: true, reason: "revoked" } : { allow: true, wouldDeny: false, reason: null },
  ),
}));

const testDb = await createTestDatabase();
const { applySchema, canViewMeetingById, getDb, upsertMeeting } = await import("./db");
const { SUITE_READ_TOKEN_TYP, createReaderTokenVerifier } = await import("@codefox/shared/auth/reader-token.ts");
const { SUITE_MCP_TOKEN_TYP } = await import("@codefox/shared/mcp/suite-token.ts");
const { buildSuiteFind, buildSuiteMaySee } = await import("@codefox/shared/contracts/suite-graph.ts");
const { serveSuiteRead, suiteReadVerifier } = await import("./suite-read");

await applySchema();

const ISSUER = "https://auth.suite.test";
const APP_URL = "https://meet.acme.test";
const ORG = "org_acme";
const ORG2 = "org_other";

type Who = { id: string; email: string; org: string; role: "admin" | "member" };
const owner: Who = { id: "u_owner", email: "owner@acme.test", org: ORG, role: "member" };
const invitee: Who = { id: "u_invitee", email: "invitee@acme.test", org: ORG, role: "member" };
const sharee: Who = { id: "u_sharee", email: "sharee@acme.test", org: ORG, role: "member" };
const member: Who = { id: "u_member", email: "member@acme.test", org: ORG, role: "member" };
const admin: Who = { id: "u_admin", email: "admin@acme.test", org: ORG, role: "admin" };
const off: Who = { id: "u_off", email: "off@acme.test", org: ORG, role: "admin" };
const denied: Who = { id: "u_denied", email: "denied@acme.test", org: ORG, role: "admin" };
const other: Who = { id: "u_other", email: "other@other.test", org: ORG2, role: "admin" };
const READERS = [owner, invitee, sharee, member, admin, other];

const M_PRIVATE = "m_privatemtg01";
const M_ADMINS = "m_adminsmtg001";
const M_ORG = "m_orgmeeting01";
const M_ELSEWHERE = "m_othermtg0001";
const MEETINGS = [M_PRIVATE, M_ADMINS, M_ORG, M_ELSEWHERE];

function meeting(id: string, visibility: MeetingVisibility, title: string, startedAt: string, extra: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: ORG,
    createdBy: owner.id,
    botId: `bot_${id}`,
    visibility,
    title,
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt,
    durationSec: 0,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...extra,
  };
}

let privateKey: CryptoKey;
let kid: string;
let jwksFetch: typeof fetch;
let verify: ReturnType<typeof createReaderTokenVerifier>;
const previousAppUrl = process.env.APP_URL;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  kid = await calculateJwkThumbprint(jwk);
  const body = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  jwksFetch = (async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  verify = createReaderTokenVerifier({ issuer: ISSUER, appId: "recall", fetchImpl: jwksFetch });
  process.env.APP_URL = `${APP_URL}/`;

  const db = getDb()!;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme'), (${ORG2}, 'other.test', 'Other')`;
  for (const u of [owner, invitee, sharee, member, admin, off, denied, other]) {
    await db`insert into users (id, email, name, org_id, role) values (${u.id}, ${u.email}, ${u.id}, ${u.org}, ${u.role})`;
  }
  await db`update users set deactivated_at = '2026-09-01T00:00:00.000Z' where id = ${off.id}`;
  feed.denied.add(denied.id);

  await upsertMeeting(
    meeting(M_PRIVATE, "private", "Apex pricing", "2026-08-20T10:00:00.000Z", {
      // Mixed case on purpose: the participant arm compares addresses lower-cased.
      invitedAttendees: [{ email: "Invitee@Acme.test", displayName: "Invitee", responseStatus: "accepted", isOrgMember: true }],
      sharedWith: ["sharee@acme.test"],
    }),
  );
  await upsertMeeting(meeting(M_ADMINS, "admins", "Apex board prep", "2026-08-22T10:00:00.000Z"));
  await upsertMeeting(meeting(M_ORG, "org", "Apex weekly sync", "2026-08-24T10:00:00.000Z"));
  await upsertMeeting(meeting(M_ELSEWHERE, "org", "Apex elsewhere", "2026-08-26T10:00:00.000Z", { orgId: ORG2, createdBy: other.id }));
});

afterAll(async () => {
  if (previousAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = previousAppUrl;
  await testDb.drop();
});

type Op = "find" | "may_see";
type TokenOpts = { op?: Op; typ?: string; aud?: string; azp?: string };

/** A reader-bound token for this person, as Admin mints one. The email and org are Admin's, never Arctic's. */
async function token(appUserId: string, op: Op, opts: TokenOpts = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: "someone-else@console.test",
    name: "Reader",
    orgId: "org_console",
    app_user_id: appUserId,
    app_role: "admin",
    grants: [{ app: "recall", role: "admin" }],
    azp: opts.azp ?? "library",
    op: opts.op ?? op,
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_READ_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "recall")
    .setSubject("idn_reader")
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setJti(randomUUID())
    .sign(privateKey);
}

function request(body: unknown, bearer: string | null, contentType = "application/json"): Request {
  return new Request(`${APP_URL}/api/suite/read`, {
    method: "POST",
    headers: { "content-type": contentType, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function ask(who: Who, body: { op: Op }, opts: TokenOpts = {}): Promise<Response> {
  return serveSuiteRead(request(body, await token(who.id, body.op, opts)), verify);
}

type Answer = { v: 1; records: { ref: string; title: string; detail: string | null; url: string }[] };
const ids = (answer: Answer) => answer.records.map((r) => r.ref.replace(/^meeting\//, ""));

async function maySee(who: Who, meetingIds: string[]): Promise<string[]> {
  const res = await ask(who, buildSuiteMaySee(meetingIds.map((id) => ({ type: "meeting", id }))));
  expect(res.status).toBe(200);
  return ids((await res.json()) as Answer).sort();
}

async function find(who: Who, q: string, limit?: number): Promise<string[]> {
  const res = await ask(who, buildSuiteFind({ q, limit }));
  expect(res.status).toBe(200);
  return ids((await res.json()) as Answer);
}

describe("visible", () => {
  it("a private meeting to its invitee and to its sharee, through both operations", async () => {
    for (const who of [invitee, sharee]) {
      expect(await maySee(who, [M_PRIVATE]), who.id).toEqual([M_PRIVATE]);
      expect(await find(who, "pricing"), who.id).toEqual([M_PRIVATE]);
    }
  });

  it("find reaches the private meeting an invitee was asked to, which searchMeetings' predicate would miss", async () => {
    expect(await find(invitee, "apex")).toEqual([M_ORG, M_PRIVATE]);
  });
});

describe("not visible", () => {
  it("a private meeting to a non-participant, even a manager", async () => {
    for (const who of [member, admin]) {
      expect(await maySee(who, [M_PRIVATE]), who.id).toEqual([]);
      expect(await find(who, "pricing"), who.id).toEqual([]);
    }
  });

  it("an managers meeting to a member (and it is to a manager)", async () => {
    expect(await maySee(member, [M_ADMINS])).toEqual([]);
    expect(await find(member, "board")).toEqual([]);
    expect(await maySee(admin, [M_ADMINS])).toEqual([M_ADMINS]);
  });

  it("a meeting in another organisation, either way round", async () => {
    expect(await maySee(member, [M_ELSEWHERE])).toEqual([]);
    expect(await find(member, "elsewhere")).toEqual([]);
    expect(await maySee(other, [M_ORG, M_ADMINS, M_PRIVATE])).toEqual([]);
    expect(await find(other, "apex")).toEqual([M_ELSEWHERE]);
  });

  it("anything to a deactivated user, or to one the access feed denies, or to an unknown id", async () => {
    const nobody: Who = { ...member, id: "u_nobody" };
    for (const who of [off, denied, nobody]) {
      for (const body of [buildSuiteMaySee([{ type: "meeting", id: M_ORG }]), buildSuiteFind({ q: "apex" })]) {
        const res = await ask(who, body);
        expect(res.status, `${who.id} ${body.op}`).toBe(401);
        expect(await res.json()).toEqual({ error: "unauthorized" });
      }
    }
  });

  it("a meeting that does not exist", async () => {
    expect(await maySee(owner, [M_ORG, "m_nosuchmeet01"])).toEqual([M_ORG]);
  });
});

describe("agreement", () => {
  it("find, may-see and canViewMeetingById agree for every reader and every meeting", async () => {
    for (const who of READERS) {
      const found = new Set(await find(who, "apex"));
      const seen = new Set(await maySee(who, MEETINGS));
      for (const id of MEETINGS) {
        const canView = await canViewMeetingById(id, who.org, who.id, who.email, who.role);
        expect({ who: who.id, id, found: found.has(id), seen: seen.has(id) }).toEqual({ who: who.id, id, found: canView, seen: canView });
      }
    }
  });
});

describe("the answer", () => {
  it("names each meeting by its title, its date and its /m/ address on APP_URL", async () => {
    const res = await ask(owner, buildSuiteMaySee([{ type: "meeting", id: M_ORG }]));
    expect(await res.json()).toEqual({
      v: 1,
      records: [{ ref: `meeting/${M_ORG}`, title: "Apex weekly sync", detail: "24 Aug 2026", url: `${APP_URL}/m/apex-weekly-sync-orgmeeting01` }],
    });
  });

  it("find is newest first, any case, and stops at the limit", async () => {
    expect(await find(owner, "APEX")).toEqual([M_ORG, M_ADMINS, M_PRIVATE]);
    expect(await find(owner, "apex", 2)).toEqual([M_ORG, M_ADMINS]);
  });

  it("find takes LIKE's own characters literally", async () => {
    expect(await find(owner, "%")).toEqual([]);
    expect(await find(owner, "_")).toEqual([]);
    expect(await find(owner, "\\")).toEqual([]);
  });
});

describe("the call", () => {
  it("refuses a missing bearer", async () => {
    const res = await serveSuiteRead(request(buildSuiteFind({ q: "apex" }), null), verify);
    expect(res.status).toBe(401);
  });

  it("refuses a token for the other operation, a replay, another product's token and another token class", async () => {
    const body = buildSuiteMaySee([{ type: "meeting", id: M_ORG }]);
    expect((await ask(owner, body, { op: "find" })).status).toBe(401);
    expect((await ask(owner, body, { aud: "fennec" })).status).toBe(401);
    expect((await ask(owner, body, { azp: "pampas" })).status).toBe(401);
    expect((await ask(owner, body, { typ: SUITE_MCP_TOKEN_TYP })).status).toBe(401);
    expect((await ask(owner, body, { typ: "JWT" })).status).toBe(401);

    const once = await token(owner.id, "may_see");
    expect((await serveSuiteRead(request(body, once), verify)).status).toBe(200);
    expect((await serveSuiteRead(request(body, once), verify)).status).toBe(401);
  });

  it("refuses a body it cannot read, or one naming a record Arctic does not have, before it looks at the token", async () => {
    const bearer = await token(owner.id, "may_see");
    for (const req of [
      request("{not json", bearer),
      request(buildSuiteMaySee([{ type: "meeting", id: M_ORG }]), bearer, "text/plain"),
      request({ v: 1, op: "may_see", refs: ["deal/dl_1"] }, bearer),
      request({ v: 1, op: "find", q: "apex", types: ["deal"], limit: 5 }, bearer),
    ]) {
      const res = await serveSuiteRead(req, verify);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_body" });
    }
    // Never verified above, so still good for one use.
    expect((await serveSuiteRead(request(buildSuiteMaySee([{ type: "meeting", id: M_ORG }]), bearer), verify)).status).toBe(200);
  });

  it("is not configured without an issuer or without APP_URL", async () => {
    expect(suiteReadVerifier({})).toBeNull();
    expect(suiteReadVerifier({ CODEFOX_AUTH_ISSUER: "  " })).toBeNull();
    const body = buildSuiteFind({ q: "apex" });
    expect((await serveSuiteRead(request(body, await token(owner.id, "find")), null)).status).toBe(503);

    const saved = process.env.APP_URL;
    const savedPublic = process.env.PUBLIC_BASE_URL;
    delete process.env.APP_URL;
    delete process.env.PUBLIC_BASE_URL;
    try {
      const res = await serveSuiteRead(request(body, await token(owner.id, "find")), verify);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not_configured" });
    } finally {
      process.env.APP_URL = saved;
      if (savedPublic !== undefined) process.env.PUBLIC_BASE_URL = savedPublic;
    }
  });
});

describe("POST /api/suite/read", () => {
  const previousIssuer = process.env.CODEFOX_AUTH_ISSUER;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (previousIssuer === undefined) delete process.env.CODEFOX_AUTH_ISSUER;
    else process.env.CODEFOX_AUTH_ISSUER = previousIssuer;
  });

  it("answers with the process verifier once the issuer is set, and 503s without it", async () => {
    const { POST } = await import("@/app/api/suite/read/route");
    const body = buildSuiteMaySee([{ type: "meeting", id: M_PRIVATE }]);

    delete process.env.CODEFOX_AUTH_ISSUER;
    expect((await POST(request(body, await token(invitee.id, "may_see")))).status).toBe(503);

    // A trailing slash on purpose: the issuer is normalised through lib/deployment.ts.
    process.env.CODEFOX_AUTH_ISSUER = `${ISSUER}/`;
    vi.stubGlobal("fetch", jwksFetch);
    const res = await POST(request(body, await token(invitee.id, "may_see")));
    expect(res.status).toBe(200);
    expect(ids((await res.json()) as Answer)).toEqual([M_PRIVATE]);
  });
});
