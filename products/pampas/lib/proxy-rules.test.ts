import { describe, expect, it } from "vitest";
import { routeDecision, shouldNoIndex } from "./proxy-rules";

const BASE_HOST = "admin.example.com";
const FORMS_HOST = "forms.example.com";

describe("routeDecision", () => {
  it("rejects an unknown host", () => {
    expect(routeDecision("unknown.example.com", "/forms", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "421",
    });
  });

  it("answers the health probe on any host — loopback, service name, or no Host at all", () => {
    for (const host of ["127.0.0.1:3410", "app:3410", null]) {
      expect(routeDecision(host, "/api/healthz", BASE_HOST, FORMS_HOST)).toEqual({ kind: "pass", surface: "operator" });
    }
  });

  it("still rejects an unknown host on a path that only starts like the health probe", () => {
    expect(routeDecision("127.0.0.1:3410", "/api/healthz/extra", BASE_HOST, FORMS_HOST)).toEqual({ kind: "421" });
  });

  it("answers the gateway's MCP endpoint on any host, and nothing below it", () => {
    for (const host of ["pampas:3000", "127.0.0.1:3410", null]) {
      expect(routeDecision(host, "/api/mcp", BASE_HOST, FORMS_HOST)).toEqual({ kind: "pass", surface: "operator" });
    }
    expect(routeDecision("pampas:3000", "/api/mcp/extra", BASE_HOST, FORMS_HOST)).toEqual({ kind: "421" });
  });

  it.each(["/f/contact", "/r/resume-token", "/e/respondent-token", "/rights/tok", "/stop/tok"])(
    "redirects respondent path %s from the base host to the forms host",
    (pathname) => {
      expect(routeDecision(BASE_HOST, pathname, BASE_HOST, FORMS_HOST)).toEqual({
        kind: "redirect",
        to: "forms",
      });
    },
  );

  it("passes respondent paths on the forms host", () => {
    expect(routeDecision(FORMS_HOST, "/f/contact", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
  });

  it("routes /rights to the respondent surface (hosted-page CSP + no-referrer cover it)", () => {
    expect(routeDecision(FORMS_HOST, "/rights/x", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
    expect(routeDecision(FORMS_HOST, "/rights", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
  });

  it("routes /stop to the respondent surface (hosted stop page)", () => {
    expect(routeDecision(FORMS_HOST, "/stop/x", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
    expect(routeDecision(FORMS_HOST, "/stop", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
  });

  it("redirects operator paths from the forms host to the base host", () => {
    expect(routeDecision(FORMS_HOST, "/forms/frm_123/build", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "redirect",
      to: "base",
    });
  });

  it("passes operator paths on the base host", () => {
    expect(routeDecision(BASE_HOST, "/forms/frm_123/build", BASE_HOST, FORMS_HOST)).toEqual({
      kind: "pass",
      surface: "operator",
    });
  });

  it.each([BASE_HOST, FORMS_HOST])(
    "passes the public API on known host %s without redirecting",
    (host) => {
      expect(routeDecision(host, "/api/public/forms/contact", BASE_HOST, FORMS_HOST)).toEqual({
        kind: "pass",
        surface: "respondent",
      });
    },
  );

  it("short-circuits host segregation when the configured hosts are equal", () => {
    expect(routeDecision(BASE_HOST, "/f/contact", BASE_HOST, BASE_HOST)).toEqual({
      kind: "pass",
      surface: "respondent",
    });
    expect(routeDecision(BASE_HOST, "/forms/frm_123/build", BASE_HOST, BASE_HOST)).toEqual({
      kind: "pass",
      surface: "operator",
    });
  });

  it("still rejects an unknown host when the configured hosts are equal", () => {
    expect(routeDecision("unknown.example.com", "/f/contact", BASE_HOST, BASE_HOST)).toEqual({
      kind: "421",
    });
  });
});

describe("shouldNoIndex", () => {
  it.each(["/r/token", "/e/token", "/rights/token", "/stop/token"])(
    "marks token surface %s for robots refusal",
    (pathname) => expect(shouldNoIndex(pathname)).toBe(true),
  );

  it.each(["/f/contact", "/api/public/forms/contact", "/forms"])(
    "does not mark non-token surface %s",
    (pathname) => expect(shouldNoIndex(pathname)).toBe(false),
  );
});
