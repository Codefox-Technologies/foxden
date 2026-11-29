import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseWav, synthWav } from "@/lib/recording/wav";

/**
 * M1 slice 4a: the admin and team-lead API, against the contract the UI codes
 * to. Routes are called as Next would call them, with a real session row
 * behind the cookie; engine RPCs are relayed straight to the leased engine.
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
const engineRef = vi.hoisted(() => ({ engine: null as unknown, down: false, loseReply: false }));
vi.mock("@/lib/voice/inbound", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/voice/inbound")>();
  const status = await import("@/lib/engine/agent-status");
  type Lease = Parameters<typeof status.forceOffline>[0];
  return { ...actual,
    forceAgentOffline: async (args: Parameters<typeof status.forceOffline>[1]) => {
      const reply = await status.forceOffline(engineRef.engine as Lease, args);
      // The decision committed; its reply never reaches the route (timeout, lost socket).
      if (engineRef.loseReply) throw new Error("engine_unavailable");
      return reply;
    },
    endDeactivatedSessions: async (args: Parameters<typeof status.endDeactivatedSessions>[1]) => {
      if (engineRef.down) throw new Error("engine_unavailable");
      return status.endDeactivatedSessions(engineRef.engine as Lease, args);
    } };
});

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { callFixture } = await import("@/lib/test/calls");
const { ensureProfileV } = await import("@/lib/engine/voicemail");
const { ensureProfileB } = await import("@/lib/engine/recording");
const { sweepRecordingRetention } = await import("@/lib/recording/retention");
const { holidayPreview } = await import("@/lib/admin/hours");
const { listWorklist } = await import("@/lib/worklist/query");
const me = await import("@/app/api/me/route");
const numbersRoute = await import("@/app/api/admin/numbers/route");
const numberRoute = await import("@/app/api/admin/numbers/[id]/route");
const queueRoute = await import("@/app/api/admin/queue/route");
const hoursRoute = await import("@/app/api/admin/hours/route");
const daysRoute = await import("@/app/api/admin/hours/days/route");
const dayRoute = await import("@/app/api/admin/hours/days/[id]/route");
const usersRoute = await import("@/app/api/admin/users/route");
const inviteRoute = await import("@/app/api/admin/users/invite/route");
const userRoute = await import("@/app/api/admin/users/[id]/route");
const policyRoute = await import("@/app/api/admin/recording-policy/route");
const logRoute = await import("@/app/api/admin/access-log/route");
const agentsRoute = await import("@/app/api/lead/agents/route");
const forceRoute = await import("@/app/api/lead/agents/[userId]/force-offline/route");
const audioRoute = await import("@/app/api/recordings/[segmentId]/audio/route");
const callsRoute = await import("@/app/api/calls/route");
const callRoute = await import("@/app/api/calls/[id]/route");
const acceptInviteRoute = await import("@/app/api/auth/invite/route");
const offersRoute = await import("@/app/api/agent/offers/route");
const { applyPendingOffline } = await import("@/lib/engine/agent-status");
const { wrapUp } = await import("@/lib/engine/agent");
const { listOffers } = await import("@/lib/agent/session");

const base = env().BASE_URL.replace(/\/$/, "");
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
function request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${base}${url}`, { method, headers: { origin: base, "content-type": "application/json", "user-agent": "admin-test",
    "x-forwarded-for": "10.0.0.9", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function signIn(userId: string | null) {
  auth.token = userId ? (await createSession(db, userId, {})).token : undefined;
}

type Fixture = Awaited<ReturnType<typeof callFixture>>;
let f: Fixture;
let admin: string, lead: string, agent: string;
async function person(id: string, email: string, name: string, role: "admin" | "member", teamLead = false) {
  await db.insert(schema.users).values({ id, email, name, role, teamLead });
  return id;
}
beforeEach(async () => {
  f = await callFixture();
  engineRef.engine = f.worker.engine;
  engineRef.down = false;
  engineRef.loseReply = false;
  admin = await person("usr_adminxxxxxxxxxxx", "admin@cape.test", "Ada Admin", "admin");
  lead = await person("usr_leadxxxxxxxxxxxx", "lead@cape.test", "Lee Lead", "member", true);
  agent = await person("usr_agentxxxxxxxxxxx", "agent@cape.test", "Aga Agent", "member");
  auth.token = undefined;
});

describe("role enforcement on every route (member / lead / admin)", () => {
  // Each entry is one route call. `need` is who may use it.
  const routes: Array<{ name: string; need: "admin" | "lead" | "any"; run: () => Promise<Response> }> = [
    { name: "GET /api/me", need: "any", run: () => me.GET(request("GET", "/api/me")) },
    { name: "GET numbers", need: "admin", run: () => numbersRoute.GET(request("GET", "/api/admin/numbers")) },
    { name: "PATCH number", need: "admin", run: () => numberRoute.PATCH(request("PATCH", "/api/admin/numbers/num_calls", { label: "Codefox" }), params({ id: "num_calls" })) },
    { name: "GET queue", need: "admin", run: () => queueRoute.GET(request("GET", "/api/admin/queue")) },
    { name: "PATCH queue", need: "admin", run: () => queueRoute.PATCH(request("PATCH", "/api/admin/queue", { maxWaitSeconds: 90 })) },
    { name: "GET hours", need: "admin", run: () => hoursRoute.GET(request("GET", "/api/admin/hours")) },
    { name: "PUT hours", need: "admin", run: () => hoursRoute.PUT(request("PUT", "/api/admin/hours", { timeZone: "Africa/Johannesburg" })) },
    { name: "POST day", need: "admin", run: () => daysRoute.POST(request("POST", "/api/admin/hours/days", { date: "2026-12-31", kind: "closed", reason: "Stocktake" })) },
    { name: "DELETE day", need: "admin", run: () => dayRoute.DELETE(request("DELETE", "/api/admin/hours/days/cdy_nonexistent"), params({ id: "cdy_nonexistent" })) },
    { name: "GET users", need: "admin", run: () => usersRoute.GET(request("GET", "/api/admin/users")) },
    { name: "POST invite", need: "admin", run: () => inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: `new${Math.random().toString(36).slice(2)}@cape.test`, role: "agent" })) },
    { name: "PATCH user", need: "admin", run: () => userRoute.PATCH(request("PATCH", `/api/admin/users/${agent}`, { role: "agent" }), params({ id: agent })) },
    { name: "GET policy", need: "admin", run: () => policyRoute.GET(request("GET", "/api/admin/recording-policy")) },
    { name: "PUT policy", need: "admin", run: () => policyRoute.PUT(request("PUT", "/api/admin/recording-policy", { recordCalls: true, retentionDays: 90 })) },
    { name: "GET access log", need: "admin", run: () => logRoute.GET(request("GET", "/api/admin/access-log")) },
    { name: "GET agents", need: "lead", run: () => agentsRoute.GET(request("GET", "/api/lead/agents")) },
    { name: "POST force-offline", need: "lead", run: () => forceRoute.POST(request("POST", `/api/lead/agents/${agent}/force-offline`, { reason: "Break" }), params({ userId: agent })) },
  ];
  // One table on one fixture (each assertion names its route and role): no route call here changes what another answers.
  it("every route: 401 signed out, 403 below its role, allowed at its role; a cross-origin write refused even from a manager; GET /api/me says the product role", async () => {
    for (const r of routes) {
      await signIn(null);
      expect((await r.run()).status, `signed out ${r.name}`).toBe(401);
      for (const [who, id] of [["agent", agent], ["lead", lead], ["admin", admin]] as const) {
        await signIn(id);
        const allowed = r.need === "any" || who === "admin" || (r.need === "lead" && who === "lead");
        const status = (await r.run()).status;
        if (allowed) expect([401, 403], `${who} ${r.name}`).not.toContain(status);
        else expect(status, `${who} ${r.name}`).toBe(403);
      }
    }

    await signIn(admin);
    const res = await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { maxWaitSeconds: 90 }, { origin: "https://evil.test" }));
    expect(res.status, "cross-origin").toBe(403);

    for (const [id, role] of [[admin, "admin"], [lead, "lead"], [agent, "agent"]] as const) {
      await signIn(id);
      expect(await (await me.GET(request("GET", "/api/me"))).json()).toMatchObject({ id, role });
    }
  });
});

describe("users, roles and the last-admin invariant", () => {
  const patch = (id: string, body: unknown) => userRoute.PATCH(request("PATCH", `/api/admin/users/${id}`, body), params({ id }));

  it("maps admin / lead / agent onto the shared admin|member plus team_lead", async () => {
    await signIn(admin);
    let res = await patch(agent, { role: "lead" });
    expect((await res.json()).user).toMatchObject({ id: agent, role: "lead", active: true });
    let [row] = await db.select().from(schema.users).where(eq(schema.users.id, agent));
    expect([row.role, row.teamLead]).toEqual(["member", true]);
    res = await patch(agent, { role: "admin" });
    [row] = await db.select().from(schema.users).where(eq(schema.users.id, agent));
    expect([row.role, row.teamLead]).toEqual(["admin", false]);
    res = await patch(agent, { role: "agent" });
    [row] = await db.select().from(schema.users).where(eq(schema.users.id, agent));
    expect([row.role, row.teamLead]).toEqual(["member", false]);
    // SQL refuses a lead flag on an admin, and a role outside the shared vocabulary.
    await expect(db.execute(sql`UPDATE users SET team_lead = true WHERE id = ${admin}`)).rejects.toThrow();
    await expect(db.execute(sql`UPDATE users SET role = 'lead' WHERE id = ${agent}`)).rejects.toThrow();
  });

  it("refuses to demote or deactivate the last active manager (409 last_admin)", async () => {
    await signIn(admin);
    for (const body of [{ role: "lead" }, { role: "agent" }, { active: false }]) {
      const res = await patch(admin, body);
      expect([res.status, await res.json()]).toEqual([409, { code: "last_admin" }]);
    }
    // An invited admin who never accepted does not count.
    const invited = await (await inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: "second@cape.test", role: "admin" }))).json();
    expect(invited.user).toMatchObject({ role: "admin", active: true, name: null });
    expect(invited.user.invitedAt).toEqual(expect.any(String));
    expect((await patch(admin, { active: false })).status).toBe(409);
    // A second working admin does.
    await patch(lead, { role: "admin" });
    expect((await patch(admin, { role: "agent" })).status).toBe(200);
    await signIn(lead); // now the only admin, and unable to switch themselves off
    const res = await patch(lead, { active: false });
    expect([res.status, await res.json()]).toEqual([409, { code: "last_admin" }]);
  });

  it("deactivation signs the user out, ends their console session and blocks sign-in", async () => {
    const s = await f.agent("desk@cape.test", "Desk Agent");
    const { token } = await createSession(db, s.userId, {});
    await signIn(admin);
    const res = await patch(s.userId, { active: false });
    expect((await res.json()).user).toMatchObject({ id: s.userId, active: false });
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, s.userId))).toEqual([]);
    const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, s.agentSessionId));
    expect(session.state).toBe("ended");
    auth.token = token;
    expect((await me.GET(request("GET", "/api/me"))).status).toBe(401);
    const events = await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "agent.session_ended"));
    expect(events[0].payload).toMatchObject({ cause: "deactivated", byUserId: admin });
  });

  describe("DI A2: a deactivation whose engine RPC failed still ends the agent's telephony authority", () => {
    const CALLER_AGENT_LEG = "CA" + "9".repeat(32);
    const agentSession = async (id: string) => (await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, id)))[0];
    const terminations = async () => (await db.select().from(schema.commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete");

    it("a repeated inactive PATCH retries the teardown", async () => {
      const call = await f.customerCall();
      const s = await f.agent("desk@cape.test", "Desk Agent");
      await f.answer(call, s, CALLER_AGENT_LEG);
      await signIn(admin);
      engineRef.down = true;
      const res = await patch(s.userId, { active: false });
      expect([res.status, (await res.json()).user.active]).toEqual([200, false]);
      expect((await agentSession(s.agentSessionId)).state).toBe("active");
      engineRef.down = false;
      expect((await patch(s.userId, { active: false })).status).toBe(200);
      expect((await agentSession(s.agentSessionId)).state).toBe("ended");
      expect(await terminations()).toHaveLength(1);
    });

    it("the worker's sweep ends a deactivated user's live session and supersedes their leg", async () => {
      const call = await f.customerCall();
      const s = await f.agent("desk@cape.test", "Desk Agent");
      await f.answer(call, s, CALLER_AGENT_LEG);
      await signIn(admin);
      engineRef.down = true;
      await patch(s.userId, { active: false });
      const { sweepDeactivatedSessions } = await import("@/lib/engine/agent-status");
      expect(await sweepDeactivatedSessions(f.worker.engine)).toEqual({ ended: [s.agentSessionId] });
      expect((await agentSession(s.agentSessionId)).state).toBe("ended");
      expect(await terminations()).toHaveLength(1);
      const [ended] = await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "agent.session_ended"));
      expect(ended.payload).toMatchObject({ cause: "deactivated", byUserId: null });
      // Idempotent, and an active user's session is never touched.
      const other = await f.agent("other@cape.test", "Other Agent");
      expect(await sweepDeactivatedSessions(f.worker.engine)).toEqual({ ended: [] });
      expect((await agentSession(other.agentSessionId)).state).toBe("active");
    });

    it("an unspent join token of a deactivated owner is refused while teardown is pending", async () => {
      const call = await f.customerCall();
      const s = await f.agent("desk@cape.test", "Desk Agent");
      const accepted = await f.acceptOffer({ ...s, interactionId: call.plan.interactionId });
      if (accepted.status !== "accepted") throw new Error(accepted.reason);
      await signIn(admin);
      engineRef.down = true;
      await patch(s.userId, { active: false });
      expect(await f.connect(accepted.joinToken, s.agentSessionId, CALLER_AGENT_LEG)).toEqual({ status: "refused", reason: "account_deactivated" });
    });

    it("a join already committed but confirmed after deactivation is an obsolete leg, not a current agent", async () => {
      const call = await f.customerCall();
      const s = await f.agent("desk@cape.test", "Desk Agent");
      const accepted = await f.acceptOffer({ ...s, interactionId: call.plan.interactionId });
      if (accepted.status !== "accepted") throw new Error(accepted.reason);
      const joined = await f.connect(accepted.joinToken, s.agentSessionId, CALLER_AGENT_LEG);
      if (joined.status !== "planned") throw new Error(joined.reason);
      await signIn(admin);
      engineRef.down = true;
      await patch(s.userId, { active: false });
      await f.conferenceEvent({ ...call.room, CallSid: CALLER_AGENT_LEG, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join" });
      const [admission] = await db.select().from(schema.admissions).where(eq(schema.admissions.legId, joined.plan.legId));
      expect(admission.state).toBe("refused");
      expect((await terminations()).map(c => c.desiredEffect.legId)).toEqual([joined.plan.legId]);
    });
  });

  it("invites once per address, and the link sets name and password exactly once", async () => {
    await signIn(admin);
    const res = await inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: "Newbie@Cape.test", role: "lead" }));
    const body = await res.json();
    expect(body.user).toMatchObject({ email: "newbie@cape.test", role: "lead", active: true });
    expect(body.inviteUrl).toMatch(/\/invite\/[A-Za-z0-9]{32}$/);
    const again = await inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: "newbie@cape.test", role: "agent" }));
    expect([again.status, await again.json()]).toEqual([409, { code: "exists" }]);
    expect((await inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: "admin@cape.test", role: "agent" }))).status).toBe(409);
    const token = body.inviteUrl.split("/").pop();
    const accept = () => acceptInviteRoute.POST(new Request(`${base}/api/auth/invite`, { method: "POST", headers: { origin: base, "x-forwarded-for": "10.0.0.8" },
      body: new URLSearchParams({ token, name: "New Bie", password: "correct-horse-battery" }) }));
    const first = await accept();
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).not.toContain("error");
    const [row] = await db.select().from(schema.users).where(eq(schema.users.email, "newbie@cape.test"));
    expect(row).toMatchObject({ name: "New Bie", role: "member", teamLead: true });
    expect(row.inviteAcceptedAt).not.toBeNull();
    const listed = (await (await usersRoute.GET(request("GET", "/api/admin/users"))).json()).users.find((u: { id: string }) => u.id === row.id);
    expect(listed).toMatchObject({ name: "New Bie", invitedAt: null });
    const second = await accept();
    expect(second.headers.get("location")).toContain("error=invalid");
  });

  it("an invitation that ran out gets a new link: its expiry is listed, the old link stops, the new one works once", async () => {
    await signIn(admin);
    const { user, inviteUrl } = await (await inviteRoute.POST(request("POST", "/api/admin/users/invite", { email: "late@cape.test", role: "agent" }))).json();
    expect(user.inviteExpiresAt).toEqual(expect.any(String));
    // Seven days on, unaccepted: listed with when it expired (it read "Invited" for ever, and re-inviting is `exists`).
    await db.execute(sql`UPDATE user_invites SET expires_at = now() - interval '1 minute' WHERE user_id = ${user.id}`);
    const listed = (await (await usersRoute.GET(request("GET", "/api/admin/users"))).json()).users.find((u: { id: string }) => u.id === user.id);
    expect(Date.parse(listed.inviteExpiresAt)).toBeLessThan(Date.now());
    const route = await import("@/app/api/admin/users/[id]/invite/route");
    const renewed = await route.POST(request("POST", `/api/admin/users/${user.id}/invite`, {}), params({ id: user.id }));
    const body = await renewed.json();
    expect(body.inviteUrl).toMatch(/\/invite\/[A-Za-z0-9]{32}$/);
    expect(body.inviteUrl).not.toBe(inviteUrl);
    expect(Date.parse(body.user.inviteExpiresAt)).toBeGreaterThan(Date.now());
    const accept = (url: string) => acceptInviteRoute.POST(new Request(`${base}/api/auth/invite`, { method: "POST", headers: { origin: base, "x-forwarded-for": "10.0.0.81" },
      body: new URLSearchParams({ token: url.split("/").pop()!, name: "Late Comer", password: "correct-horse-battery" }) }));
    expect((await accept(inviteUrl)).headers.get("location")).toContain("error=invalid");
    expect((await accept(body.inviteUrl)).headers.get("location")).not.toContain("error");
    // Accepted: nothing left to renew.
    const again = await route.POST(request("POST", `/api/admin/users/${user.id}/invite`, {}), params({ id: user.id }));
    expect([again.status, await again.json()]).toEqual([409, { code: "not_invited" }]);
  });

  it("review F5: the invitation's rate limit lands on the invitation page, not a bare text page", async () => {
    const post = () => acceptInviteRoute.POST(new Request(`${base}/api/auth/invite`, { method: "POST", headers: { origin: base, "x-forwarded-for": "10.0.0.77" },
      body: new URLSearchParams({ token: "a".repeat(32), name: "X", password: "correct-horse-battery" }) }));
    for (let i = 0; i < 10; i++) expect((await post()).headers.get("location")).toContain("error=invalid");
    const limited = await post();
    expect(limited.status).toBe(303);
    expect(limited.headers.get("location")).toBe(`${base}/invite/${"a".repeat(32)}?error=rate_limited`);
  });

  it("400s an unknown role with issues", async () => {
    await signIn(admin);
    const res = await patch(agent, { role: "owner" });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body).toMatchObject({ code: "invalid_request", issues: [expect.objectContaining({ path: "role" })] });
  });
});

describe("numbers, the queue and the max wait", () => {
  it("a number on the other driver is refused in words (409), not as a field to fix, and left unchanged; the database refuses a driver it does not know", async () => {
    await signIn(admin);
    // 0019 / `05` ID-5: a number belongs to one driver, and it is the instance's.
    await expect(db.update(schema.numbers).set({ driver: "asterisk" as never }).where(eq(schema.numbers.id, "num_calls"))).rejects.toThrow();
    await db.update(schema.numbers).set({ driver: "telnyx" }).where(eq(schema.numbers.id, "num_calls"));
    const res = await numberRoute.PATCH(request("PATCH", "/api/admin/numbers/num_calls", { label: "Renamed" }), params({ id: "num_calls" }));
    const body = await res.json();
    expect([res.status, body.code]).toEqual([409, "number_on_other_driver"]);
    expect(body.message).toMatch(/^This number was set up on another phone provider than the Twilio this server runs on/);
    expect((await db.select().from(schema.numbers).where(eq(schema.numbers.id, "num_calls")))[0].label).toBe("Calls");
  });
  it("edits label, greeting, template and recording, validating settings with the engine's schema", async () => {
    await signIn(admin);
    const patch = (body: unknown) => numberRoute.PATCH(request("PATCH", "/api/admin/numbers/num_calls", body), params({ id: "num_calls" }));
    let res = await patch({ menuTemplate: "menu" }); // no settings: the menu schema refuses
    expect(res.status).toBe(400);
    expect((await res.json()).issues[0].path).toMatch(/^menuSettings/);
    res = await patch({ label: "Codefox", greeting: "Codefox support", recordCalls: false, menuTemplate: "menu",
      menuSettings: { prompt: "For sales press 1.", options: [{ digit: "1", label: "Sales", target: { kind: "queue" } }], timeoutSeconds: 5 } });
    expect((await res.json()).number).toMatchObject({ id: "num_calls", label: "Codefox", greeting: "Codefox support", menuTemplate: "menu", recordCalls: false,
      menuSettings: { prompt: "For sales press 1." } });
    res = await patch({ menuTemplate: "straight-to-queue", greeting: "" });
    expect((await res.json()).number).toMatchObject({ menuTemplate: "straight-to-queue", menuSettings: null, greeting: null });
    const list = await (await numbersRoute.GET(request("GET", "/api/admin/numbers"))).json();
    // Every number defaults to twilio, the instance driver (0019 ID-5), and shows it read-only.
    expect(list.numbers).toEqual([expect.objectContaining({ id: "num_calls", e164: "+27100000001", recordCalls: false, driver: "twilio" })]);
    // Design pass phase 7: the instance's driver beside the list, so each number's readiness LED can say whether its driver is the one this instance runs.
    expect(list.instanceDriver).toBe(process.env.CAPE_VOICE_DRIVER || "twilio");
    expect((await numberRoute.PATCH(request("PATCH", "/api/admin/numbers/num_none", { label: "x" }), params({ id: "num_none" }))).status).toBe(404);
  });

  it("bounds max wait to 30–600 s, and a new visit reads it from the queue", async () => {
    await signIn(admin);
    const q = await (await queueRoute.GET(request("GET", "/api/admin/queue"))).json();
    expect(q.queue).toMatchObject({ name: "Main queue", maxWaitSeconds: 120 });
    for (const bad of [29, 601, 90.5]) expect((await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { maxWaitSeconds: bad }))).status).toBe(400);
    const res = await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { name: "Support", maxWaitSeconds: 45 }));
    expect((await res.json()).queue).toEqual({ id: q.queue.id, name: "Support", maxWaitSeconds: 45, slThresholdSeconds: 20, shortAbandonSeconds: 5, aiEnabled: true,
      missedOfferLimit: 2, voicemailMaxSeconds: 120, wrapupSeconds: 300 });
    await f.customerCall();
    const [visit] = await db.select().from(schema.queueVisits);
    expect(visit).toMatchObject({ maxWaitSeconds: 45, maxWaitSource: "queue", queueId: q.queue.id });
  });

  it("the missed-offer limit (0037 MS-4) is the manager's: 1–5, default 2, the tenant's, logged with what it was", async () => {
    await signIn(admin);
    const q = await (await queueRoute.GET(request("GET", "/api/admin/queue"))).json();
    expect(q.queue.missedOfferLimit).toBe(2);
    for (const bad of [0, 6, 2.5, "3"]) expect((await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { missedOfferLimit: bad }))).status).toBe(400);
    const res = await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { missedOfferLimit: 4 }));
    expect([res.status, (await res.json()).queue]).toEqual([200, { ...q.queue, missedOfferLimit: 4 }]);
    const [tenant] = await db.select().from(schema.tenants);
    expect(tenant.missedOfferLimit).toBe(4);
    const logs = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.missed_offer_limit.update"));
    expect(logs).toEqual([expect.objectContaining({ userId: admin, subject: `tenant:${tenant.id}`, detail: { before: 2, after: 4 } })]);
    // Only the limit changed: the queue's own settings, and its own log, are untouched.
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.queue.update"))).toEqual([]);
    // The same value again writes nothing.
    await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { missedOfferLimit: 4 }));
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.missed_offer_limit.update"))).toHaveLength(1);
  });

  it("0080: the voicemail length (30–600 s) and wrap-up window (30–1800 s) are the manager's, the tenant's, each logged with what it was", async () => {
    await signIn(admin);
    const q = await (await queueRoute.GET(request("GET", "/api/admin/queue"))).json();
    expect(q.queue).toMatchObject({ voicemailMaxSeconds: 120, wrapupSeconds: 300 });
    for (const bad of [{ voicemailMaxSeconds: 29 }, { voicemailMaxSeconds: 601 }, { voicemailMaxSeconds: 60.5 }, { wrapupSeconds: 29 }, { wrapupSeconds: 1801 },
      { wrapupSeconds: "120" }])
      expect((await queueRoute.PATCH(request("PATCH", "/api/admin/queue", bad))).status, JSON.stringify(bad)).toBe(400);
    const res = await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { voicemailMaxSeconds: 240, wrapupSeconds: 90 }));
    expect([res.status, (await res.json()).queue]).toEqual([200, { ...q.queue, voicemailMaxSeconds: 240, wrapupSeconds: 90 }]);
    const [tenant] = await db.select().from(schema.tenants);
    expect(tenant).toMatchObject({ voicemailMaxSeconds: 240, wrapupSeconds: 90 });
    const logged = async (action: string) => db.select().from(schema.accessLog).where(eq(schema.accessLog.action, action));
    expect(await logged("admin.voicemail_limit.update")).toEqual([expect.objectContaining({ userId: admin, subject: `tenant:${tenant.id}`, detail: { before: 120, after: 240 } })]);
    expect(await logged("admin.wrapup_limit.update")).toEqual([expect.objectContaining({ userId: admin, subject: `tenant:${tenant.id}`, detail: { before: 300, after: 90 } })]);
    expect(await logged("admin.queue.update")).toEqual([]);
    // The same values again write nothing; the database refuses what the API would.
    await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { voicemailMaxSeconds: 240, wrapupSeconds: 90 }));
    expect((await logged("admin.voicemail_limit.update")).length + (await logged("admin.wrapup_limit.update")).length).toBe(2);
    await expect(db.update(schema.tenants).set({ wrapupSeconds: 10 })).rejects.toThrow();
    await expect(db.update(schema.tenants).set({ voicemailMaxSeconds: 900 })).rejects.toThrow();
  });

  it("stage 4b: the service-level threshold T (5–600 s) and short abandon S (0–60 s) are the manager's, logged, and only new visits get them (CV-2)", async () => {
    await f.customerCall();
    await signIn(admin);
    const q = await (await queueRoute.GET(request("GET", "/api/admin/queue"))).json();
    expect(q.queue).toMatchObject({ slThresholdSeconds: 20, shortAbandonSeconds: 5 });
    for (const bad of [{ slThresholdSeconds: 4 }, { slThresholdSeconds: 601 }, { slThresholdSeconds: 20.5 }, { shortAbandonSeconds: -1 }, { shortAbandonSeconds: 61 }])
      expect((await queueRoute.PATCH(request("PATCH", "/api/admin/queue", bad))).status).toBe(400);
    const res = await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { slThresholdSeconds: 30, shortAbandonSeconds: 0 }));
    expect(res.status).toBe(200);
    expect((await res.json()).queue).toMatchObject({ slThresholdSeconds: 30, shortAbandonSeconds: 0, maxWaitSeconds: 120 });
    const [log] = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.queue.update"));
    expect(log).toMatchObject({ userId: admin, subject: `queue:${q.queue.id}`, detail: { slThresholdSeconds: 30, shortAbandonSeconds: 0 } });
    await f.customerCall("CA" + "3".repeat(32));
    const visits = await db.select().from(schema.queueVisits).orderBy(schema.queueVisits.enteredAt);
    expect(visits.map(v => [v.slThresholdSeconds, v.shortAbandonSeconds])).toEqual([[20, 5], [30, 0]]);
  });

  it("the test-only override still wins over the queue's setting", async () => {
    const { configureMaxWait } = await import("@/lib/engine/voicemail");
    const { openQueueVisit } = await import("@/lib/engine/voicemail");
    await f.customerCall();
    await db.update(schema.queues).set({ maxWaitSeconds: 300 });
    const { decide } = await import("@/lib/engine/decide");
    const [interaction] = await db.select().from(schema.interactions);
    configureMaxWait(undefined);
    await db.update(schema.queueVisits).set({ state: "left", exitReason: "answered", exitedAt: new Date(), waitMs: 1000, waitCompleteness: "observed" });
    const id = await decide(f.worker.engine, d => openQueueVisit(d, { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id },
      new Date(), { seconds: 20, source: "test-only-override" }));
    const [visit] = await db.select().from(schema.queueVisits).where(eq(schema.queueVisits.id, id));
    expect(visit).toMatchObject({ maxWaitSeconds: 20, maxWaitSource: "test-only-override" });
  });
});

describe("business hours", () => {
  it("shows a calendar-less tenant as always open, then creates the calendar on first save", async () => {
    await signIn(admin);
    await db.delete(schema.calendars);
    let hours = await (await hoursRoute.GET(request("GET", "/api/admin/hours"))).json();
    expect(hours.weekly).toHaveLength(7);
    expect(hours.weekly[0]).toEqual({ day: 1, open: "00:00", close: "24:00" });
    // Not set yet: callers are answered at any time, but outbound is refused until a save (`no_line_hours`).
    expect(hours.set).toBe(false);
    // 0080: no country is assumed — no zone but UTC, no holidays — and the sets the table holds are offered.
    expect(hours).toMatchObject({ timeZone: "UTC", holidaySet: null, holidays: [] });
    expect(hours.holidaySets).toEqual([{ id: "za", name: "South Africa", from: "2026-01-01", until: "2035-12-26" },
      { id: "ae", name: "United Arab Emirates", from: "2026-01-01", until: "2027-12-03" },
      { id: "gb-eng", name: "United Kingdom: England and Wales", from: "2026-01-01", until: "2028-12-26" },
      { id: "us", name: "United States (federal)", from: "2026-01-01", until: "2028-12-25" }]);
    const weekly = [{ day: 1, open: "08:00", close: "12:00" }, { day: 1, open: "13:00", close: "17:00" }];
    hours = await (await hoursRoute.PUT(request("PUT", "/api/admin/hours", { timeZone: "Africa/Johannesburg", weekly }))).json();
    expect(hours).toMatchObject({ timeZone: "Africa/Johannesburg", weekly, set: true, holidaySet: null });
    for (const bad of [{ timeZone: "Mars/Olympus" }, { weekly: [{ day: 8, open: "08:00", close: "09:00" }] },
      { weekly: [{ day: 1, open: "09:00", close: "08:00" }] }, { weekly: [{ day: 1, open: "08:00", close: "12:00" }, { day: 1, open: "11:00", close: "13:00" }] }])
      expect((await hoursRoute.PUT(request("PUT", "/api/admin/hours", bad))).status, JSON.stringify(bad)).toBe(400);
  });

  it("adds and removes dated days with a reason; one per date — once the weekly hours are saved, never before", async () => {
    await signIn(admin);
    const add = (body: unknown) => daysRoute.POST(request("POST", "/api/admin/hours/days", body));
    // Before: an override with no calendar made an always-open week, which lifted `no_line_hours` for outbound calls.
    const early = await add({ date: "2026-12-24", kind: "closed", reason: "Load-shedding" });
    expect([early.status, await early.json()]).toEqual([409, { code: "hours_not_set" }]);
    expect(await db.select().from(schema.calendars)).toEqual([]);
    await hoursRoute.PUT(request("PUT", "/api/admin/hours", { weekly: [{ day: 1, open: "08:00", close: "17:00" }] }));
    const first = (await (await add({ date: "2026-12-24", kind: "closed", reason: "Load-shedding" })).json()).day;
    expect(first).toMatchObject({ date: "2026-12-24", kind: "closed", reason: "Load-shedding" });
    const replaced = (await (await add({ date: "2026-12-24", kind: "open" })).json()).day;
    expect(replaced).toMatchObject({ id: first.id, kind: "open", reason: null });
    expect((await add({ date: "2026-02-30", kind: "closed" })).status).toBe(400);
    const hours = await (await hoursRoute.GET(request("GET", "/api/admin/hours"))).json();
    expect(hours.days).toEqual([{ id: first.id, date: "2026-12-24", kind: "open", reason: null }]);
    expect(await (await dayRoute.DELETE(request("DELETE", `/api/admin/hours/days/${first.id}`), params({ id: first.id }))).json()).toEqual({ ok: true });
    expect((await dayRoute.DELETE(request("DELETE", `/api/admin/hours/days/${first.id}`), params({ id: first.id }))).status).toBe(404);
  });

  it("0080: the public-holiday set is the manager's — none, or one the table holds — its rule goes with it, and the change is logged", async () => {
    await signIn(admin);
    await db.delete(schema.calendars);
    const put = (body: unknown) => hoursRoute.PUT(request("PUT", "/api/admin/hours", body));
    for (const bad of [{ holidaySet: "gb" }, { holidaySet: "ZA" }, { holidaySet: "" }, { holidaySet: 7 }])
      expect((await put(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await db.select().from(schema.calendars)).toEqual([]); // a refused save creates nothing
    let hours = await (await put({ timeZone: "Europe/London", holidaySet: "za" })).json();
    expect(hours).toMatchObject({ timeZone: "Europe/London", holidaySet: "za", set: true });
    expect(hours.holidays.length).toBeGreaterThan(0);
    let [cal] = await db.select().from(schema.calendars);
    expect(cal).toMatchObject({ holidaySet: "za", holidayRule: "sunday-to-monday" });
    hours = await (await put({ holidaySet: null })).json();
    expect(hours).toMatchObject({ holidaySet: null, holidays: [] });
    [cal] = await db.select().from(schema.calendars);
    expect(cal).toMatchObject({ holidaySet: null, holidayRule: "none", timeZone: "Europe/London" });
    const logs = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.hours.update")).orderBy(schema.accessLog.id);
    expect(logs.map(l => l.detail)).toEqual([
      { fields: ["timeZone", "holidaySet"], timeZone: { before: "UTC", after: "Europe/London" }, holidaySet: { before: null, after: "za" } },
      { fields: ["holidaySet"], holidaySet: { before: "za", after: null } }]);
  });

  it("previews the next 12 months of SA holidays with the Sunday→Monday observed date", async () => {
    const preview = await holidayPreview(db, "za", "sunday-to-monday", "Africa/Johannesburg", new Date("2026-09-28T10:00:00Z"));
    expect(preview[0]).toEqual({ date: "2026-12-16", observed: "2026-12-16", name: "Day of Reconciliation" });
    expect(preview.find(h => h.date === "2027-03-21")).toEqual({ date: "2027-03-21", observed: "2027-03-22", name: "Human Rights Day" });
    expect(preview.every(h => h.date >= "2026-09-28" && h.date < "2027-09-28")).toBe(true);
    expect(preview.some(h => h.date === "2026-09-24")).toBe(false);
  });
});

describe("recording policy and retention", () => {
  it("defaults to recording on, 365 days and the notice on; PUT validates; the answer says what the line records (0079)", async () => {
    await signIn(admin);
    const NOTICE = "This call may be recorded for quality and training.";
    const { capture, copies, ...policy } = await (await policyRoute.GET(request("GET", "/api/admin/recording-policy"))).json();
    expect(policy).toEqual({ recordCalls: true, retentionDays: 365, pauseLimitSeconds: 180, notice: true, noticeText: NOTICE });
    // The copies retention does not reach (none here: provider deletion on, no backup stamp) — said, not promised away.
    expect(copies).toEqual({ providerKeeps: false, offBox: false });
    // No profile declared here (a database a test has just emptied): on, but nothing this line could record — said so.
    expect(capture).toEqual({ driver: "twilio", profileId: "twilio-b-customer-leg", recordCalls: true, inbound: false, outbound: false,
      proven: { inbound: false, outbound: false }, notice: null });
    for (const bad of [{ ...policy, retentionDays: 29 }, { recordCalls: true }, { ...policy, noticeText: "" }, { ...policy, noticeText: "x".repeat(401) },
      { ...policy, notice: "yes" }, { ...policy, capture }, { ...policy, pauseLimitSeconds: 29 }, { ...policy, pauseLimitSeconds: 901 }])
      expect((await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", bad))).status).toBe(400);
    // As the database holds it after 0079: profile B with G4's evidence, both directions on Twilio (outbound by the founder's ruling).
    await ensureProfileB();
    const next = { recordCalls: false, retentionDays: 30, pauseLimitSeconds: 300, notice: true, noticeText: NOTICE };
    const off = { driver: "twilio", profileId: "twilio-b-customer-leg", recordCalls: false, inbound: false, outbound: false, proven: { inbound: true, outbound: true }, notice: null };
    expect(await (await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", next))).json()).toEqual({ ...next, capture: off, copies });
    expect(await (await policyRoute.GET(request("GET", "/api/admin/recording-policy"))).json()).toEqual({ ...next, capture: off, copies });
    // Stage 5d / 0079: a screen that sends no pause limit or notice keeps the ones set.
    const on = { ...off, recordCalls: true, inbound: true, outbound: true, notice: NOTICE };
    expect(await (await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", { recordCalls: true, retentionDays: 60 }))).json())
      .toEqual({ recordCalls: true, retentionDays: 60, pauseLimitSeconds: 300, notice: true, noticeText: NOTICE, capture: on, copies });
    // Its own words, then the notice off: callers are no longer told, and the capture says so.
    const words = { recordCalls: true, retentionDays: 60, notice: true, noticeText: "  Calls to Codefox are recorded.  " };
    expect((await (await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", words))).json()).capture.notice).toBe("Calls to Codefox are recorded.");
    const silent = await (await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", { recordCalls: true, retentionDays: 60, notice: false }))).json();
    expect(silent).toMatchObject({ notice: false, noticeText: "Calls to Codefox are recorded.", capture: { inbound: true, notice: null } });
    // The default wording is kept as no wording, so a policy that never chose its own follows the default.
    await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", { recordCalls: true, retentionDays: 60, notice: true, noticeText: NOTICE }));
    expect((await db.select().from(schema.recordingPolicies))[0]).toMatchObject({ notice: true, noticeText: null });
  });

  // The notice spoken before the queue while the call will be recorded, and only then (0079): recording-production.int.

  async function segment(opts: { id: string; ageDays: number; importState?: string; legalHold?: "yes" | "no"; file?: boolean; ext?: "wav" | "mp3"; body?: Buffer }) {
    const interactionId = `int_${opts.id.slice(4)}`;
    await db.insert(schema.interactions).values({ id: interactionId, tenantId: f.tenantId, clientId: "cli_calls", direction: "inbound", state: "closed", closedAt: new Date() });
    await db.transaction(tx => ensureProfileV(tx));
    const recordingId = `rec_${opts.id.slice(4)}`;
    await db.insert(schema.recordings).values({ id: recordingId, interactionId, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
      noticeRequirement: "t", retentionClass: "t", legalHold: opts.legalHold ?? "no", state: "imported" });
    const storageKey = opts.file === false ? null : `recordings/${opts.id}.${opts.ext ?? "wav"}`;
    if (storageKey) {
      await mkdir(path.join(env().STORAGE_DIR, "recordings"), { recursive: true });
      await writeFile(path.join(env().STORAGE_DIR, storageKey), opts.body ?? Buffer.from("RIFF-test"));
    }
    await db.insert(schema.recordingSegments).values({ id: opts.id, recordingId, profileId: "twilio-v-voicemail", declaredChannels: 1, channelMap: { "1": "customer" },
      importState: opts.importState ?? "imported", storageKey, sha256: "ab".repeat(32) });
    await db.execute(sql`UPDATE recording_segments SET created_at = clock_timestamp() - ${opts.ageDays} * interval '1 day' WHERE id = ${opts.id}`);
    return { interactionId, storageKey };
  }
  const file = (key: string | null) => existsSync(path.join(env().STORAGE_DIR, key!));

  it("a call the engine chose not to record says why on its page (recordingSkipped), not a bare \"No recording\"", async () => {
    await signIn(admin);
    const interactionId = "int_skippedxxxxxxxxx";
    await db.insert(schema.interactions).values({ id: interactionId, tenantId: f.tenantId, clientId: "cli_calls", direction: "inbound", state: "closed", closedAt: new Date() });
    const { decide } = await import("@/lib/engine/decide");
    await decide(f.worker.engine, d => d.event("recording.not_planned", { reason: "number", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" },
      { tenantId: f.tenantId, clientId: "cli_calls", interactionId }));
    const detail = await (await callRoute.GET(request("GET", `/api/calls/${interactionId}`), params({ id: interactionId }))).json();
    expect(detail.recordingSkipped).toEqual({ reason: "number", inbound: true });
  });

  it("deletes only expired, imported, unheld audio — never a segment still importing — and says so", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 30 });
    const expired = await segment({ id: "rsg_expiredxxxxxxxxx", ageDays: 31 });
    const fresh = await segment({ id: "rsg_freshxxxxxxxxxxx", ageDays: 29 });
    const importing = await segment({ id: "rsg_importingxxxxxxx", ageDays: 400, importState: "pending" });
    const suspect = await segment({ id: "rsg_suspectxxxxxxxxx", ageDays: 400, importState: "attribution_suspect" });
    const held = await segment({ id: "rsg_heldxxxxxxxxxxxx", ageDays: 400, legalHold: "yes" });
    await db.insert(schema.worklistItems).values({ id: "wli_retentionxxxxxxx", tenantId: f.tenantId, clientId: "cli_calls", interactionId: expired.interactionId,
      numberId: "num_calls", kind: "voicemail", reason: "closed-hours", segmentId: "rsg_expiredxxxxxxxxx" });

    expect(await sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR })).toEqual({ deleted: 1, skipped: 0 });
    expect(file(expired.storageKey)).toBe(false);
    for (const kept of [fresh, importing, suspect, held]) expect(file(kept.storageKey)).toBe(true);
    const rows = await db.select().from(schema.recordingSegments);
    const byId = new Map(rows.map(r => [r.id, r]));
    expect(byId.get("rsg_expiredxxxxxxxxx")).toMatchObject({ storageKey: null, deletedReason: "retention", sha256: "ab".repeat(32) });
    for (const id of ["rsg_freshxxxxxxxxxxx", "rsg_importingxxxxxxx", "rsg_suspectxxxxxxxxx", "rsg_heldxxxxxxxxxxxx"]) expect(byId.get(id)!.deletedAt).toBeNull();
    const [event] = await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "recording.deleted"));
    expect(event).toMatchObject({ interactionId: expired.interactionId, payload: expect.objectContaining({ segmentId: "rsg_expiredxxxxxxxxx", reason: "retention", retentionDays: 30 }) });
    // Idempotent, and the worklist and calls say what happened.
    expect(await sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR })).toEqual({ deleted: 0, skipped: 0 });
    const worklist = await listWorklist(f.tenantId);
    expect(worklist.items[0].voicemail).toMatchObject({ segmentId: "rsg_expiredxxxxxxxxx", importState: "deleted-by-retention" });
    await signIn(admin);
    const calls = (await (await callsRoute.GET(request("GET", "/api/calls"))).json()).calls;
    expect(calls.find((c: { interactionId: string }) => c.interactionId === expired.interactionId).recording).toMatchObject({ importState: "deleted-by-retention" });
    expect((await audioRoute.GET(request("GET", "/api/recordings/rsg_expiredxxxxxxxxx/audio"), params({ segmentId: "rsg_expiredxxxxxxxxx" }))).status).toBe(404);
  });

  it("uses the 365-day default when the tenant has no policy row", async () => {
    const young = await segment({ id: "rsg_youngxxxxxxxxxxx", ageDays: 364 });
    const old = await segment({ id: "rsg_oldxxxxxxxxxxxxx", ageDays: 366 });
    expect(await sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR })).toEqual({ deleted: 1, skipped: 0 });
    expect([file(young.storageKey), file(old.storageKey)]).toEqual([true, false]);
  });

  it("writes an access-log row on every audio fetch, served or refused, and every call view", async () => {
    const seg = await segment({ id: "rsg_playxxxxxxxxxxxx", ageDays: 1 });
    await signIn(admin);
    const play = () => audioRoute.GET(request("GET", "/api/recordings/rsg_playxxxxxxxxxxxx/audio"), params({ segmentId: "rsg_playxxxxxxxxxxxx" }));
    expect((await play()).status).toBe(200);
    expect((await play()).status).toBe(200);
    await signIn(agent); // not their call, not a worklist voicemail: refused, and still logged
    expect((await play()).status).toBe(404);
    await signIn(admin);
    expect((await callRoute.GET(request("GET", `/api/calls/${seg.interactionId}`), params({ id: seg.interactionId }))).status).toBe(200);
    const rows = await db.select().from(schema.accessLog).orderBy(schema.accessLog.id);
    expect(rows.map(r => [r.userId, r.action, r.subject, r.detail.outcome ?? null, r.ip, r.userAgent])).toEqual([
      [admin, "recording.audio", "recording:rsg_playxxxxxxxxxxxx", "served", "10.0.0.9", "admin-test"],
      [admin, "recording.audio", "recording:rsg_playxxxxxxxxxxxx", "served", "10.0.0.9", "admin-test"],
      [agent, "recording.audio", "recording:rsg_playxxxxxxxxxxxx", "not_found", "10.0.0.9", "admin-test"],
      [admin, "call.view", `call:${seg.interactionId}`, null, "10.0.0.9", "admin-test"],
    ]);
  });

  it("serves a stored file as what it is: WAV as audio/wav, a Telnyx MP3 as audio/mpeg", async () => {
    await segment({ id: "rsg_wavxxxxxxxxxxxxx", ageDays: 1 });
    await segment({ id: "rsg_mp3xxxxxxxxxxxxx", ageDays: 1, ext: "mp3" });
    await signIn(admin);
    const play = (id: string) => audioRoute.GET(request("GET", `/api/recordings/${id}/audio`), params({ segmentId: id }));
    const [wav, mp3] = [await play("rsg_wavxxxxxxxxxxxxx"), await play("rsg_mp3xxxxxxxxxxxxx")];
    expect([wav.headers.get("content-type"), wav.headers.get("content-disposition")]).toEqual(["audio/wav", 'inline; filename="rsg_wavxxxxxxxxxxxxx.wav"']);
    expect([mp3.headers.get("content-type"), mp3.headers.get("content-disposition")]).toEqual(["audio/mpeg", 'inline; filename="rsg_mp3xxxxxxxxxxxxx.mp3"']);
  });

  it("plays a 16 kHz (wideband) voicemail as it was imported — the founder's ruling of 7 Oct: the original bytes, as audio/wav", async () => {
    const body = synthWav(2, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)], 16000);
    await segment({ id: "rsg_widebandxxxxxxxx", ageDays: 1, body });
    await signIn(admin);
    const res = await audioRoute.GET(request("GET", "/api/recordings/rsg_widebandxxxxxxxx/audio"), params({ segmentId: "rsg_widebandxxxxxxxx" }));
    expect([res.status, res.headers.get("content-type")]).toEqual([200, "audio/wav"]);
    const served = Buffer.from(await res.arrayBuffer());
    expect(served.equals(body)).toBe(true);
    expect(parseWav(served)).toMatchObject({ sampleRate: 16000, channels: 1, durationMs: 2000 });
  });
});

describe("the access log", () => {
  it("records admin changes and pages newest first", async () => {
    await signIn(admin);
    for (const s of [60, 70, 80]) await queueRoute.PATCH(request("PATCH", "/api/admin/queue", { maxWaitSeconds: s }));
    await policyRoute.PUT(request("PUT", "/api/admin/recording-policy", { recordCalls: true, retentionDays: 60 }));
    const page1 = await (await logRoute.GET(request("GET", "/api/admin/access-log?limit=2"))).json();
    expect(page1.entries.map((e: { action: string }) => e.action)).toEqual(["admin.recording_policy.update", "admin.queue.update"]);
    expect(page1.entries[0]).toMatchObject({ userName: "Ada Admin", subject: `recording-policy:${f.tenantId}`, ip: "10.0.0.9", at: expect.any(String), id: expect.any(String) });
    const page2 = await (await logRoute.GET(request("GET", `/api/admin/access-log?limit=2&before=${page1.next}`))).json();
    expect(page2.entries.map((e: { action: string }) => e.action)).toEqual(["admin.queue.update", "admin.queue.update"]);
    expect(page2.next).toBeNull();
    expect((await logRoute.GET(request("GET", "/api/admin/access-log?before=abc"))).status).toBe(400);
  });
});

describe("team lead: the live agent list and forced offline", () => {
  it("lists agents by state, and forces an available agent offline with a reason", async () => {
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    await signIn(lead);
    let agents = (await (await agentsRoute.GET(request("GET", "/api/lead/agents"))).json()).agents;
    expect(agents.find((a: { userId: string }) => a.userId === desk.userId)).toMatchObject({ state: "available", interactionId: null, since: expect.any(String) });
    expect(agents.find((a: { userId: string }) => a.userId === agent)).toMatchObject({ state: "offline" });
    const force = (userId: string, body: unknown) => forceRoute.POST(request("POST", `/api/lead/agents/${userId}/force-offline`, body), params({ userId }));
    expect((await force(desk.userId, { reason: "" })).status).toBe(400);
    expect((await force(desk.userId, {})).status).toBe(400);
    expect((await force(desk.userId, { reason: "x".repeat(201) })).status).toBe(400);
    expect(await (await force(desk.userId, { reason: "Team meeting" })).json()).toEqual({ ok: true });
    const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, desk.agentSessionId));
    expect(session.state).toBe("ended");
    const [event] = await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "agent.forced_offline"));
    expect(event.payload).toMatchObject({ userId: desk.userId, byUserId: lead, reason: "Team meeting" });
    const res = await force(desk.userId, { reason: "Again" });
    expect([res.status, await res.json()]).toEqual([409, { code: "already_offline" }]);
    agents = (await (await agentsRoute.GET(request("GET", "/api/lead/agents"))).json()).agents;
    expect(agents.find((a: { userId: string }) => a.userId === desk.userId).state).toBe("offline");
    const [logged] = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "lead.force_offline"));
    expect(logged).toMatchObject({ userId: lead, subject: `user:${desk.userId}`, detail: expect.objectContaining({ reason: "Team meeting" }) });
  });

  it("names the line a ringing or on-call agent is on, from the call's committed plan, and no line otherwise", async () => {
    const call = await f.customerCall();
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    const bea = await f.agent("bea@cape.test", "Bea Agent");
    const listed = async (userId: string) => { await signIn(lead);
      return (await (await agentsRoute.GET(request("GET", "/api/lead/agents"))).json()).agents.find((a: { userId: string }) => a.userId === userId); };
    expect(await listed(desk.userId)).toMatchObject({ state: "available", lineLabel: null });
    // Accepted and joining: ringing, on the number the caller dialled.
    expect((await f.acceptOffer({ ...desk, interactionId: call.plan.interactionId })).status).toBe("accepted");
    expect(await listed(desk.userId)).toMatchObject({ state: "ringing", interactionId: call.plan.interactionId, lineLabel: "Calls" });
    // A second call, answered: on call, same label (the fixture has one number).
    const call2 = await f.customerCall("CA" + "3".repeat(32));
    await f.answer(call2, bea, "CA" + "4".repeat(32));
    expect(await listed(bea.userId)).toMatchObject({ state: "on-call", interactionId: call2.plan.interactionId, lineLabel: "Calls" });
    // A relabelled number reads through: the label is joined at read time, not copied.
    await db.update(schema.numbers).set({ label: "Acme support" }).where(eq(schema.numbers.id, "num_calls"));
    expect(await listed(bea.userId)).toMatchObject({ lineLabel: "Acme support" });
    // The call ends: wrap-up carries no line, and nor does an offline agent.
    await f.callStatus("CA" + "3".repeat(32), "completed");
    expect(await listed(bea.userId)).toMatchObject({ state: "wrap-up", lineLabel: null });
    expect(await listed(agent)).toMatchObject({ state: "offline", lineLabel: null });
  });

  it("0080: Team's wrap-up and the transfer picker's busy end with the tenant's wrap-up window, not a constant", async () => {
    const { agentStateSql } = await import("@/lib/engine/transfer");
    const bea = await f.agent("bea@cape.test", "Bea Agent");
    const call = await f.customerCall();
    await f.answer(call, bea, "CA" + "4".repeat(32));
    await f.callStatus(call.callSid, "completed");
    await db.update(schema.interactions).set({ closedAt: sql`clock_timestamp() - interval '2 minutes'` }).where(eq(schema.interactions.id, call.plan.interactionId));
    const listed = async () => { await signIn(lead);
      return (await (await agentsRoute.GET(request("GET", "/api/lead/agents"))).json()).agents.find((a: { userId: string }) => a.userId === bea.userId); };
    const picker = async () => (await db.execute<{ state: string }>(sql`SELECT ${agentStateSql(bea.userId)} AS state`))[0].state;
    // Two minutes after the call, inside the default five: in wrap-up, busy to a transfer.
    expect(await listed()).toMatchObject({ state: "wrap-up" });
    expect(await picker()).toBe("busy");
    // A one-minute window: she is free again.
    await db.update(schema.tenants).set({ wrapupSeconds: 60 });
    expect(await listed()).toMatchObject({ state: "available" });
    expect(await picker()).toBe("available");
  });

  it("DI A4: a committed force-offline is in the access log even when the worker's reply is lost", async () => {
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    await signIn(lead);
    engineRef.loseReply = true;
    const res = await forceRoute.POST(request("POST", `/api/lead/agents/${desk.userId}/force-offline`, { reason: "Break" }), params({ userId: desk.userId }));
    expect(res.status).toBe(503);
    const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, desk.agentSessionId));
    expect(session.state).toBe("ended");
    const logged = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "lead.force_offline"));
    expect(logged).toEqual([expect.objectContaining({ userId: lead, subject: `user:${desk.userId}`, ip: "10.0.0.9", userAgent: "admin-test",
      detail: expect.objectContaining({ reason: "Break", agentSessionId: desk.agentSessionId }) })]);
    // A retry finds them already offline and logs nothing twice.
    engineRef.loseReply = false;
    expect((await forceRoute.POST(request("POST", `/api/lead/agents/${desk.userId}/force-offline`, { reason: "Break" }), params({ userId: desk.userId }))).status).toBe(409);
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "lead.force_offline"))).toHaveLength(1);
  });

  describe("queued force-offline: an agent on a call goes offline when the call and its wrap-up end", () => {
    const force = (userId: string, reason = "Break") =>
      forceRoute.POST(request("POST", `/api/lead/agents/${userId}/force-offline`, { reason }), params({ userId }));
    const listed = async (userId: string) => { await signIn(lead);
      return (await (await agentsRoute.GET(request("GET", "/api/lead/agents"))).json()).agents.find((a: { userId: string }) => a.userId === userId); };
    const sessionState = async (id: string) => (await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, id)))[0].state;
    const forcedEvents = () => db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "agent.forced_offline"));

    it("queues it (200 pending), idempotently, shows it to the lead and the agent, and applies it after the wrap-up", async () => {
      const call = await f.customerCall();
      const desk = await f.agent("desk@cape.test", "Desk Agent");
      await f.answer(call, desk, "CA" + "9".repeat(32));
      await signIn(lead);
      expect(await listed(desk.userId)).toMatchObject({ state: "on-call", pendingOffline: null });
      await signIn(lead);
      let res = await force(desk.userId, "Team meeting");
      expect([res.status, await res.json()]).toEqual([200, { ok: true, pending: true }]);
      expect(await sessionState(desk.agentSessionId)).toBe("active");
      // A second request while pending changes nothing.
      res = await force(desk.userId, "Another reason");
      expect([res.status, await res.json()]).toEqual([200, { ok: true, pending: true }]);
      expect(await listed(desk.userId)).toMatchObject({ state: "on-call", pendingOffline: { reason: "Team meeting", byName: "Lee Lead" } });
      const logged = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "lead.force_offline"));
      expect(logged).toEqual([expect.objectContaining({ userId: lead, subject: `user:${desk.userId}`, ip: "10.0.0.9",
        detail: expect.objectContaining({ reason: "Team meeting", pending: true, agentSessionId: desk.agentSessionId }) })]);
      // The agent's console is told, at the top level of its offers poll.
      await signIn(desk.userId);
      const offers = await (await offersRoute.GET(request("GET", `/api/agent/offers?agentSessionId=${desk.agentSessionId}&generation=${desk.generation}`))).json();
      expect(offers.pendingOffline).toEqual({ reason: "Team meeting", byName: "Lee Lead" });
      // Still on the call: nothing happens on the engine's tick.
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(desk.agentSessionId)).toBe("active");
      // The call ends: wrap-up still holds them, and they are offered no new work.
      await f.callStatus("CA" + "1".repeat(32), "completed");
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(desk.agentSessionId)).toBe("active");
      const next = await f.customerCall("CA" + "2".repeat(32));
      expect(await listOffers(f.tenantId, desk.userId)).toEqual([]);
      expect(await f.acceptOffer({ ...desk, interactionId: next.plan.interactionId })).toEqual({ status: "refused", reason: "offer_gone" });
      // The wrap-up is recorded: offline on the next tick, said so, and the list shows it.
      expect(await wrapUp(f.worker.engine, { ...desk, interactionId: call.plan.interactionId, outcome: "resolved", note: null })).toEqual({ status: "recorded" });
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(desk.agentSessionId)).toBe("ended");
      expect((await forcedEvents()).map(e => e.payload)).toEqual([expect.objectContaining({ agentSessionId: desk.agentSessionId, userId: desk.userId,
        byUserId: lead, reason: "Team meeting", queued: true })]);
      expect(await listed(desk.userId)).toMatchObject({ state: "offline", pendingOffline: null });
      // Offline now: a further request is the ordinary 409.
      await signIn(lead);
      expect((await force(desk.userId)).status).toBe(409);
    });

    it("an unrecorded wrap-up ends with its grace, and a ringing (accepted, joining) agent is queued too", async () => {
      const call = await f.customerCall();
      const desk = await f.agent("desk@cape.test", "Desk Agent");
      expect((await f.acceptOffer({ ...desk, interactionId: call.plan.interactionId })).status).toBe("accepted");
      await signIn(lead);
      const res = await force(desk.userId);
      expect([res.status, await res.json()]).toEqual([200, { ok: true, pending: true }]);
      await db.execute(sql`UPDATE join_tokens SET expires_at = clock_timestamp() - interval '1 second'`);
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(desk.agentSessionId)).toBe("ended");

      const call2 = await f.customerCall("CA" + "3".repeat(32));
      const bea = await f.agent("bea@cape.test", "Bea Agent");
      await f.answer(call2, bea, "CA" + "4".repeat(32));
      await signIn(lead);
      expect((await force(bea.userId)).status).toBe(200);
      await f.callStatus("CA" + "3".repeat(32), "completed");
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(bea.agentSessionId)).toBe("active");
      await db.execute(sql`UPDATE interactions SET closed_at = clock_timestamp() - interval '301 seconds' WHERE id = ${call2.plan.interactionId}`);
      await applyPendingOffline(f.worker.engine);
      expect(await sessionState(bea.agentSessionId)).toBe("ended");
    });

    it("a pending request dies with its session: a new console session starts clean", async () => {
      const call = await f.customerCall();
      const desk = await f.agent("desk@cape.test", "Desk Agent");
      await f.answer(call, desk, "CA" + "9".repeat(32));
      await signIn(lead);
      await force(desk.userId);
      const { claimSession } = await import("@/lib/engine/agent");
      await claimSession(f.worker.engine, desk.userId, null);
      expect(await listed(desk.userId)).toMatchObject({ pendingOffline: null });
    });
  });

  it("a lead sees every call; an agent only their own", async () => {
    const call = await f.customerCall();
    const desk = await f.agent("desk@cape.test", "Desk Agent");
    await f.answer(call, desk, "CA" + "9".repeat(32));
    const ids = async (who: string) => { await signIn(who); return (await (await callsRoute.GET(request("GET", "/api/calls"))).json()).calls.map((c: { interactionId: string }) => c.interactionId); };
    expect(await ids(lead)).toEqual([call.plan.interactionId]);
    expect(await ids(agent)).toEqual([]);
    expect(await ids(desk.userId)).toEqual([call.plan.interactionId]);
    await signIn(lead);
    expect((await callRoute.GET(request("GET", `/api/calls/${call.plan.interactionId}`), params({ id: call.plan.interactionId }))).status).toBe(200);
  });
});
