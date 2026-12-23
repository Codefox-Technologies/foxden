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

/** One call to a person's own mailbox, as the panel fetches it. */
const mailbox = async (method: "GET" | "POST", provider: string, call: string): Promise<Response> => {
  const path = `/api/integrations/${provider}/${call}`;
  const route = await import("./integrations/[provider]/[call]/route");
  return route[method](method === "GET" ? get(path) : post(path, { dealId: "dl_1", messageId: "m1" }), { params: Promise.resolve({ provider, call }) });
};

const ROUTES: [string, () => Promise<Response>][] = [
  ...["google", "microsoft"].flatMap((provider): [string, () => Promise<Response>][] => [
    ...["status", "connect", "events", "signals", "messages"].map((call): [string, () => Promise<Response>] => [`GET ${provider} ${call}`, () => mailbox("GET", provider, call)]),
    ...["disconnect", "import", "import-photos"].map((call): [string, () => Promise<Response>] => [`POST ${provider} ${call}`, () => mailbox("POST", provider, call)]),
  ]),
  ["POST push", async () => (await import("./push/route")).POST(post("/api/push", subscription))],
  ["DELETE push", async () => (await import("./push/route")).DELETE(post("/api/push", subscription, "DELETE"))],
  ["GET notifications", async () => (await import("./notifications/route")).GET(get("/api/notifications"))],
  ["DELETE notifications", async () => (await import("./notifications/route")).DELETE(post("/api/notifications", { ids: ["ntf_1"] }, "DELETE"))],
  ["POST notifications read", async () => (await import("./notifications/route")).POST(post("/api/notifications", {}))],
  // The bell's settings (per-topic choices), the same session and nothing else.
  ["GET notification preferences", async () => (await import("./notifications/route")).GET(get("/api/notifications?preferences=1"))],
  ["PATCH notification preferences", async () => (await import("./notifications/route")).PATCH(post("/api/notifications", { inbox: { tasks: false } }, "PATCH"))],
  [
    "POST client documents",
    async () =>
      (await import("./client-documents/route")).POST(
        new NextRequest("https://crm.test/api/client-documents", { method: "POST", body: new FormData() }),
      ),
  ],
];

beforeEach(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  state.user = REP;
  state.access = { allow: true, wouldDeny: false, reason: null };
});

describe("routes a page fetches, for somebody the access feed refuses", () => {
  // 30 s: the first import of a route is slow on a cold run.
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

  it("answers no other word, and no call by the wrong method", async () => {
    for (const [provider, call] of [["growth", "status"], ["google", "callback"], ["google", "constructor"], ["constructor", "status"]] as const)
      expect((await mailbox("GET", provider, call)).status).toBe(404);
    expect((await mailbox("GET", "google", "disconnect")).status).toBe(405);
    expect((await mailbox("POST", "google", "status")).status).toBe(405);
  });
});
