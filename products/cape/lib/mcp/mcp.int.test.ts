import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { desc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";

/**
 * CC-25 against a real Postgres: the MCP route end to end, as the `foxden` gateway calls it (a fresh suite token per
 * call, from a local key pair): the role × tool matrix enforced by each route's own guard, an agent's record scope,
 * the single-tenant refusal, the confirm echo, and a live-call control
 * carrying the console's session. Nothing here reaches a phone provider or Fennec: no call is placed, and the one
 * engine relay a test needs (hold) is stubbed.
 */
const holds = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("@/lib/voice/inbound", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/voice/inbound")>(),
  holdCustomer: async (args: unknown) => { holds.calls.push(args); return { status: "ok", held: true }; },
}));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { callFixture } = await import("@/lib/test/calls");
const { CALL_SEARCH_DAYS } = await import("@/lib/calls/query");
const route = await import("@/app/api/mcp/route");
const { createMcpAuthenticate, dispatchMcp } = await import("./server");
const { SUITE_GATEWAY_KEY_ID } = await import("./suite-auth");
const { capeTools } = await import("./tools");
const contract = (await import("./mcp-contract.json")).default as Record<string, { role: "agent" | "lead" | "admin" }>;

type Role = "agent" | "lead" | "admin";
type Who = Role | "agent2";
const RANK: Record<Role, number> = { agent: 0, lead: 1, admin: 2 };
const base = env().BASE_URL;
const ISSUER = "https://admin.codefox.test";
let privateKey: CryptoKey, kid: string, authenticate: ReturnType<typeof createMcpAuthenticate>;
beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  kid = await calculateJwkThumbprint(jwk);
  const doc = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  const jwks = (async () => new Response(doc, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  authenticate = createMcpAuthenticate({ issuer: () => ISSUER, fetchImpl: jwks });
});
/** The gateway's single-use token naming this person's Cape id. */
async function tokenFor(userId: string) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: "x@cape.test", name: "X", orgId: "org_codefox", app_role: "member", app_user_id: userId, grants: [{ app: "cape", role: "member" }] })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: SUITE_MCP_TOKEN_TYP }).setIssuer(ISSUER).setAudience("cape")
    .setSubject("idn_x").setIssuedAt(iat).setExpirationTime(iat + 30).setJti(crypto.randomUUID()).sign(privateKey);
}

