import { describe, expect, it, vi } from "vitest";
import type { AppId } from "../src/contracts/events.ts";
import { signPairRequest } from "../src/contracts/door.ts";
import { chassisAdminRoutes } from "../src/http/admin-routes.ts";
import * as admin from "../src/suite/admin-messages.ts";
import { createAccessFeedClient, memoryFeedStore } from "../src/contracts/feed-client.ts";
import { buildLibraryFiling, fileToLibrary } from "../src/contracts/library-filing.ts";
import { documentFile } from "../src/suite/app-messages.ts";
import { standInDoor } from "../src/testing/suite-door.ts";
import { askPeer, suiteCall } from "../src/suite/call.ts";
import { answers, refuse, suiteDoor } from "../src/suite/door.ts";
import { SUITE_CALL_PATH, type SuiteMessage } from "../src/suite/message.ts";
import { z } from "zod";

const SECRET = "fennec-feed-secret-0123456789abcdef";
const OTHER = "cape-pair-secret-0123456789abcdef-01";
const ORIGIN = "https://crm.test";

const asks: SuiteMessage<{ n: number }, { twice: number }> = { name: "number.double", from: ["management"], changes: true, ask: z.object({ n: z.number() }).strict(), answer: z.object({ twice: z.number() }) };

/** Fennec's door, connected to Admin and to Cape, and every request that reached it. */
function fennec() {
  const seen: Request[] = [];
  let ran = 0;
  const door = suiteDoor({
    app: "fennec",
    secretOf: (from) => ({ management: SECRET, cape: OTHER })[from as string],
    answers: [answers(asks, ({ n }) => (ran++, n < 0 ? refuse("negative", 409) : { twice: n * 2 }))],
  });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    seen.push(request.clone());
    return door(request);
  }) as typeof fetch;
  return { door, seen, fetchImpl, ran: () => ran };
}

type To = Partial<{ from: AppId; to: AppId; secret: string; now: () => Date; fetchImpl: typeof fetch }>;
const options = (o: To) => ({ from: o.from ?? "management", to: o.to ?? "fennec", peer: { origin: ORIGIN, secret: o.secret ?? SECRET }, timeoutMs: 1_000, now: o.now, fetchImpl: o.fetchImpl }) as const;

