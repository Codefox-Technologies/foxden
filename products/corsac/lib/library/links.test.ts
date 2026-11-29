import { describe, expect, it } from "vitest";
import { libraryPageHref, sourceRecordHref } from "./links";

describe("libraryPageHref", () => {
  it("builds the page address from the configured origin", () => {
    expect(libraryPageHref("pg_abc123", { LIBRARY_ORIGIN: "https://library.example.com/" })).toBe("https://library.example.com/p/pg_abc123");
  });
  it("falls back to the apex subdomain", () => {
    expect(libraryPageHref("pg_1", { CODEFOX_APEX: "example.com" })).toBe("https://library.example.com/p/pg_1");
  });
  it("is null without a page id or an origin", () => {
    expect(libraryPageHref(null, { LIBRARY_ORIGIN: "https://l.example.com" })).toBeNull();
    expect(libraryPageHref("", { LIBRARY_ORIGIN: "https://l.example.com" })).toBeNull();
    expect(libraryPageHref("pg_1", {})).toBeNull();
  });
  it("refuses a non-http origin and an id that is not a plain id", () => {
    expect(libraryPageHref("pg_1", { LIBRARY_ORIGIN: "javascript:alert(1)" })).toBeNull();
    expect(libraryPageHref("../x?y=1", { LIBRARY_ORIGIN: "https://l.example.com" })).toBeNull();
  });
});

describe("sourceRecordHref", () => {
  const deal = { app: "fennec", kind: "deal", id: "dl_1" };
  it("links a Fennec deal on the configured origin", () => {
    expect(sourceRecordHref(deal, { FENNEC_ORIGIN: "https://crm.example.com/" })).toEqual({
      label: "Open in Fennec",
      href: "https://crm.example.com/deals/dl_1",
    });
  });
  it("is null without an origin, a reference, or for anything but a Fennec deal", () => {
    expect(sourceRecordHref(deal, {})).toBeNull();
    expect(sourceRecordHref({ app: null, kind: null, id: null }, { FENNEC_ORIGIN: "https://crm.example.com" })).toBeNull();
    expect(sourceRecordHref({ ...deal, kind: "contact" }, { FENNEC_ORIGIN: "https://crm.example.com" })).toBeNull();
    expect(sourceRecordHref({ ...deal, app: "pulse" }, { FENNEC_ORIGIN: "https://crm.example.com" })).toBeNull();
    expect(sourceRecordHref({ ...deal, id: "../x?y=1" }, { FENNEC_ORIGIN: "https://crm.example.com" })).toBeNull();
  });
});
