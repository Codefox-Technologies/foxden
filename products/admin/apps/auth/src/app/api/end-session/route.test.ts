import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/api/end-session`, the suite sign-out address (amendment S3), with the browser, the session and the
 * client registry stubbed. What it pins: the return address is checked before anything else and refused
 * here, never redirected to; a hint naming this browser, or a suite id of the person signed in here, ends
 * everything at once, even after Admin's own session has expired; another suite id ends only its own
 * products; anything else with a live session asks first; and the page is told whether every product was
 * reached.
 */

const ORIGIN = "https://admin.example.com";
const PRODUCT = "https://sign.example.com";
const state = vi.hoisted(() => ({
  browser: "sid_this_browser" as string | null,
  identity: { identityId: "idn_alice" } as { identityId: string } | null,
  sids: {} as Record<string, string>,
  endedBrowser: [] as Array<string | null | undefined>,
  endedSids: [] as string[],
}));

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.com" }) }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/oidc/clients", () => ({
  ensureEstateClients: async () => undefined,
  findClient: async (_db: unknown, id: string) =>
    id === "corsac" ? { id, app: "corsac", redirectUris: ["https://sign.example.com/api/auth/codefox/callback"] } : null,
}));
vi.mock("@/lib/session", () => ({
  currentBrowserSid: async () => state.browser,
  getCurrentIdentity: async () => state.identity,
  endSuiteInBrowser: async (also?: string | null) => {
    state.endedBrowser.push(also);
  },
}));
vi.mock("@/modules/oidc/logout", async (actual) => ({
  ...(await actual<typeof import("@/modules/oidc/logout")>()),
  identityForSid: async (_db: unknown, sid: string) => state.sids[sid] ?? null,
  signOutSid: async (_db: unknown, sid: string) => {
    state.endedSids.push(sid);
    return [];
  },
}));

const route = await import("./route");

const back = `${PRODUCT}/login?signed_out=all`;
const get = (params: Record<string, string>) =>
  route.GET(new Request(`${ORIGIN}/api/end-session?${new URLSearchParams(params)}`));
const post = (params: Record<string, string>, origin: string | null = ORIGIN) =>
  route.POST(
    new Request(`${ORIGIN}/api/end-session`, {
      method: "POST",
      headers: origin ? { origin } : {},
      body: new URLSearchParams(params),
    }),
  );
const ask = (hint: string) => get({ client_id: "corsac", post_logout_redirect_uri: back, logout_hint: hint });
const word = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("signed_out");

beforeEach(() => {
  state.browser = "sid_this_browser";
  state.identity = { identityId: "idn_alice" };
  state.sids = { sid_this_browser: "idn_alice", sid_alice_older: "idn_alice", sid_mallory: "idn_mallory" };
  state.endedBrowser = [];
  state.endedSids = [];
});

describe("GET /api/end-session", () => {
  it("ends everything this browser holds at once when the hint is this browser's", async () => {
    const res = await ask("sid_this_browser");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(back);
    expect(state.endedBrowser).toEqual(["sid_this_browser"]);
  });

  it("still does after Admin's own session expired: yesterday's sign-ins are reached (the 12-hour gap)", async () => {
    state.identity = null;
    const res = await ask("sid_this_browser");
    expect(word(res)).toBe("all");
    expect(state.endedBrowser).toEqual(["sid_this_browser"]);
  });

  it("ends everything at once for an older suite id of the person signed in here (their cookie changed)", async () => {
    const res = await ask("sid_alice_older");
    expect(word(res)).toBe("all");
    expect(state.endedBrowser).toEqual(["sid_alice_older"]);
  });

  it("someone else's suite id ends only that id's products, and asks before ending this browser (forged link)", async () => {
    const res = await ask("sid_mallory");
    expect(state.endedSids).toEqual(["sid_mallory"]);
    expect(state.endedBrowser).toEqual([]);
    const location = new URL(res.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/signout`);
    expect(location.searchParams.has("logout_hint")).toBe(false);
  });

  it("asks first for no hint, or one Admin never issued", async () => {
    for (const hint of ["", "sid_made_up"]) {
      const res = await ask(hint);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/signout");
    }
    expect(state.endedBrowser).toEqual([]);
    expect(state.endedSids).toEqual([]);
  });

  it("with nothing it can end, sends the product back saying only its own session ended", async () => {
    state.identity = null;
    state.browser = null;
    const res = await ask("sid_made_up");
    expect(res.headers.get("location")).toBe(`${PRODUCT}/login?signed_out=1`);
    expect(state.endedBrowser).toEqual([]);
  });

  it("refuses an unknown client or a foreign return address here, never redirecting (open redirect)", async () => {
    expect((await get({ client_id: "nope", post_logout_redirect_uri: back, logout_hint: "sid_this_browser" })).status).toBe(400);
    const foreign = await get({
      client_id: "corsac",
      post_logout_redirect_uri: "https://evil.example/login",
      logout_hint: "sid_this_browser",
    });
    expect(foreign.status).toBe(400);
    expect(foreign.headers.get("location")).toBeNull();
    expect(state.endedBrowser).toEqual([]);
  });
});

describe("POST /api/end-session (the confirm button)", () => {
  it("ends everything this browser holds and goes back", async () => {
    const res = await post({ client_id: "corsac", post_logout_redirect_uri: back });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(back);
    expect(state.endedBrowser).toEqual([undefined]);
  });

  it("refuses another origin, or none (a cross-site form)", async () => {
    expect((await post({ client_id: "corsac", post_logout_redirect_uri: back }, "https://evil.example")).status).toBe(403);
    expect((await post({ client_id: "corsac", post_logout_redirect_uri: back }, null)).status).toBe(403);
    expect(state.endedBrowser).toEqual([]);
  });

  it("checks the return address again", async () => {
    expect((await post({ client_id: "corsac", post_logout_redirect_uri: "https://evil.example/" })).status).toBe(400);
    expect(state.endedBrowser).toEqual([]);
  });
});