describe("a call through the suite door", () => {
  it("is answered, or refused in the handler's own words", async () => {
    const { fetchImpl } = fennec();
    expect(await suiteCall(asks, { n: 4 }, options({ fetchImpl }))).toEqual({ ok: true, data: { twice: 8 } });
    expect(await suiteCall(asks, { n: -1 }, options({ fetchImpl }))).toMatchObject({ ok: false, why: "refused", status: 409, error: "negative" });
  });

  it.each([
    ["the wrong secret", { secret: OTHER }, 401, "bad_signature"],
    ["a stale time", { now: () => new Date(Date.now() - 301_000) }, 401, "stale_request"],
    ["a time ahead of ours", { now: () => new Date(Date.now() + 302_000) }, 401, "stale_request"],
    ["an app it shares no secret with", { from: "corsac" as const }, 404, "not_configured"],
    ["a call meant for another app", { to: "corsac" as const }, 403, "wrong_app"],
    ["an app that may not send this message", { from: "cape" as const, secret: OTHER }, 403, "not_allowed"],
  ])("refuses %s, and runs nothing", async (_, over: To, status, error) => {
    const app = fennec();
    expect(await suiteCall(asks, { n: 1 }, options({ ...over, fetchImpl: app.fetchImpl }))).toMatchObject({ ok: false, why: "refused", status, error });
    expect(app.ran()).toBe(0);
  });

  it("captured, cannot be sent again", async () => {
    const app = fennec();
    await suiteCall(asks, { n: 1 }, options({ fetchImpl: app.fetchImpl }));
    const again = await app.door(app.seen[0]!);
    expect([again.status, await again.json()]).toEqual([409, { error: "replayed" }]);
    expect(app.ran()).toBe(1);
  });

  it("that only reads may be asked twice", async () => {
    const reads = { ...asks, changes: undefined };
    const door = suiteDoor({ app: "fennec", secretOf: () => SECRET, answers: [answers(reads, ({ n }) => ({ twice: n * 2 }))] });
    const body = JSON.stringify({ v: 1, from: "management", to: "fennec", id: "0123456789abcdef", message: reads.name, data: { n: 1 } });
    const sent = () => door(new Request(`${ORIGIN}${SUITE_CALL_PATH}`, { method: "POST", body, headers: { ...signPairRequest(SUITE_CALL_PATH, body, SECRET), "x-codefox-app": "management" } }));
    expect([(await sent()).status, (await sent()).status]).toEqual([200, 200]);
  });

  it("captured before a restart, which forgets the ids, is refused after it", async () => {
    const uptime = vi.spyOn(process, "uptime").mockReturnValue(5);
    const app = fennec();
    expect(await suiteCall(asks, { n: 1 }, options({ now: () => new Date(Date.now() - 30_000), fetchImpl: app.fetchImpl }))).toMatchObject({ status: 409, error: "replayed" });
    expect(await suiteCall(asks, { n: 1 }, options({ fetchImpl: app.fetchImpl }))).toMatchObject({ ok: true });
    uptime.mockRestore();
    expect(app.ran()).toBe(1);
  });

  it("whose sender signs with its own secret under another app's name is refused", async () => {
    const app = fennec();
    // Cape's own valid signature over an envelope that says it is Admin.
    const body = JSON.stringify({ v: 1, from: "management", to: "fennec", id: "0123456789abcdef", message: asks.name, data: { n: 1 } });
    const sent = (from: string) => app.door(new Request(`${ORIGIN}${SUITE_CALL_PATH}`, { method: "POST", body, headers: { ...signPairRequest(SUITE_CALL_PATH, body, OTHER), "x-codefox-app": from } }));
    expect((await sent("cape")).status).toBe(403);
    expect((await sent("management")).status).toBe(401);
    expect(app.ran()).toBe(0);
  });

  it("changed on the way, or carrying what the message does not take, is refused", async () => {
    const app = fennec();
    const changed = (async (url: string, init: RequestInit) => app.fetchImpl(url, { ...init, body: String(init.body).replace('"n":1', '"n":9') })) as typeof fetch;
    expect(await suiteCall(asks, { n: 1 }, options({ fetchImpl: changed }))).toMatchObject({ status: 401, error: "bad_signature" });
    expect(await suiteCall(asks, { n: 1, more: true } as never, options({ fetchImpl: app.fetchImpl }))).toMatchObject({ status: 400, error: "bad_body" });
    expect(app.ran()).toBe(0);
  });

  it.each([
    ["has no such address", () => new Response("<html>", { status: 404 })],
    ["sends it to its sign-in page", () => new Response(null, { status: 307, headers: { location: "/signin" } })],
    ["answers its sign-in page", () => new Response("<html>", { status: 200 })],
    ["asks for a session", () => Response.json({ error: "unauthorized" }, { status: 401 })],
  ])("to an app from before the door, which %s, says there is no door", async (_, reply) => {
    expect(await suiteCall(asks, { n: 1 }, options({ fetchImpl: (async () => reply()) as typeof fetch }))).toEqual({ ok: false, why: "no_door" });
  });

  it("to an app whose door does not know the message yet, says the same; to one that is down, does not", async () => {
    const newer = { ...asks, name: "number.triple" };
    expect(await suiteCall(newer, { n: 1 }, options({ fetchImpl: fennec().fetchImpl }))).toEqual({ ok: false, why: "no_door" });
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect(await suiteCall(asks, { n: 1 }, options({ fetchImpl: down }))).toEqual({ ok: false, why: "network" });
  });
});

