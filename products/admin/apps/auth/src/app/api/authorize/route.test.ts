import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/api/authorize` and amendment S4 (step-up), with the session, the client registry and issuance stubbed.
 * What it pins: a product that asks for neither `prompt` nor `max_age` is served as before, with the person's
 * sign-in time on the code; `prompt=login` or an exceeded `max_age` sends a person Admin already knows through
 * a sign-in again (`reauth=1`) and resumes a request without those two, so it cannot loop; a malformed
 * `max_age` is refused to the product, never served without the bound it asked for.
 */

const ORIGIN = "https://admin.example.com";
const CALLBACK = "https://forms.example.com/api/auth/codefox/callback";
const SIGNED_IN_AT = new Date(Date.now() - 3600_000);
const state = vi.hoisted(() => ({
  identity: null as { identityId: string; authTime: Date } | null,
  minted: [] as Array<{ authTime?: Date | null }>,
  doors: { google: true, entra: false, email: false },
}));

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.com" }) }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/oidc/clients", () => ({
  ensureEstateClients: async () => undefined,
  findClient: async (_db: unknown, id: string) => (id === "pampas" ? { id, app: "pampas", redirectUris: [CALLBACK] } : null),
}));
vi.mock("@/lib/session", () => ({
  getCurrentIdentity: async () => state.identity,
  ensureBrowserSid: async () => "sid_browser",
}));
vi.mock("@/modules/oidc/issuance", () => ({
  assertIssuanceFloor: async () => ({ ok: true }),
  mintAuthCode: async (_db: unknown, input: { authTime?: Date | null }) => (state.minted.push(input), "code_1"),
}));
vi.mock("@/modules/signin/doors", () => ({ signInDoors: async () => state.doors }));

const route = await import("./route");

const authorize = (extra: Record<string, string> = {}) =>
  route.GET(
    new Request(
      `${ORIGIN}/api/authorize?${new URLSearchParams({
        client_id: "pampas",
        redirect_uri: CALLBACK,
        state: "st",
        code_challenge: "a".repeat(43),
        code_challenge_method: "S256",
        ...extra,
      })}`,
    ),
  );
const location = (res: Response) => new URL(res.headers.get("location")!);

beforeEach(() => {
  state.identity = { identityId: "idn_alice", authTime: SIGNED_IN_AT };
  state.minted = [];
  state.doors = { google: true, entra: false, email: false };
});

describe("a product that asks for no step-up", () => {
  it("gets a code at once, which carries when the person last signed in", async () => {
    const to = location(await authorize());
    expect(to.searchParams.get("code")).toBe("code_1");
    expect(state.minted[0]?.authTime).toEqual(SIGNED_IN_AT);
  });
});

describe("a product asking for a fresh sign-in", () => {
  it("prompt=login sends a signed-in person to sign in again, and resumes without prompt or max_age", async () => {
    const to = location(await authorize({ prompt: "login", max_age: "0" }));
    expect(`${to.origin}${to.pathname}`).toBe(`${ORIGIN}/api/auth/google/start`);
    expect(to.searchParams.get("reauth")).toBe("1");
    const next = new URL(to.searchParams.get("next")!, ORIGIN);
    expect(next.pathname).toBe("/api/authorize");
    expect(next.searchParams.has("prompt")).toBe(false);
    expect(next.searchParams.has("max_age")).toBe(false);
    expect(next.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(state.minted).toEqual([]);
  });

  it("with several doors, the sign-in page is told it is a re-authentication", async () => {
    state.doors = { google: true, entra: true, email: true };
    const to = location(await authorize({ prompt: "login" }));
    expect(to.pathname).toBe("/signin");
    expect(to.searchParams.get("reauth")).toBe("1");
  });

  it("max_age within the last sign-in serves at once; beyond it, signs in again", async () => {
    expect(location(await authorize({ max_age: "7200" })).searchParams.get("code")).toBe("code_1");
    expect(location(await authorize({ max_age: "60" })).searchParams.get("reauth")).toBe("1");
  });

  it("a person not signed in at all signs in as always (no reauth flag), and the request still cannot loop", async () => {
    state.identity = null;
    const to = location(await authorize({ prompt: "login" }));
    expect(to.searchParams.has("reauth")).toBe(false);
    expect(new URL(to.searchParams.get("next")!, ORIGIN).searchParams.has("prompt")).toBe(false);
  });

  it("refuses a malformed max_age to the product's registered callback, with its state", async () => {
    const to = location(await authorize({ max_age: "-5" }));
    expect(`${to.origin}${to.pathname}`).toBe(CALLBACK);
    expect(to.searchParams.get("error")).toBe("invalid_request");
    expect(to.searchParams.get("state")).toBe("st");
    expect(state.minted).toEqual([]);
  });
});
