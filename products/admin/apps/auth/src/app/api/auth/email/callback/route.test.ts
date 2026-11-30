import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A mailed link redeemed by a person with no level in Admin (launch test): the mailbox is proven, so
 * they keep the session a product's sign-in would give them and the refusal page can name them. Every other refusal
 * leaves no session behind.
 */

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ emailSignInConfig: () => ({ origin: "https://admin.example" }) }));
vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => `https://admin.example${path}` }));
vi.mock("@/lib/signin-next", () => ({ isIdentitySignInNext: (next: string | null) => next === "/profile/access" }));
const setSessionCookie = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/session", () => ({ setSessionCookie: (...args: unknown[]) => setSessionCookie(...args) }));
const createSession = vi.fn(async (..._args: unknown[]) => "session-token");
vi.mock("@/modules/sessions/service", () => ({ createSession: (...args: unknown[]) => createSession(...args) }));
const consumeSignInLink = vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown>> => ({ ok: false }));
vi.mock("@/modules/signin/email", () => ({ consumeSignInLink: (...args: unknown[]) => consumeSignInLink(...args) }));

const { GET } = await import("./route");

const open = (query = "token=0123456789abcdef") =>
  GET(new Request(`https://admin.example/api/auth/email/callback?${query}`));

beforeEach(() => {
  setSessionCookie.mockClear();
  createSession.mockClear();
});

describe("GET /api/auth/email/callback", () => {
  it("keeps the session of a proven mailbox with no level in Admin, and shows the refusal", async () => {
    consumeSignInLink.mockResolvedValueOnce({ ok: false, refusal: "no_console_access", detail: "", identity: { id: "idn_lee" } });
    const response = await open();
    expect(response.headers.get("location")).toBe("https://admin.example/signin?refused=no_console_access");
    expect(createSession).toHaveBeenCalledWith({}, "idn_lee", expect.anything());
    expect(setSessionCookie).toHaveBeenCalledWith("session-token");
  });

  it("attack: a used, expired or suspended link leaves no session behind", async () => {
    for (const refusal of ["email_link_invalid", "identity_suspended", "org_not_active"]) {
      consumeSignInLink.mockResolvedValueOnce({ ok: false, refusal, detail: "" });
      const response = await open();
      expect(response.headers.get("location")).toBe(`https://admin.example/signin?refused=${refusal}`);
    }
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("signs a person in and resumes where they were going", async () => {
    consumeSignInLink.mockResolvedValueOnce({ ok: true, identity: { id: "idn_sam" } });
    const response = await open("token=0123456789abcdef&next=%2Fprofile%2Faccess");
    expect(response.headers.get("location")).toBe("https://admin.example/profile/access");
    expect(setSessionCookie).toHaveBeenCalledOnce();
  });
});