describe("a message's own limits", () => {
  const limited: SuiteMessage<{ n: number }, { twice: number }> = { ...asks, name: "number.limited", from: ["cape"], perMinute: 2 };
  const cape = { from: "cape" as const, secret: OTHER };

  it("holds an app to how many it may send in a minute", async () => {
    const door = suiteDoor({ app: "fennec", secretOf: () => OTHER, answers: [answers(limited, ({ n }) => ({ twice: n * 2 }))] });
    const fetchImpl = (async (url: string, init: RequestInit) => door(new Request(url, init))) as typeof fetch;
    for (const n of [1, 2]) expect(await suiteCall(limited, { n }, options({ ...cape, fetchImpl }))).toMatchObject({ ok: true });
    expect(await suiteCall(limited, { n: 3 }, options({ ...cape, fetchImpl }))).toMatchObject({ status: 429, error: "rate_limited" });
  });

  it("takes both secrets while one is being replaced, and no third", async () => {
    const both = { ...limited, name: "number.both", perMinute: undefined };
    const door = suiteDoor({ app: "fennec", secretOf: () => [SECRET, OTHER], answers: [answers(both, ({ n }) => ({ twice: n }))] });
    const fetchImpl = (async (url: string, init: RequestInit) => door(new Request(url, init))) as typeof fetch;
    for (const secret of [SECRET, OTHER]) expect(await suiteCall(both, { n: 1 }, options({ from: "cape", secret, fetchImpl }))).toMatchObject({ ok: true });
    expect(await suiteCall(both, { n: 1 }, options({ from: "cape", secret: `${OTHER}x`, fetchImpl }))).toMatchObject({ status: 401 });
  });

  it("sends nothing the message does not name", async () => {
    const leaky = { ...limited, name: "number.leaky", perMinute: undefined };
    const door = suiteDoor({ app: "fennec", secretOf: () => OTHER, answers: [answers(leaky, ({ n }) => ({ twice: n, email: "ada@example.com" }))] });
    let sent = "";
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const response = await door(new Request(url, init));
      sent = await response.clone().text();
      return response;
    }) as typeof fetch;
    expect(await suiteCall(leaky, { n: 1 }, options({ ...cape, fetchImpl }))).toEqual({ ok: true, data: { twice: 1 } });
    expect(sent).toBe('{"twice":1}');
  });
});

describe("a call read as a status or a value", () => {
  it("files a document in Library, and tries later whatever keeps it from being filed", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    const filing = buildLibraryFiling({
      source: "corsac", orgId: "org_example_test", visibility: "org", client: null, createdBy: null, people: [],
      document: { id: "doc_1", version: 1, title: "Lease", kind: "signed", url: "https://sign.test/documents/doc_1", createdAt: at, note: null },
      file: { orgId: "org_example_test", app: "corsac", objectId: "art_1", filename: "Lease.pdf", contentType: "application/pdf", bytes: 10, sha256: "a".repeat(64), href: "https://sign.test/api/files/art_1" },
    });
    const filed = { status: "filed", pageId: "pg_1", url: "https://docs.test/p/pg_1", version: 1 };
    const got: unknown[] = [];
    let reply: () => unknown = () => filed;
    const fetchImpl = standInDoor("library", SECRET, [answers(documentFile, (document, from) => (got.push([from, document]), reply() as never))]);
    const send = () => fileToLibrary({ filing, origin: "https://docs.test", secret: SECRET, fetchImpl });
    expect(await send()).toEqual(filed);
    expect(got).toEqual([["corsac", filing]]);
    reply = () => refuse("fetch_failed", 502);
    expect(await send()).toEqual({ status: "retry", reason: "fetch_failed" });
    reply = () => ({ status: "lost" });
    expect(await send()).toEqual({ status: "retry", reason: "unreadable_answer" });
  });

  it("says not now, never no, when the other app began after the call was signed", async () => {
    const app = fennec();
    const before = () => new Date(Date.now() - process.uptime() * 1000 - 5_000);
    expect(await askPeer(asks, { n: 1 }, options({ fetchImpl: app.fetchImpl, now: before }))).toMatchObject({ ok: false, why: "status", status: 503, body: { error: "replayed" } });
    expect(app.ran()).toBe(0);
  });

  it("is asked once, whatever comes back", async () => {
    const app = fennec();
    expect(await askPeer(asks, { n: -1 }, options({ fetchImpl: app.fetchImpl }))).toMatchObject({ ok: false, why: "status", status: 409, body: { error: "negative" } });
    expect(await askPeer(asks, { n: 1 }, options({ from: "corsac", fetchImpl: app.fetchImpl }))).toMatchObject({ why: "status", status: 503 });
    expect(app.seen).toHaveLength(2);
    let tries = 0;
    expect(await askPeer(asks, { n: 1 }, options({ fetchImpl: (async () => (tries++, new Response("", { status: 502 }))) as typeof fetch }))).toMatchObject({ why: "status", status: 502 });
    expect(await askPeer(asks, { n: 1 }, options({ fetchImpl: (async () => { tries++; throw new TypeError("fetch failed"); }) as typeof fetch }))).toMatchObject({ why: "network" });
    expect(tries).toBe(2);
  });
});