let rpcId = 0;
async function mcpWith(bearer: string | null, method: string, params?: unknown) {
  const res = await serveMcpPost(new Request(`${base}/api/mcp`, { method: "POST",
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }) }), { authenticate, dispatch: dispatchMcp });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}
const mcp = async (who: Who, method: string, params?: unknown) => mcpWith(await tokenFor(owners[who]), method, params);
async function call(who: Who, name: string, args: Record<string, unknown> = {}) {
  const r = await mcp(who, "tools/call", { name, arguments: args });
  const result = r.body.result as { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
  return { text: result.content[0].text, isError: result.isError === true, data: result.structuredContent };
}
async function listed(who: Who) {
  return ((await mcp(who, "tools/list")).body.result.tools as { name: string }[]).map(t => t.name).sort();
}

/** Arguments shaped well enough to reach a route's guard: each id with its prefix, every required field present. */
function sampleArgs(name: string): Record<string, unknown> {
  const t = capeTools.find(x => x.def.name === name)!;
  const schemaOf = t.def.inputSchema as { properties: Record<string, { type?: string; pattern?: string; description?: string; enum?: unknown[]; const?: unknown }>; required?: string[] };
  const args: Record<string, unknown> = {};
  for (const key of schemaOf.required ?? []) {
    const p = schemaOf.properties[key] ?? {};
    const prefix = /\^(\w+?)_\[/.exec(p.pattern ?? "")?.[1] ?? /\((\w{3})_…\)/.exec(p.description ?? "")?.[1];
    args[key] = prefix ? `${prefix}_${"A".repeat(16)}` : p.enum ? p.enum[0] : p.const ?? (p.type === "boolean" ? true : p.type === "integer" || p.type === "number" ? 1
      : p.type === "array" ? [] : p.type === "object" ? {} : "x");
  }
  if (t.def.confirm) args.confirm = String(args[t.def.confirm.arg]);
  return args;
}

let f: Awaited<ReturnType<typeof callFixture>>;
const ids = {} as Record<Who, string>;
/** Whom each test caller's token names; a test may point one at another person. */
const owners = {} as Record<Who, string>;
async function person(id: string, email: string, role: "admin" | "member", teamLead = false) {
  await db.insert(schema.users).values({ id, email, name: email.split("@")[0], role, teamLead });
  return id;
}
function actAsPerson(who: Who, ownerId: string) {
  owners[who] = ownerId;
}

beforeEach(async () => {
  f = await callFixture();
  holds.calls = [];
  ids.admin = await person("usr_adminAAAAAAAAAAA", "admin@cape.test", "admin");
  ids.lead = await person("usr_leadAAAAAAAAAAAA", "lead@cape.test", "member", true);
  ids.agent = await person("usr_agentAAAAAAAAAAA", "agent@cape.test", "member");
  ids.agent2 = await person("usr_agenttwoAAAAAAAA", "agent2@cape.test", "member");
  for (const who of ["admin", "lead", "agent", "agent2"] as const) actAsPerson(who, ids[who]);
});

describe("auth", () => {
  // The token's own refusals (another audience, a sign-in assertion, too long a life, a replay, no Cape id, no issuer) are
  // packages/shared/tests/mcp-suite-token.test.ts; a Cape id that names nobody is Cape's own lookup.
  it("refuses no credential, a cck_ key, a Cape id that names nobody and a deactivated person, and GET is 405", async () => {
    expect((await mcpWith(null, "tools/list")).status).toBe(401);
    expect((await mcpWith(await tokenFor("usr_nobodyAAAAAAAAAA"), "tools/list")).status).toBe(401);
    expect((await mcpWith("cck_" + "A".repeat(32), "tools/list")).status).toBe(401);
    expect((await mcpWith("csk_nottheprefix", "tools/list")).status).toBe(401);
    await db.update(schema.users).set({ deactivatedAt: new Date() }).where(eq(schema.users.id, ids.agent));
    expect((await mcp("agent", "tools/list")).status).toBe(401);
    expect(route.GET().status).toBe(405);
  });

  it("the token acts as the person it names and nobody else, with the role they hold now", async () => {
    expect((await call("agent", "whoami")).data).toMatchObject({ id: ids.agent, role: "agent" });
    expect((await call("lead", "whoami")).data).toMatchObject({ id: ids.lead, role: "lead" });
    await db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, ids.agent));
    expect((await call("agent", "whoami")).data).toMatchObject({ role: "admin" });
    expect(await listed("agent")).toEqual(capeTools.map(t => t.def.name).sort());
  });
});

describe("the role × tool matrix, enforced by each route's own guard", () => {
  // Each role's list is tools.contract.test.ts's; the role read from the database is "the token acts as the person it names".
  it.each(["agent", "lead"] as const)("every tool above an %s's role is refused [403 forbidden] by its route", async role => {
    const above = capeTools.filter(t => RANK[contract[t.def.name].role] > RANK[role]);
    expect(above.length).toBeGreaterThan(0);
    for (const t of above) {
      const r = await call(role, t.def.name, sampleArgs(t.def.name));
      expect(r.isError, t.def.name).toBe(true);
      expect(r.text, t.def.name).toMatch(new RegExp(`^\\[403 forbidden\\] Your level in Cape \\(${role === "lead" ? "Team lead" : "Member"}\\) cannot do this`));
    }
    // A refusal touches nothing: no access-log row was written by any of them.
    expect(await db.select().from(schema.accessLog)).toEqual([]);
  });

  it("a manager's call goes through, and the access log says it came over MCP through the gateway", async () => {
    const users = await call("admin", "list_users");
    expect(users.isError).toBe(false);
    expect((users.data!.users as { id: string }[]).map(u => u.id)).toEqual(expect.arrayContaining(Object.values(ids)));
    const invited = await call("admin", "invite_user", { email: "new@cape.test", role: "agent" });
    expect(invited.data).toMatchObject({ user: { email: "new@cape.test", role: "agent" } });
    expect(invited.data!.inviteUrl).toEqual(expect.stringContaining("/invite/"));
    const [row] = await db.select().from(schema.accessLog).orderBy(desc(schema.accessLog.id)).limit(1);
    expect(row).toMatchObject({ userId: ids.admin, action: "admin.user.invite", userAgent: `cape-mcp/${SUITE_GATEWAY_KEY_ID}` });
  });

  it("a destructive tool does nothing until confirm repeats its id, then does what the screen does", async () => {
    const refused = await call("admin", "update_user", { userId: ids.agent2, active: false });
    expect(refused.text).toBe(`Confirmation required: call again with confirm set to "${ids.agent2}".`);
    expect((await db.select().from(schema.users).where(eq(schema.users.id, ids.agent2)))[0].deactivatedAt).toBeNull();
    const done = await call("admin", "update_user", { userId: ids.agent2, active: false, confirm: ids.agent2 });
    expect(done.data).toMatchObject({ user: { id: ids.agent2, active: false } });
    // The route's own rule still holds: the last admin cannot be demoted, over MCP as on the screen.
    const last = await call("admin", "update_user", { userId: ids.admin, role: "agent", confirm: ids.admin });
    expect(last.text).toMatch(/^\[409 last_admin\]/);
  });
});

