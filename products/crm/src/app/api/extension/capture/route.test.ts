import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Every answer the LinkedIn panel can get from this route carries CORS headers.
 *
 * The panel reaches a CRM through CORS alone: its manifest grants no host
 * permission for any CRM. It used to name crm.codefox.ai, which is how one
 * company's server came to be every other organisation's default address. An
 * answer without `Access-Control-Allow-Origin` is one the panel cannot read, so
 * a failure the server knows the reason for reaches the rep as "couldn't reach
 * the CRM" — which is what Next's own 500 did while the route rethrew.
 */

const authenticateApiKey = vi.fn();
const captureFromLinkedin = vi.fn();
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/mcp-keys/service", () => ({
  authenticateApiKey: (...args: unknown[]) => authenticateApiKey(...args),
}));
vi.mock("@/modules/mcp-directives/service", () => ({
  readDirectiveState: async () => ({
    keyDisabled: false,
    identityDisabled: false,
    toolDisabled: false,
    toolCallLimit: null,
    toolCallsToday: 0,
  }),
  enqueueMcpCall: async () => undefined,
}));
vi.mock("@/modules/integrations/lusha/capture", () => ({
  captureFromLinkedin: (...args: unknown[]) => captureFromLinkedin(...args),
}));
vi.mock("@/modules/integrations/lusha/company-capture", () => ({
  captureCompanyFromLinkedin: async () => ({ ok: true }),
}));

import { OPTIONS, POST } from "./route";

const capture = (key: string) =>
  POST(
    new NextRequest("http://localhost/api/extension/capture", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.linkedin.com/in/someone" }),
    }),
  );

describe("/api/extension/capture answers CORS on every path", () => {
  beforeEach(() => {
    authenticateApiKey.mockReset().mockResolvedValue({ userId: "u1", keyId: "k1" });
    captureFromLinkedin.mockReset().mockResolvedValue({ ok: true, leadId: "ld_1" });
  });

  it("lets the preflight through with the bearer header", () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("refuses a live key whose owner lost access, with the creator gate's code and words", async () => {
    authenticateApiKey.mockResolvedValueOnce({ refused: "creator_off" });
    const res = await capture("fmk_good");
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as { ok: boolean; error: string; code: string; detail: string };
    expect(body).toMatchObject({ ok: false, error: "unauthorized", code: "creator_off" });
    expect(body.detail).toContain("no longer has access to Fennec");
    expect(captureFromLinkedin).not.toHaveBeenCalled();
  });

  it("on a capture, a rejected key, a key lookup that throws, and a capture that throws", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const ok = await capture("fmk_good");
    authenticateApiKey.mockResolvedValueOnce(null);
    const rejected = await capture("fmk_revoked");
    authenticateApiKey.mockRejectedValueOnce(new Error("db down"));
    const lookupFailed = await capture("fmk_good");
    captureFromLinkedin.mockRejectedValueOnce(new Error("provider exploded"));
    const failed = await capture("fmk_good");

    expect([ok, rejected, lookupFailed, failed].map((r) => r.status)).toEqual([200, 401, 500, 500]);
    for (const res of [ok, rejected, lookupFailed, failed]) {
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    }
    expect(await lookupFailed.json()).toEqual({ ok: false, error: "capture_failed" });
    expect(await failed.json()).toEqual({ ok: false, error: "capture_failed" });
    // Answering the 500s must not swallow the errors the rethrow used to log.
    expect(logged).toHaveBeenCalledWith("[extension-capture] key lookup failed:", expect.any(Error));
    expect(logged).toHaveBeenCalledWith("[extension-capture] capture failed:", expect.any(Error));
    logged.mockRestore();
  });
});

it("forwards the captured photo and its provider to the same authenticated capture service", async () => {
  authenticateApiKey.mockResolvedValue({ userId: "u1", keyId: "k1" });
  captureFromLinkedin.mockResolvedValue({ ok: true, contactId: "c1" });
  await POST(new NextRequest("http://localhost/api/extension/capture", {
    method: "POST", headers: { authorization: "Bearer fmk_test", "content-type": "application/json" },
    body: JSON.stringify({ url: "https://linkedin.com/in/jane", photoUrl: "https://cdn.example.com/jane.jpg", photoSource: "apollo" }),
  }));
  expect(captureFromLinkedin).toHaveBeenLastCalledWith(expect.objectContaining({ photoUrl: "https://cdn.example.com/jane.jpg", photoSource: "apollo", actorUserId: "u1" }));
});