describe("what an app tells Admin", () => {
  const poll = (fetchImpl: typeof fetch) => createAccessFeedClient({ baseUrl: "https://admin.test", secret: SECRET, app: "fennec", store: memoryFeedStore(), fetchImpl }).poll();
  const page = { entries: [], nextCursor: "0".repeat(20), servedAt: "2026-12-01T00:00:00.000Z" };

  it("goes to the older address only of an Admin with no door", async () => {
    const asked: string[] = [];
    const admin = (first: () => Response) => (async (url: string) => {
      asked.push(new URL(url).pathname);
      return asked.length === 1 ? first() : Response.json(page);
    }) as typeof fetch;
    expect(await poll(admin(() => new Response(null, { status: 404 })))).toMatchObject({ ok: true });
    expect(asked).toEqual([SUITE_CALL_PATH, "/api/feed/access-changes"]);
    asked.length = 0;
    expect(await poll(admin(() => new Response(null, { status: 502 })))).toMatchObject({ ok: false });
    expect(asked).toEqual([SUITE_CALL_PATH]);
  });

  it("reads an Admin that holds no secret for the app as a refusal, not as an older one", async () => {
    expect(await poll(standInDoor("management", "", []))).toMatchObject({ ok: false, error: expect.stringContaining("403") });
  });
});

