import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://nobody:nobody@127.0.0.1:9/none_test";
  process.env.APP_SECRET ??= "do-not-contact-test-secret-0123456789abcdef";
  process.env.HOME_ORG_ID ??= "org_test";
});
const session = vi.hoisted(() => ({ role: null as null | "owner" | "member" }));
const look = vi.hoisted(() => vi.fn(async () => ({ at: new Date(0), reads: [], addresses: [] })));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => (session.role ? { value: "token" } : undefined) }) }));
vi.mock("next/navigation", async (real) => ({ ...(await real<object>()), redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("@/modules/sessions/service", async (real) => ({ ...(await real<object>()),
  validateSession: async () => ({ identityId: "idt_1", orgId: "org_test", email: "ada@example.com", role: session.role }), validateAuthSession: async () => null }));
vi.mock("./service", async (real) => ({ ...(await real<object>()), doNotContactLook: look }));

const { default: Page } = await import("@/app/(console)/settings/company/do-not-contact/page");
const { findRefusalsAction } = await import("@/app/(console)/settings/company/do-not-contact/actions");
const { readProduct } = await import("./service");

const form = new FormData();
form.set("address", "ada@example.com");
const open = () => Page({ searchParams: Promise.resolve({}) });

beforeEach(() => look.mockClear());

describe("only an Owner", () => {
  it("opens the page and looks somebody up", async () => {
    session.role = "owner";
    await open();
    expect(await findRefusalsAction({}, form)).toMatchObject({ ok: true, found: [] });
    expect(look).toHaveBeenCalledTimes(2);
  });

  it.each([["member" as const, "redirect /?denied=owner_required"], [null, "redirect /signin"]])("not a %s, and nothing is read for them", async (role, to) => {
    session.role = role;
    await expect(open()).rejects.toThrow(to);
    await expect(findRefusalsAction({}, form)).rejects.toThrow(to);
    expect(look).not.toHaveBeenCalled();
  });
});

describe("a product that cannot be read says so", () => {
  const peer = { origin: "https://calls.example.com", secret: "a-feed-secret-0123456789abcdef-0123" };
  const answering = (response: () => Response) => vi.stubGlobal("fetch", async () => response());
  const door = (body: unknown, status = 200) => Response.json(body, { status, headers: { [SUITE_DOOR_HEADER]: "1" } });
  const why = async (p: Parameters<typeof readProduct>[1] = peer) => { const r = await readProduct("cape", p); return "notRead" in r ? r.notRead : "read"; };
  afterEach(() => vi.unstubAllGlobals());

  it("not installed, not connected, too old, or no answer: never an empty list", async () => {
    expect(await why({ origin: undefined, secret: null })).toBe("not_installed");
    expect(await why({ ...peer, secret: null })).toBe("not_connected");
    answering(() => door({ error: "not_configured" }, 404));
    expect(await why()).toBe("not_connected");
    answering(() => new Response("<html>", { status: 404 }));
    expect(await why()).toBe("too_old");
    answering(() => new Response(null, { status: 307, headers: { location: "/signin" } }));
    expect(await why()).toBe("too_old");
    answering(() => door({ v: 1, app: "fennec", entries: [], total: 0, unlisted: [] }));
    expect(await why()).toBe("no_answer");
    answering(() => { throw new TypeError("fetch failed"); });
    expect(await why()).toBe("no_answer");
    answering(() => door({ v: 1, app: "cape", entries: [], total: 0, unlisted: [] }));
    expect(await why()).toBe("read");
  });
});
