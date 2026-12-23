import { describe, expect, it } from "vitest";
import { inboxRoutes, inboxSource, type InboxReader } from "../src/notifications/inbox-http.ts";

const calls: unknown[][] = [];
const topics = [{ id: "tasks", label: "Tasks", choices: [], inbox: { on: true } }];
const inbox = {
  list: async (_c: unknown, user: string) => [{ id: "n1", user }],
  unread: async () => 1,
  markRead: async (_c: unknown, user: string, ids?: string[]) => (calls.push(["read", user, ids]), 1),
  clear: async (_c: unknown, user: string, ids?: string[]) => (calls.push(["clear", user, ids]), 1),
  preferences: async (_c: unknown, _u: string, o: { settingsHref?: string }) => ({ topics, settingsHref: o?.settingsHref }),
  applyPreferences: async (_c: unknown, user: string, change: unknown) => void calls.push(["choices", user, change]),
} as unknown as InboxReader;

const at = "https://app.test/api/notifications";
const ask = (method: string, body?: unknown, query = "") => new Request(at + query, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const routes = (me: string | null, same = true) => inboxRoutes({ inbox, conn: () => ({}) as never, me: async () => me, guard: () => same, settingsHref: "/s" });

describe("a product's one notification address", () => {
  it("answers the notices, or the choices when asked for them", async () => {
    expect(await (await routes("u1").GET(ask("GET"))).json()).toEqual({ data: [{ id: "n1", user: "u1" }], unread: 1 });
    expect(await (await routes("u1").GET(ask("GET", undefined, "?preferences=1"))).json()).toEqual({ topics, settingsHref: "/s" });
  });

  it("marks read and clears for the signed-in person alone, whatever the body names", async () => {
    calls.length = 0;
    expect(await (await routes("u1").POST(ask("POST", { ids: ["n1"], user: "u2" }))).json()).toEqual({ read: 1 });
    expect(await (await routes("u1").DELETE(ask("DELETE", {}))).json()).toEqual({ cleared: 1 });
    expect(calls).toEqual([["read", "u1", ["n1"]], ["clear", "u1", undefined]]);
  });

  it("refuses nobody signed in, another origin's write, and a body it does not understand", async () => {
    calls.length = 0;
    for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
      expect((await routes(null)[method](ask(method, method === "GET" ? undefined : {}))).status).toBe(401);
      expect((await routes("u1", false)[method](ask(method, method === "GET" ? undefined : {}))).status).toBe(method === "GET" ? 200 : 403);
    }
    expect((await routes("u1").POST(ask("POST", { ids: "n1" }))).status).toBe(400);
    expect((await routes("u1").PATCH(ask("PATCH", { choices: { nothing: "off" } }))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("tells a connected bell where Admin marks read, and a bell alone nothing more than its own address", () => {
    expect(inboxSource({ admin: null, secret: null })).toEqual({ list: "/api/notifications", preferences: "/api/notifications?preferences=1", suite: false });
    expect(inboxSource({ admin: "https://admin.test/", secret: "s" })).toMatchObject({
      list: "https://admin.test/api/inbox", read: "https://admin.test/api/inbox/read",
      own: { list: "/api/notifications", preferences: "/api/notifications?preferences=1" },
    });
  });
});
