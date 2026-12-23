import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedCsp } from "../proxy";
import { checkOrigin } from "./origins";
import { routeDecision } from "./proxy-rules";

// proxy.ts reads BASE_URL as it loads, and Vite's own BASE_URL ("/") is no address.
vi.hoisted(() => { process.env.BASE_URL = "https://forms.acme.com"; });
vi.mock("@/lib/config/env", () => ({ env: () => ({ BASE_URL: "https://forms.acme.com", FORMS_ORIGIN: "https://forms.acme.com" }) }));
vi.mock("@/lib/head-html/service", () => ({ cspExtras: () => ({ script: "", connect: "", img: "" }), headPolicyForKey: async () => null }));
vi.mock("@/lib/anti-spam/captcha-keys", () => ({ captchaKeys: async () => null }));

const NEW = "forms.acme.com";
const SHARED = "forms.acme.foxden.test";

describe("a hosted Foxden moved to the customer's own domain", () => {
  it("answers the shared address's /api/, so a form embedded before the move still submits", () => {
    expect(routeDecision(SHARED, "/api/public/uploads", NEW, NEW, SHARED)).toEqual({ kind: "pass", surface: "respondent" });
    expect(routeDecision(SHARED, "/api/forms", NEW, NEW, SHARED)).toEqual({ kind: "pass", surface: "operator" });
  });

  it("but no page there (tenant.sh redirects those), and no host it was not given", () => {
    expect(routeDecision(SHARED, "/f/contact", NEW, NEW, SHARED)).toEqual({ kind: "421" });
    expect(routeDecision(SHARED, "/api/public/uploads", NEW, NEW)).toEqual({ kind: "421" });
    expect(routeDecision("forms.globex.foxden.test", "/api/public/uploads", NEW, NEW, SHARED)).toEqual({ kind: "421" });
  });
});

describe("a form's allowed origins naming Fennec's shared address (the partner portal's Upload a lead)", () => {
  const saved = ["https://crm.acme.foxden.test"];
  const from = (origin: string) => new Request("https://forms.acme.com/api/public/forms/partner-lead", { headers: { origin } });
  beforeEach(() => vi.stubEnv("CODEFOX_APEX", "acme.foxden.test"));
  afterEach(() => vi.unstubAllEnvs());

  it("admits Fennec at its own origin once the Foxden has moved, to call the form and to frame it", () => {
    vi.stubEnv("FENNEC_ORIGIN", "https://crm.acme.com");
    expect(checkOrigin(from("https://crm.acme.com"), saved)).toEqual({ ok: true, origin: "https://crm.acme.com" });
    expect(hostedCsp("n", undefined, undefined, saved)).toContain("frame-ancestors https://crm.acme.foxden.test https://crm.acme.com;");
  });

  it("and nobody new before the move, or for a list that does not name Fennec", () => {
    expect(checkOrigin(from("https://crm.acme.com"), saved)).toEqual({ ok: false, code: "origin_not_allowed" });
    vi.stubEnv("FENNEC_ORIGIN", "https://crm.acme.com");
    expect(checkOrigin(from("https://crm.acme.com"), ["https://www.acme.com"])).toEqual({ ok: false, code: "origin_not_allowed" });
  });
});
