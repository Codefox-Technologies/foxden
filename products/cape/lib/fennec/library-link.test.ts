import { describe, expect, it } from "vitest";
import { libraryClientSpaceUrl } from "./library-link";
import { contactView } from "./contact-view";

describe("the Vulpes client space link", () => {
  it("is Library's client space for the company, on Library's own origin", () => {
    expect(libraryClientSpaceUrl("co_1", { LIBRARY_ORIGIN: "https://library.example.com/" })).toBe("https://library.example.com/clients/co_1");
    expect(libraryClientSpaceUrl("co_1", { CODEFOX_APEX: "example.com" })).toBe("https://library.example.com/clients/co_1");
  });

  it("encodes the id, so it cannot change the path", () => {
    expect(libraryClientSpaceUrl("a/b?c", { LIBRARY_ORIGIN: "https://library.example.com" })).toBe("https://library.example.com/clients/a%2Fb%3Fc");
  });

  it("is null without a company id, or without an http(s) Library origin", () => {
    expect(libraryClientSpaceUrl(null, { LIBRARY_ORIGIN: "https://library.example.com" })).toBeNull();
    expect(libraryClientSpaceUrl(undefined, { LIBRARY_ORIGIN: "https://library.example.com" })).toBeNull();
    expect(libraryClientSpaceUrl("co_1", {})).toBeNull();
    expect(libraryClientSpaceUrl("co_1", { LIBRARY_ORIGIN: "javascript:alert(1)" })).toBeNull();
  });
});

describe("the contact view", () => {
  const env = { LIBRARY_ORIGIN: "https://library.example.com" };
  const m = { name: "Jane", company: "Acme", url: "https://crm.example.com/contacts/ct_1" };

  it("carries the client space link when the match has a company id", () => {
    expect(contactView([{ ...m, companyId: "co_1" }], env)?.people[0]?.libraryUrl).toBe("https://library.example.com/clients/co_1");
  });

  it("has no link for a row cached before the id was sent, or a contact with no company", () => {
    expect(contactView([m], env)?.people[0]?.libraryUrl).toBeNull();
    expect(contactView([{ ...m, company: null, companyId: null }], env)?.people[0]?.libraryUrl).toBeNull();
  });
});