describe("Admin's messages to a product", () => {
  const did: string[] = [];
  let connected = true;
  let playground = false;
  const routes = chassisAdminRoutes("fennec", {
    secret: () => (connected ? SECRET : null),
    updater: () => ({
      inputs: { stamp: { version: "0123456789abcdef0123456789abcdef01234567", build: 7, release: "1.2", builtAt: null } as never, check: async () => ({ state: "current" }) as never, configured: true, journal: async () => null as never, notesUrl: null as never },
      request: async () => ({ ok: true }),
      restart: async (tag) => (did.push(`restart ${tag}`), { ok: true }),
    }),
    inbox: () => ({
      conn: () => ({}) as never,
      inbox: {
        list: async (_c: unknown, user: string, o: { unreadOnly?: boolean }) => (did.push(`list ${user} ${o.unreadOnly}`), []),
        unread: async () => 3,
        markRead: async (_c: unknown, _u: string, ids?: readonly string[]) => ids?.length ?? 9,
      } as never,
    }),
    today: async ({ user }) => ({ items: [{ id: "t1", kind: "task", title: ` Call ${user} `, detail: null, at: null, due: "2020-01-01", href: "/tasks/t1" }] }),
    todayDone: async (tick) => ("id" in tick && tick.id === "t1" ? { changed: ["t1"] } : null),
    mirror: () => ({ cursor: () => "c1", enforcement: () => "enforce", users: async () => [{ id: "u1", role: "admin" }], env: {}, feedSecret: SECRET }),
    activity: async (after, limit) => ({ entries: [{ id: "a1", at: "2026-12-01T00:00:00.000Z", action: `${after}.${limit}`, actor: { kind: "system", ref: null }, subject: { type: null, id: null } }], next: "p2" }),
    members: async ({ role }) => (role === "member" ? { status: "invited", externalUserId: null } : { error: "owner_unknown" }),
    without: (part) => part === "members" && playground,
    handOver: { holdings: async (person) => (person === "u1" ? { person: "on", holdings: [] } : null), handOver: async () => [{ kind: "deals", moved: 2, private: 0, left: 0, reason: null }] },
    outsideShares: { read: async () => ({ entries: [], total: 0 }), stop: async ({ id }) => (did.push(`stop ${id}`), "stopped") },
    doNotContact: async () => ({ entries: [], total: 0, unlisted: [] }),
  });
  const fetchImpl = (async (url: string, init: RequestInit) => routes.door(new Request(url, init))) as typeof fetch;
  const ask = <A, B>(message: SuiteMessage<A, B>, data: A) => suiteCall(message, data, options({ fetchImpl }));
  const invitation = { v: 1 as const, app: "fennec" as const, identityId: "idn_1", email: "ada@example.com", name: null, role: "member", kind: "person" as const };
  const stop = { v: 1 as const, app: "fennec", kind: "partner_access" as const, id: "p1", by: { email: "owner@example.com", name: null } };

  it("arrive as they were sent and come back as Admin reads them", async () => {
    expect(await ask(admin.mirrorRead, {})).toMatchObject({ ok: true, data: { app: "fennec", users: 1, feedCursor: "c1", roles: { u1: "admin" } } });
    expect(await ask(admin.activityRead, { after: "p1", limit: 50 })).toMatchObject({ ok: true, data: { app: "fennec", next: "p2", entries: [{ action: "p1.50" }] } });
    expect(await ask(admin.memberInvite, invitation)).toEqual({ ok: true, data: { status: "invited", externalUserId: null } });
    expect(await ask(admin.inboxAsk, { op: "list", user: "u1", unread: true, before: null })).toEqual({ ok: true, data: { data: [], unread: 3 } });
    expect(did).toContain("list u1 true");
    expect(await ask(admin.inboxAsk, { op: "read", user: "u1", ids: ["a", "b"] })).toEqual({ ok: true, data: { read: 2 } });
    expect(await ask(admin.todayRead, { user: "u1", zone: "Europe/London" })).toMatchObject({ ok: true, data: { items: [{ title: "Call u1", overdue: true }], more: 0 } });
    expect(await ask(admin.todayTick, { user: "u1", id: "t1", done: true })).toEqual({ ok: true, data: { changed: ["t1"] } });
    expect(await ask(admin.holdingsRead, { person: "u1" })).toMatchObject({ ok: true, data: { person: "on" } });
    expect(await ask(admin.holdingsMove, { person: "u1", to: "u2", by: null })).toMatchObject({ ok: true, data: { moved: [{ moved: 2 }] } });
    expect(await ask(admin.outsideSharesRead, {})).toMatchObject({ ok: true, data: { total: 0 } });
    expect(await ask(admin.outsideShareClose, stop)).toEqual({ ok: true, data: { v: 1, outcome: "stopped" } });
    expect(await ask(admin.doNotContactRead, {})).toMatchObject({ ok: true, data: { app: "fennec" } });
    expect(await ask(admin.updateRead, {})).toMatchObject({ ok: true });
    expect(await ask(admin.updateRestart, {})).toMatchObject({ ok: true });
    expect(did).toContain("restart 0123456789abcdef0123456789abcdef01234567");
  });

  it("are refused in the same words the old addresses use", async () => {
    expect(await ask(admin.memberInvite, { ...invitation, role: "admin" })).toMatchObject({ status: 409, error: "owner_unknown" });
    expect(await ask(admin.memberInvite, { ...invitation, app: "corsac", role: "member" })).toMatchObject({ status: 403, error: "wrong_app" });
    expect(await ask(admin.outsideShareClose, { ...stop, app: "corsac" })).toMatchObject({ status: 403, error: "wrong_app" });
    expect(await ask(admin.todayTick, { user: "u1", id: "nope", done: true })).toMatchObject({ status: 409, error: "gone" });
    expect(await ask(admin.holdingsRead, { person: "u9" })).toMatchObject({ status: 404, error: "unknown_person" });
    expect(await ask(admin.holdingsMove, { person: "u1", to: "u1", by: null })).toMatchObject({ status: 409, error: "unknown_receiver" });
    expect(await ask(admin.updateInstall, {})).toMatchObject({ status: 409 });
  });

  it("find nothing where the product has no such part, or Admin is not connected", async () => {
    playground = true;
    expect(await ask(admin.memberInvite, invitation)).toMatchObject({ status: 404, error: "not_configured" });
    playground = false;
    connected = false;
    expect(await ask(admin.mirrorRead, {})).toMatchObject({ status: 404, error: "not_configured" });
    connected = true;
    const bare = chassisAdminRoutes("pampas", { secret: () => SECRET });
    const none = await suiteCall(admin.todayRead, { user: "u1", zone: "UTC" }, options({ to: "pampas", fetchImpl: (async (url: string, init: RequestInit) => bare.door(new Request(url, init))) as typeof fetch }));
    expect(none).toEqual({ ok: false, why: "no_door" });
  });
});
