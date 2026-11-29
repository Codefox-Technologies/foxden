import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.com" }) }));
const { sameOrigin } = await import("./http");

/** The bell's writes: the suite's same-origin rule on its strict policy, so a forged cross-site write is refused. */
function req(headers: Record<string, string>): Request {
  return new Request("https://admin.example.com/api/notifications/read", { method: "POST", headers });
}

describe("the bell's same-origin check", () => {
  it("accepts this console's own Origin", () => {
    expect(sameOrigin(req({ origin: "https://admin.example.com" }))).toBe(true);
  });

  it("refuses another site's Origin", () => {
    expect(sameOrigin(req({ origin: "https://evil.example" }))).toBe(false);
  });

  it("with no Origin, accepts only what Fetch Metadata says is same-origin", () => {
    expect(sameOrigin(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(sameOrigin(req({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(sameOrigin(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(sameOrigin(req({}))).toBe(false);
  });

  it("refuses an opaque origin a sandboxed frame sends", () => {
    expect(sameOrigin(req({ origin: "null", "sec-fetch-site": "cross-site" }))).toBe(false);
  });
});
