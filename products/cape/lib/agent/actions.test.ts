import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ reply: {} as Record<string, unknown>, calls: [] as [string, unknown][], user: null as { id: string } | null }));
vi.mock("@/lib/voice/inbound", () => Object.fromEntries(["acceptOffer", "agentBack", "consultColleague", "declineOffer", "hangUpCall", "holdCustomer", "leaveCall",
  "noteLine", "recordingPauseAction", "releaseAccept", "transferCall"].map(name => [name, async (args: unknown) => { engine.calls.push([name, args]); return engine.reply; }])));
vi.mock("@/lib/agent/session", () => ({ agentHold: async () => null, sessionGone: async () => ({ code: "stale_session" }) }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser: async () => engine.user ?? Response.json({ code: "unauthorized" }, { status: 401 }) }));
vi.mock("@/lib/auth/request-guard", () => ({ isSameOrigin: (req: Request) => req.headers.get("origin") === "https://cape.test" }));

import { agentAction } from "./actions";

const session = { agentSessionId: "ses_aaaaaaaaaaaaaaaa", generation: 1 };
const interactionId = "int_aaaaaaaaaaaaaaaa";
const press = (action: string, body: unknown, origin = "https://cape.test") =>
  agentAction(new Request(`https://cape.test/api/agent/${action}`, { method: "POST", headers: { origin }, body: JSON.stringify(body) }), action);

beforeEach(() => { engine.calls = []; engine.reply = { status: "ok" }; engine.user = { id: "usr_me" }; });

describe("the console's live-call keys", () => {
  it.each(["accept", "back", "consult", "decline", "hangup", "hold", "leave", "line", "recording", "release", "transfer"])("%s asks who is there before anything", async action => {
    expect((await press(action, {}, "https://elsewhere.test")).status).toBe(403);
    engine.user = null;
    expect((await press(action, {})).status).toBe(401);
    expect(engine.calls).toEqual([]);
  });

  it("decides as the signed-in person: a userId in the body is refused, never used", async () => {
    expect((await press("hangup", { ...session, interactionId, userId: "usr_other" })).status).toBe(400);
    expect((await press("hangup", { ...session, interactionId })).status).toBe(200);
    expect(engine.calls).toEqual([["hangUpCall", { ...session, interactionId, userId: "usr_me" }]]);
  });

  it("a colleague is asked by their id; a phone number or a queue is refused", async () => {
    engine.reply = { status: "ok", consultId: "csl_1" };
    for (const target of [{ kind: "number", e164: "+15550100" }, { kind: "queue", queueId: "que_aaaaaaaaaaaaaaaa" }])
      expect((await press("consult", { ...session, interactionId, target })).status).toBe(400);
    const asked = await press("consult", { ...session, interactionId, target: { kind: "agent", userId: "usr_bbbbbbbbbbbbbbbb" }, note: "  " });
    expect([asked.status, await asked.json()]).toEqual([202, { consultId: "csl_1" }]);
    expect(engine.calls).toMatchObject([["consultColleague", { note: null }]]);
  });

  it("a refusal is a 409 naming why, and a word that is no key is a 404", async () => {
    engine.reply = { status: "refused", reason: "not_shared" };
    const refusal = await press("leave", { ...session, interactionId });
    expect([refusal.status, await refusal.json()]).toEqual([409, { code: "not_shared" }]);
    for (const word of ["nothing", "constructor"]) expect((await press(word, session)).status).toBe(404);
  });
});
