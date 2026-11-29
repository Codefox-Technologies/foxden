import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The bell's routes at their HTTP boundary: a console session is required, every read and write is the session's
 * own identity (never an id from the caller), and a write from another site is refused before it is read.
 */

const mocks = vi.hoisted(() => ({
  getCurrentAdmin: vi.fn(),
  list: vi.fn(),
  unread: vi.fn(),
  clear: vi.fn(),
  markRead: vi.fn(),
  preferencesOf: vi.fn(),
  applyPreferences: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getCurrentAdmin: mocks.getCurrentAdmin }));
vi.mock("@/db/client", () => ({ db: { transaction: (fn: (tx: unknown) => unknown) => fn("tx") } }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.acme.example" }) }));
vi.mock("@/modules/notifications/service", () => ({
  listNotifications: mocks.list,
  unreadCount: mocks.unread,
  clearNotifications: mocks.clear,
  markRead: mocks.markRead,
}));
vi.mock("@/modules/notifications/topics", () => ({ preferencesOf: mocks.preferencesOf, applyPreferences: mocks.applyPreferences }));

const feed = await import("./route");
const read = await import("./read/route");
const prefs = await import("./preferences/route");

const ORIGIN = "https://admin.acme.example";
const me = { identityId: "idn_me", role: "member" };
const req = (method: string, body?: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/notifications`, {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const wire = {
  mail: false,
  settingsHref: null,
  topics: [{ id: "health", label: "Product health", offers: ["off"], email: "off", own: false, inbox: true }],
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.list.mockResolvedValue([]);
  mocks.unread.mockResolvedValue(0);
  mocks.preferencesOf.mockResolvedValue(wire);
});

describe("without a console session", () => {
  it("every route is 401 and reads nothing", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(null);
    expect((await feed.GET()).status).toBe(401);
    expect((await feed.DELETE(req("DELETE"))).status).toBe(401);
    expect((await read.POST(req("POST"))).status).toBe(401);
    expect((await prefs.GET()).status).toBe(401);
    expect((await prefs.PATCH(req("PATCH", { inbox: { health: false } }))).status).toBe(401);
    for (const m of [mocks.list, mocks.unread, mocks.clear, mocks.markRead, mocks.preferencesOf, mocks.applyPreferences]) expect(m).not.toHaveBeenCalled();
  });
});

describe("GET /api/notifications", () => {
  it("answers the session's own feed, a member's too, with dates as ISO strings and nothing cached", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    mocks.unread.mockResolvedValue(1);
    mocks.list.mockResolvedValue([
      { id: "ntf_1", userId: "idn_me", topic: "health", kind: "product.unreachable", title: "Fennec CRM stopped answering Admin", body: null, href: "/setup", actorName: null, readAt: null, createdAt: new Date("2026-11-11T10:00:00Z") },
    ]);
    const res = await feed.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.list).toHaveBeenCalledWith(expect.anything(), "idn_me");
    expect(await res.json()).toEqual({
      unread: 1,
      data: [{ id: "ntf_1", topic: "health", kind: "product.unreachable", title: "Fennec CRM stopped answering Admin", body: null, href: "/setup", actorName: null, readAt: null, createdAt: "2026-11-11T10:00:00.000Z" }],
    });
  });
});

describe("writes", () => {
  it("mark read and clear take ids from the body and the identity from the session, never from the body", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    mocks.markRead.mockResolvedValue(1);
    mocks.clear.mockResolvedValue(2);
    expect(await (await read.POST(req("POST", { ids: ["ntf_1", 7], userId: "idn_victim" }))).json()).toEqual({ marked: 1 });
    expect(mocks.markRead).toHaveBeenCalledWith(expect.anything(), "idn_me", ["ntf_1"]);
    expect(await (await feed.DELETE(req("DELETE", { ids: ["ntf_2"], identityId: "idn_victim" }))).json()).toEqual({ cleared: 2 });
    expect(mocks.clear).toHaveBeenCalledWith(expect.anything(), "idn_me", ["ntf_2"]);
  });

  it("no body means all of the session's own rows", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    await read.POST(req("POST"));
    await feed.DELETE(req("DELETE"));
    expect(mocks.markRead).toHaveBeenCalledWith(expect.anything(), "idn_me", undefined);
    expect(mocks.clear).toHaveBeenCalledWith(expect.anything(), "idn_me", undefined);
  });

  it("a write from another site is 403 before the session or the body is read (cross-site request forgery)", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    const evil = "https://evil.example";
    expect((await read.POST(req("POST", {}, evil))).status).toBe(403);
    expect((await feed.DELETE(req("DELETE", {}, evil))).status).toBe(403);
    expect((await prefs.PATCH(req("PATCH", { inbox: { health: false } }, evil))).status).toBe(403);
    const crossSite = new Request(`${ORIGIN}/api/notifications/read`, { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
    expect((await read.POST(crossSite)).status).toBe(403);
    expect(mocks.getCurrentAdmin).not.toHaveBeenCalled();
    expect(mocks.markRead).not.toHaveBeenCalled();
  });
});

describe("/api/notifications/preferences", () => {
  it("GET answers the session's own choices, uncached", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    const res = await prefs.GET();
    expect(await res.json()).toEqual(wire);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.preferencesOf).toHaveBeenCalledWith(expect.anything(), "idn_me");
  });

  it("PATCH stores an in-app switch for the session's identity and answers the new choices", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    const res = await prefs.PATCH(req("PATCH", { inbox: { health: false } }));
    expect(res.status).toBe(200);
    expect(mocks.applyPreferences).toHaveBeenCalledWith("tx", "idn_me", { email: {}, inbox: { health: false } });
  });

  it("PATCH refuses an email choice (Admin sends none), an unknown topic and an empty body", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(me);
    for (const body of [{ choices: { health: "now" } }, { inbox: { payroll: false } }, {}]) {
      expect((await prefs.PATCH(req("PATCH", body))).status).toBe(400);
    }
    expect(mocks.applyPreferences).not.toHaveBeenCalled();
  });
});
