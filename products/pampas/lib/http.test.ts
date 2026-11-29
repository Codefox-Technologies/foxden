import { describe, expect, it } from "vitest";
import { clientIp } from "./http";

function req(contentType: string | null, body: string): Request {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers["content-type"] = contentType;
  return new Request("https://x/y", { method: "POST", headers, body });
}

describe("clientIp", () => {
  it("falls back to local with no header", () => {
    expect(clientIp(req("application/json", "{}"))).toBe("local");
  });
  it("takes the last hop of a comma-separated list, trimmed", () => {
    const r = new Request("https://x/y", { headers: { "x-forwarded-for": "203.0.113.1, 10.0.0.5 , 10.0.0.9" } });
    expect(clientIp(r)).toBe("10.0.0.9");
  });
  it("uses the single value when there is only one hop", () => {
    const r = new Request("https://x/y", { headers: { "x-forwarded-for": "203.0.113.1" } });
    expect(clientIp(r)).toBe("203.0.113.1");
  });
});
