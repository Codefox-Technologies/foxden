import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The consent decision's gate. Every consent is for the `foxden` gateway
 * (the console's own `/api/mcp` was retired), whose gate is any
 * live app grant, and a hand-posted form that fails it gets no code, whatever
 * scope it claims.
 */

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const STRANGER = "https://evil.example/cb";

class Redirect extends Error {
  constructor(readonly to: string) {
    super(to);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/config/env", () => ({ env: () => ({}) }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({
  getCurrentIdentity: async () => ({ identityId: "idn_member", email: "member@acme.test" }),
}));
const issueAuthCode = vi.fn();
vi.mock("@/modules/mcp-oauth/instance", () => ({
  mcpOAuth: {
    getClient: async (id: string) => ({
      clientId: id,
      clientName: "Claude",
      redirectUris: [id === "c2" ? STRANGER : CALLBACK],
    }),
    issueAuthCode: (...args: unknown[]) => issueAuthCode(...args),
  },
}));
const maySuiteConnect = vi.fn();
vi.mock("@/modules/mcp-keys/service", () => ({ maySuiteConnect: (...a: unknown[]) => maySuiteConnect(...a) }));

const { decideAuthorization } = await import("./actions");

function form(scope: string, decision = "allow"): FormData {
  const f = new FormData();
  f.set("client_id", "c1");
  f.set("redirect_uri", CALLBACK);
  f.set("code_challenge", "c".repeat(43));
  f.set("scope", scope);
  f.set("state", "st");
  f.set("decision", decision);
  return f;
}

async function decide(f: FormData): Promise<string> {
  try {
    await decideAuthorization(f);
  } catch (e) {
    if (e instanceof Redirect) return e.to;
    throw e;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  issueAuthCode.mockReset().mockResolvedValue("mcpac_code");
  maySuiteConnect.mockReset();
});

describe("decideAuthorization, unfamiliar callback", () => {
  function strangerForm(confirm?: string): FormData {
    const f = form("suite");
    f.set("client_id", "c2");
    f.set("redirect_uri", STRANGER);
    if (confirm) f.set("confirm_redirect", confirm);
    return f;
  }

  it("issues nothing without the confirmation, and sends the code with it", async () => {
    maySuiteConnect.mockResolvedValue(true);
    expect((await decide(strangerForm())).startsWith("/oauth/authorize?")).toBe(true);
    expect(issueAuthCode).not.toHaveBeenCalled();
    const to = await decide(strangerForm("evil.example"));
    expect(to.startsWith(`${STRANGER}?code=mcpac_code`)).toBe(true);
  });
});

describe("decideAuthorization", () => {
  it("issues a suite code to somebody with a live app grant", async () => {
    maySuiteConnect.mockResolvedValue(true);
    const to = await decide(form("suite"));
    expect(to.startsWith(`${CALLBACK}?code=mcpac_code`)).toBe(true);
    expect(issueAuthCode).toHaveBeenCalledWith(expect.objectContaining({ userId: "idn_member", scope: "suite" }));
  });

  it("refuses a suite code to somebody with no live app grant", async () => {
    maySuiteConnect.mockResolvedValue(false);
    const to = await decide(form("suite"));
    expect(to.startsWith("/oauth/authorize?")).toBe(true);
    expect(issueAuthCode).not.toHaveBeenCalled();
  });

  it("records a suite code for a form that asks for the retired console scope, or none", async () => {
    maySuiteConnect.mockResolvedValue(true);
    for (const scope of ["mcp", ""]) {
      issueAuthCode.mockClear();
      await decide(form(scope));
      expect(issueAuthCode).toHaveBeenCalledWith(expect.objectContaining({ scope: "suite" }));
    }
  });

  it("holds a hand-posted console-scope form to the gateway's gate", async () => {
    maySuiteConnect.mockResolvedValue(false);
    const to = await decide(form("mcp"));
    expect(to.startsWith("/oauth/authorize?")).toBe(true);
    expect(to).toContain("scope=suite");
    expect(issueAuthCode).not.toHaveBeenCalled();
  });

  it("sends a denial back with access_denied and issues nothing", async () => {
    const to = await decide(form("suite", "deny"));
    expect(to).toBe(`${CALLBACK}?error=access_denied&state=st`);
    expect(issueAuthCode).not.toHaveBeenCalled();
  });
});
