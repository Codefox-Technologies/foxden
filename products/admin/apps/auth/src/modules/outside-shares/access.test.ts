import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopQuestion } from "@/lib/outside-shares-words";
import type { OutsideShare } from "@codefox/shared/contracts/outside-shares.ts";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://nobody:nobody@127.0.0.1:9/none_test";
  process.env.APP_SECRET ??= "outside-shares-test-secret-0123456789abcdef";
  process.env.HOME_ORG_ID ??= "org_test";
});
const session = vi.hoisted(() => ({ role: null as null | "owner" | "member" }));
const look = vi.hoisted(() => vi.fn(async () => ({ at: new Date(0), reads: [], shared: [] })));
const stop = vi.hoisted(() => vi.fn(async () => "stopped" as const));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => (session.role ? { value: "token" } : undefined) }) }));
vi.mock("next/navigation", async (real) => ({ ...(await real<object>()), redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("@/modules/sessions/service", async (real) => ({ ...(await real<object>()),
  validateSession: async () => ({ identityId: "idt_1", orgId: "org_test", email: "ada@example.com", name: "Ada", role: session.role }), validateAuthSession: async () => null }));
vi.mock("./service", async (real) => ({ ...(await real<object>()), sharedOutsideLook: look, stopSharedOutside: stop }));

const { default: Page } = await import("@/app/(console)/settings/company/shared-outside/page");
const { stopSharedOutsideAction } = await import("@/app/(console)/settings/company/shared-outside/actions");
const { gather, readProduct, stopSharedOutside } = await vi.importActual<typeof import("./service")>("./service");

const form = (over: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ app: "recall", kind: "meeting_link", id: "mtg_1", ...over })) data.set(name, value);
  return data;
};
const open = () => Page({ searchParams: Promise.resolve({}) });
const share: OutsideShare = { id: "mtg_1", kind: "meeting_link", title: null, sharedBy: "Ada", people: null, since: "2026-12-01T10:00:00.000Z", until: null, manage: null };
const peer = { origin: "https://meet.example.com", secret: "a-feed-secret-0123456789abcdef-0123" };

beforeEach(() => { look.mockClear(); stop.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

describe("only an Owner", () => {
  it("opens the page and stops something, as themselves", async () => {
    session.role = "owner";
    await open();
    expect(await stopSharedOutsideAction({}, form())).toMatchObject({ ok: true });
    expect(look).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith({ app: "recall", kind: "meeting_link", id: "mtg_1", by: { email: "ada@example.com", name: "Ada" } });
  });

  it.each([["member" as const, "redirect /?denied=owner_required"], [null, "redirect /signin"]])("not a %s, and nothing is read or stopped for them", async (role, to) => {
    session.role = role;
    await expect(open()).rejects.toThrow(to);
    await expect(stopSharedOutsideAction({}, form())).rejects.toThrow(to);
    expect(look).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("asks no app to stop something of a kind or an app this page does not know", async () => {
    session.role = "owner";
    expect(await stopSharedOutsideAction({}, form({ app: "cape" }))).toHaveProperty("error");
    expect(await stopSharedOutsideAction({}, form({ kind: "everything" }))).toHaveProperty("error");
    expect(stop).not.toHaveBeenCalled();
  });
});

describe("a product that cannot be read says so", () => {
  const answering = (response: () => Response) => vi.stubGlobal("fetch", async () => response());
  const door = (body: unknown, status = 200) => Response.json(body, { status, headers: { [SUITE_DOOR_HEADER]: "1" } });
  const why = async (p: Parameters<typeof readProduct>[1] = peer) => { const r = await readProduct("recall", p); return "notRead" in r ? r.notRead : "read"; };

  it("not installed, not connected, too old, or no answer: never an empty list", async () => {
    expect(await why({ origin: undefined, secret: null })).toBe("not_installed");
    expect(await why({ ...peer, secret: null })).toBe("not_connected");
    answering(() => door({ error: "not_configured" }, 404));
    expect(await why()).toBe("not_connected");
    answering(() => new Response("<html>", { status: 404 }));
    expect(await why()).toBe("too_old");
    answering(() => new Response(null, { status: 307, headers: { location: "/signin" } }));
    expect(await why()).toBe("too_old");
    answering(() => door({ v: 1, app: "corsac", entries: [], total: 0 }));
    expect(await why()).toBe("no_answer");
    // The whole answer is refused when an entry carries a link.
    answering(() => door({ v: 1, app: "recall", entries: [{ ...share, url: "https://meet.example.com/s/token" }], total: 1 }));
    expect(await why()).toBe("no_answer");
    answering(() => { throw new TypeError("fetch failed"); });
    expect(await why()).toBe("no_answer");
    answering(() => door({ v: 1, app: "recall", entries: [share], total: 1 }));
    expect(await why()).toBe("read");
  });

  it("lists what was read, newest first, and nothing for a product that was not", () => {
    const older = { ...share, id: "mtg_0", since: "2026-11-01T10:00:00.000Z" };
    const shared = gather([{ app: "recall", answer: { v: 1, app: "recall", entries: [older, share], total: 2 } }, { app: "corsac", notRead: "no_answer" }]);
    expect(shared.map((entry) => `${entry.app} ${entry.id}`)).toEqual(["recall mtg_1", "recall mtg_0"]);
  });
});

describe("a stop", () => {
  const by = { email: "ada@example.com", name: "Ada" };
  const asked = { app: "recall" as const, kind: "meeting_link" as const, id: "mtg_1", by };

  it("of a form says it can be reopened only where it can be", () => {
    expect(stopQuestion({ app: "pampas", kind: "public_form" })).toContain("reopened in Pampas");
    expect(stopQuestion({ app: "corsac", kind: "public_form" })).toBe("Close this form?\n\nIt takes no new answers here.");
  });

  it("reaches the product signed, and the product stops exactly what was asked", async () => {
    const stopped = vi.fn(async () => "stopped" as const);
    const routes = chassisAdminRoutes("recall", { secret: () => peer.secret, outsideShares: { read: async () => ({ entries: [], total: 0 }), stop: stopped } });
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => routes.door(new Request(url, init)));
    expect(await stopSharedOutside(asked, peer)).toBe("stopped");
    expect(stopped).toHaveBeenCalledWith({ v: 1, ...asked });
  });

  it("that did not reach the product says so, and never that it was stopped", async () => {
    expect(await stopSharedOutside(asked, { origin: undefined, secret: null })).toBe("unreachable");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 307, headers: { location: "/signin" } }));
    expect(await stopSharedOutside(asked, peer)).toBe("unreachable");
    vi.stubGlobal("fetch", async () => Response.json({ error: "bad_signature" }, { status: 401, headers: { [SUITE_DOOR_HEADER]: "1" } }));
    expect(await stopSharedOutside(asked, peer)).toBe("unreachable");
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    expect(await stopSharedOutside(asked, peer)).toBe("unreachable");
  });
});
