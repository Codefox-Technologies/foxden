import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The routes the Google panel and the push set-up fetch asked for a session
 * and nothing else, so somebody the access feed refuses (revoked in the
 * console, ACCESS_ENFORCEMENT=enforce) kept searching their mailbox for any
 * deal's people, importing mail onto any timeline and registering devices,
 * while every page turned them away. They now ask what `requireUser` asks,
 * answered as the 401 a fetch expects rather than a redirect to sign-in.
 */

const REP = { id: "usr_rep", email: "rep@acme.test", name: "Rep", role: "member" };
const state = vi.hoisted(() => ({ user: null as unknown, access: null as unknown }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session-token" }) }),
  headers: async () => new Headers(),
}));
// The real guard, over a session and a feed answer each case sets.
vi.mock("@/modules/auth/service", () => ({ logout: async () => {}, validateSession: async () => state.user }));
vi.mock("@/modules/access/feed", () => ({ decideAccess: async () => state.access }));
// A refused request reads nothing.
vi.mock("@/db/client", () => ({
  db: new Proxy({}, { get: (_, key) => { throw new Error(`read the database (${String(key)})`); } }),
}));

const get = (path: string) => new NextRequest(`https://crm.test${path}?dealId=dl_1`);
const post = (path: string, body: unknown, method = "POST") =>
  new NextRequest(`https://crm.test${path}`, { method, body: JSON.stringify(body) });
const subscription = { endpoint: "https://push.example.com/s/1", keys: { p256dh: "k", auth: "a" } };

const ROUTES: [string, () => Promise<Response>][] = [
  ["GET status", async () => (await import("./integrations/google/status/route")).GET()],
  ["GET connect", async () => (await import("./integrations/google/connect/route")).GET()],
  ["POST disconnect", async () => (await import("./integrations/google/disconnect/route")).POST()],
  ["GET events", async () => (await import("./integrations/google/events/route")).GET(get("/api/integrations/google/events"))],
  ["GET signals", async () => (await import("./integrations/google/signals/route")).GET(get("/api/integrations/google/signals"))],
  ["GET messages", async () => (await import("./integrations/google/messages/route")).GET(get("/api/integrations/google/messages"))],
  [
    "POST import",
    async () =>
      (await import("./integrations/google/import/route")).POST(
        post("/api/integrations/google/import", { dealId: "dl_1", messageId: "m1" }),
      ),
  ],
  ["POST import-photos", async () => (await import("./integrations/google/import-photos/route")).POST()],
  // Microsoft 365's twins, asked the same.
  ["GET microsoft status", async () => (await import("./integrations/microsoft/status/route")).GET()],
  ["GET microsoft connect", async () => (await import("./integrations/microsoft/connect/route")).GET()],
  ["POST microsoft disconnect", async () => (await import("./integrations/microsoft/disconnect/route")).POST()],
  ["GET microsoft events", async () => (await import("./integrations/microsoft/events/route")).GET(get("/api/integrations/microsoft/events"))],
  ["GET microsoft signals", async () => (await import("./integrations/microsoft/signals/route")).GET(get("/api/integrations/microsoft/signals"))],
  ["GET microsoft messages", async () => (await import("./integrations/microsoft/messages/route")).GET(get("/api/integrations/microsoft/messages"))],
  [
    "POST microsoft import",
    async () =>
      (await import("./integrations/microsoft/import/route")).POST(
        post("/api/integrations/microsoft/import", { dealId: "dl_1", messageId: "m1" }),
      ),
  ],
  ["POST push", async () => (await import("./push/route")).POST(post("/api/push", subscription))],
  ["DELETE push", async () => (await import("./push/route")).DELETE(post("/api/push", subscription, "DELETE"))],
  ["GET notifications", async () => (await import("./notifications/route")).GET()],
  ["DELETE notifications", async () => (await import("./notifications/route")).DELETE(post("/api/notifications", { ids: ["ntf_1"] }, "DELETE"))],
  ["POST notifications read", async () => (await import("./notifications/read/route")).POST(post("/api/notifications/read", {}))],
  // The bell's settings (per-topic choices), the same session and nothing else.
  ["GET notification preferences", async () => (await import("./notifications/preferences/route")).GET()],
  ["PATCH notification preferences", async () => (await import("./notifications/preferences/route")).PATCH(post("/api/notifications/preferences", { inbox: { tasks: false } }, "PATCH"))],
  [
    "POST client documents",
    async () =>
      (await import("./client-documents/route")).POST(
        new NextRequest("https://crm.test/api/client-documents", { method: "POST", body: new FormData() }),
      ),
  ],
  // The CRM Copilot's four: asked for nothing, not even whether the copilot is on.
  ["POST copilot turn", async () => (await import("./copilot/turn/route")).POST(post("/api/copilot/turn", { message: "hi" }))],
  ["GET copilot threads", async () => (await import("./copilot/threads/route")).GET()],
  [
    "GET copilot thread",
    async () =>
      (await import("./copilot/threads/[id]/route")).GET(get("/api/copilot/threads/cpt_1"), { params: Promise.resolve({ id: "cpt_1" }) }),
  ],
  [
    "POST copilot proposal",
    async () =>
      (await import("./copilot/proposals/[messageId]/route")).POST(post("/api/copilot/proposals/cpm_1", { decision: "confirm" }), {
        params: Promise.resolve({ messageId: "cpm_1" }),
      }),
  ],
];

beforeEach(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  state.user = REP;
  state.access = { allow: true, wouldDeny: false, reason: null };
});

describe("routes a page fetches, for somebody the access feed refuses", () => {
  // 30 s: the first import of a route (the copilot's pulls in the MCP server) is slow on a cold run.
  it.each(ROUTES)("%s answers 401 before doing anything", async (_, call) => {
    state.access = { allow: false, wouldDeny: true, reason: "grant_revoked" };
    expect((await call()).status).toBe(401);
  }, 30_000);

  it.each(ROUTES)("%s answers 401 with no session, as before", async (_, call) => {
    state.user = null;
    expect((await call()).status).toBe(401);
  }, 30_000);

  it("lets an allowed member through", async () => {
    const res = await ROUTES[0]![1]();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ enabled: false });
  });
});
