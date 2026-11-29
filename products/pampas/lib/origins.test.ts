import { describe, expect, it, beforeAll } from "vitest";
import { checkOrigin } from "./origins";
beforeAll(() => { process.env.DATABASE_URL = "postgres://x:y@localhost/z"; process.env.APP_SECRET = "0123456789abcdef0123456789abcdef"; process.env.BASE_URL = "https://forms.example"; process.env.FORMS_ORIGIN = "https://go.example"; process.env.ORG_NAME = "T"; process.env.EMAIL_BACKEND = "none"; });
const req = (h: Record<string, string>) => new Request("https://go.example/api/public/x", { method: "POST", headers: h });
describe("checkOrigin", () => {
  it("accepts BASE_URL, FORMS_ORIGIN, and the form's allowed list", () => {
    expect(checkOrigin(req({ origin: "https://forms.example" }), []).ok).toBe(true);
    expect(checkOrigin(req({ origin: "https://go.example" }), []).ok).toBe(true);
    expect(checkOrigin(req({ origin: "https://codefox.ai" }), ["https://codefox.ai"]).ok).toBe(true);
  });
  it("rejects a foreign origin and a missing origin, accepts same-origin fetch metadata", () => {
    expect(checkOrigin(req({ origin: "https://evil.example" }), ["https://codefox.ai"])).toEqual({ ok: false, code: "origin_not_allowed" });
    expect(checkOrigin(req({}), []).ok).toBe(false);
    expect(checkOrigin(req({ "sec-fetch-site": "same-origin" }), []).ok).toBe(true);
  });
  it("matches exact origins only — no patterns, no trailing paths", () => {
    expect(checkOrigin(req({ origin: "https://codefox.ai.evil" }), ["https://codefox.ai"]).ok).toBe(false);
  });
});
