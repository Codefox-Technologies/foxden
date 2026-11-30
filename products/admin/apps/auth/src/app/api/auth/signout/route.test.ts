import { describe, expect, it, vi } from "vitest";

/**
 * An invitation's page signs somebody else out to continue as the invited address (launch test), so
 * the sign-out takes a `next`. It is a same-origin path or nothing: a sign-out is an unauthenticated POST, and an
 * open redirect behind it would hand any page a Foxden-branded bounce to anywhere.
 */

vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => `https://admin.example${path}` }));
const endSuiteInBrowser = vi.fn(async () => {});
vi.mock("@/lib/session", () => ({ endSuiteInBrowser: () => endSuiteInBrowser() }));

const { POST } = await import("./route");

const signOut = (next?: string) => {
  const body = new FormData();
  if (next !== undefined) body.set("next", next);
  return POST(new Request("https://admin.example/api/auth/signout", { method: "POST", body }));
};

describe("POST /api/auth/signout", () => {
  it("lands on the sign-in page by default, with a 303 so the browser follows with a GET", async () => {
    const response = await signOut();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://admin.example/signin?signed_out=1");
    expect(endSuiteInBrowser).toHaveBeenCalled();
  });

  it("goes on to the invitation that asked for it", async () => {
    const response = await signOut("/invite/abc_DEF-123");
    expect(response.headers.get("location")).toBe("https://admin.example/invite/abc_DEF-123");
  });

  it("attack: an off-origin next is dropped, never followed", async () => {
    for (const next of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)"]) {
      const response = await signOut(next);
      expect(response.headers.get("location")).toBe("https://admin.example/signin?signed_out=1");
    }
  });
});