describe("record scope and the tenant", () => {
  const AGENT_LEG = "CA" + "9".repeat(32);

  it("an agent sees the calls she was on, not a colleague's; a lead sees every call", async () => {
    const call1 = await f.customerCall();
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    await f.answer(call1, desk, AGENT_LEG);
    actAsPerson("agent", desk.userId);
    const id = call1.plan.interactionId;
    const mine = await call("agent", "get_call", { interactionId: id });
    expect(mine.isError).toBe(false);
    expect(mine.data!.pageUrl).toBe(`${base}/calls/${id}`);
    expect((await call("agent", "list_calls")).text).toContain(id);
    // Not yours and not found look the same, as on the Calls page.
    expect((await call("agent2", "get_call", { interactionId: id })).text).toMatch(/^\[404 not_found\]/);
    expect((await call("agent2", "list_calls")).text).not.toContain(id);
    expect((await call("lead", "get_call", { interactionId: id })).isError).toBe(false);
  });

  it("list_calls' query finds a call by number, contact or agent, inside the same scope", async () => {
    const call1 = await f.customerCall();
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    await f.answer(call1, desk, AGENT_LEG);
    actAsPerson("agent", desk.userId);
    const id = call1.plan.interactionId;
    const [{ e164 }] = await db.select({ e164: schema.callerNumbers.e164 }).from(schema.callerNumbers).where(eq(schema.callerNumbers.interactionId, id));
    await db.insert(schema.contactMatches).values({ tenantId: "tnt_calls", clientId: "cli_calls", e164: e164!,
      matches: [{ contactId: "con_1", name: "Jane Mokoena", company: "Quayside 50%", url: "https://crm.test/contacts/con_1", ownerEmail: "owner@crm.test", doNotCall: false }] });
    const found = async (who: Who, query: string) => (await call(who, "list_calls", { query })).text.includes(id);
    // The number as stored, as people write it with a trunk 0, and a fragment of it.
    expect(await found("agent", e164!)).toBe(true);
    expect(await found("agent", `0${e164!.slice(3, 5)} ${e164!.slice(5)}`)).toBe(true);
    expect(await found("agent", e164!.slice(-5))).toBe(true);
    // Fennec's name and company, the agent and the client, any case; LIKE's wildcards are literal.
    expect(await found("agent", "mokoena")).toBe(true);
    expect(await found("agent", "QUAYSIDE 50%")).toBe(true);
    expect(await found("agent", "Quayside 5_%")).toBe(false);
    expect(await found("agent", "desk agent")).toBe(true);
    expect(await found("agent", "calls client")).toBe(true);
    expect(await found("agent", "nobody at all")).toBe(false);
    // Never what Fennec sent that the row does not show.
    expect(await found("agent", "owner@crm.test")).toBe(false);
    // A colleague searching gets nothing she could not list; a lead finds it.
    expect(await found("agent2", "mokoena")).toBe(false);
    expect(await found("lead", "mokoena")).toBe(true);
  });

  it("list_calls' query finds a call by the line's own number (the number the caller dialled), which the row shows", async () => {
    const call1 = await f.customerCall();
    const id = call1.plan.interactionId;
    // The fixture's line is +27 10 000 0001 and its caller +27 82 000 0001: these digits are only the line's.
    const rows = (await call("lead", "list_calls", { query: "010 000 0001" })).data!.calls as { interactionId: string; lineNumber: string }[];
    expect(rows.map(r => r.interactionId)).toEqual([id]);
    expect(rows[0].lineNumber.replace(/\D/g, "")).toContain("100000001");
    expect((await call("lead", "list_calls", { query: "+27100000001" })).text).toContain(id);
  });

  it("list_calls' query never finds a call by a colleague who was only consulted, whom its row does not name", async () => {
    const call1 = await f.customerCall();
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    const joined = await f.answer(call1, desk, AGENT_LEG);
    const id = call1.plan.interactionId;
    // Desk Agent consulted a colleague: the colleague's agent leg exists, but she never took the caller.
    const helper = await f.agent("helper@cape.test", "Helper Colleague");
    await db.insert(schema.legs).values({ id: "leg_consultedAAAAAAA", interactionId: id, tenantId: f.tenantId, role: "agent", state: "answered",
      agentSessionId: helper.agentSessionId, agentSessionGeneration: helper.generation });
    await db.insert(schema.consults).values({ id: "csl_consultedAAAAAAA", tenantId: f.tenantId, clientId: "cli_calls", interactionId: id,
      fromUserId: desk.userId, fromAgentSessionId: desk.agentSessionId, fromLegId: joined.plan.legId, targetUserId: helper.userId,
      targetAgentSessionId: helper.agentSessionId, targetLegId: "leg_consultedAAAAAAA", state: "completed", closeReason: "back-to-caller",
      resolvedAt: new Date() });
    const listedRow = ((await call("lead", "list_calls")).data!.calls as { interactionId: string; agentName: string }[]).find(r => r.interactionId === id);
    expect(listedRow?.agentName).toBe("Desk Agent");
    const found = async (query: string) => (await call("lead", "list_calls", { query })).text.includes(id);
    expect(await found("desk agent")).toBe(true);
    expect(await found("helper colleague")).toBe(false);
  });

  it(`list_calls' query reaches back ${CALL_SEARCH_DAYS} days and no further; the list without one still shows the older call`, async () => {
    const call1 = await f.customerCall();
    const id = call1.plan.interactionId;
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    await db.update(schema.interactions).set({ startedAt: at(CALL_SEARCH_DAYS - 1) }).where(eq(schema.interactions.id, id));
    expect((await call("lead", "list_calls", { query: "calls client" })).text).toContain(id);
    await db.update(schema.interactions).set({ startedAt: at(CALL_SEARCH_DAYS + 1) }).where(eq(schema.interactions.id, id));
    expect((await call("lead", "list_calls", { query: "calls client" })).text).not.toContain(id);
    expect((await call("lead", "list_calls", { query: "0820000001" })).text).not.toContain(id);
    expect((await call("lead", "list_calls")).text).toContain(id);
  });

  it("a tenant-wide tool refuses to guess between two tenants, as its route does", async () => {
    expect((await call("admin", "get_hours")).isError).toBe(false);
    await db.insert(schema.tenants).values({ id: "tnt_second", name: "Another centre" });
    expect((await call("admin", "get_hours")).text).toMatch(/^\[409 tenant_ambiguous\]/);
    expect((await call("lead", "list_team_callbacks")).text).toMatch(/^\[409 tenant_ambiguous\]/);
  });
});

describe("a live-call control", () => {
  it("acts on the call the owner's open console is on, with that console's session, and says so when there is none", async () => {
    const interactionId = "int_" + "B".repeat(16);
    expect((await call("agent", "hold_call", { interactionId, hold: true })).text).toMatch(/^\[409 no_console_session\]/);
    expect(holds.calls).toEqual([]);
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    actAsPerson("agent", desk.userId);
    const held = await call("agent", "hold_call", { interactionId, hold: true });
    expect(held.data).toMatchObject({ ok: true, held: true });
    expect(holds.calls).toEqual([{ userId: desk.userId, agentSessionId: desk.agentSessionId, generation: desk.generation, interactionId, hold: true }]);
  });
});
