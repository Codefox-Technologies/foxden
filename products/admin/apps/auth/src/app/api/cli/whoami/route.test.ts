import { beforeEach, describe, expect, it, vi } from "vitest";

const validateCliToken = vi.fn();
vi.mock("@/modules/device/service", () => ({
  validateCliToken: (_db: unknown, token: string) => validateCliToken(token),
}));
vi.mock("@/db/client", () => ({ db: {} }));

const { GET, bearer } = await import("./route");

function get(headers: Record<string, string> = {}): Promise<Response> {
  return GET(new Request("https://admin.example.com/api/cli/whoami", { headers }));
}

beforeEach(() => validateCliToken.mockReset());

describe("GET /api/cli/whoami", () => {
  it("answers with the identity behind a live token", async () => {
    validateCliToken.mockResolvedValue({
      identityId: "idn_1",
      email: "ty@codefox.ai",
      name: "Ty",
      orgId: "org_codefox",
    });
    const res = await get({ authorization: "Bearer tok" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      identity: { id: "idn_1", email: "ty@codefox.ai", name: "Ty" },
      org: { id: "org_codefox" },
    });
    expect(validateCliToken).toHaveBeenCalledWith("tok");
  });

  it("401s a revoked or suspended token — the liveness check, not just a lookup", async () => {
    validateCliToken.mockResolvedValue(null);
    expect((await get({ authorization: "Bearer tok" })).status).toBe(401);
  });

  it("401s with no header, and never reads a token from anywhere else", async () => {
    expect((await get()).status).toBe(401);
    expect(validateCliToken).not.toHaveBeenCalled();
  });
});

describe("bearer", () => {
  it("accepts the scheme case-insensitively", () => {
    const req = (v: string) => new Request("https://x.test", { headers: { authorization: v } });
    expect(bearer(req("Bearer abc"))).toBe("abc");
    expect(bearer(req("bearer abc"))).toBe("abc");
  });

  it("refuses other schemes and empty values", () => {
    const req = (v: string) => new Request("https://x.test", { headers: { authorization: v } });
    expect(bearer(req("Basic abc"))).toBeNull();
    expect(bearer(req("Bearer "))).toBeNull();
    expect(bearer(req("abc"))).toBeNull();
  });
});
