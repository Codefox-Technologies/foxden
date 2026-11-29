import { describe, expect, it } from "vitest";
import { deliveredToFennec, fennecResponseHref } from "./fennec-link";

describe("fennecResponseHref", () => {
  it("builds the find page on Fennec's origin", () => {
    expect(fennecResponseHref("https://fennec.example.com", "rsp_1")).toBe("https://fennec.example.com/from/pampas/responses/rsp_1");
  });
  it("is null without an origin", () => {
    expect(fennecResponseHref(null, "rsp_1")).toBeNull();
  });
  it("is null for an id the path function refuses", () => {
    expect(fennecResponseHref("https://fennec.example.com", "../x")).toBeNull();
    expect(fennecResponseHref("https://fennec.example.com", "")).toBeNull();
  });
});

describe("deliveredToFennec", () => {
  const d = (destinationType: string, event: string, status: string) => ({ destinationType, event, status });
  it("needs a delivered submit to a Fennec destination", () => {
    expect(deliveredToFennec([d("fennec", "response.submitted", "delivered")])).toBe(true);
    expect(deliveredToFennec([d("fennec", "response.submitted", "dead")])).toBe(false);
    expect(deliveredToFennec([d("fennec", "response.deleted", "delivered")])).toBe(false);
    expect(deliveredToFennec([d("webhook", "response.submitted", "delivered")])).toBe(false);
    expect(deliveredToFennec([])).toBe(false);
  });
});
