import { describe, expect, it } from "vitest";
import { resolveDealPartner } from "./attribution";

describe("resolveDealPartner (inheritance precedence + conflict)", () => {
  it("prefers lead, then contact, then company", () => {
    expect(
      resolveDealPartner({ leadPartnerId: "a", contactPartnerId: "b", companyPartnerId: "c" }),
    ).toEqual({ partnerId: "a", conflict: true });
    expect(
      resolveDealPartner({ leadPartnerId: null, contactPartnerId: "b", companyPartnerId: "c" }),
    ).toEqual({ partnerId: "b", conflict: true });
    expect(
      resolveDealPartner({ leadPartnerId: null, contactPartnerId: null, companyPartnerId: "c" }),
    ).toEqual({ partnerId: "c", conflict: false });
  });

  it("no conflict when the sources agree or only one is set", () => {
    expect(
      resolveDealPartner({ leadPartnerId: "a", contactPartnerId: "a", companyPartnerId: "a" }),
    ).toEqual({ partnerId: "a", conflict: false });
    expect(
      resolveDealPartner({ leadPartnerId: "a", contactPartnerId: null, companyPartnerId: null }),
    ).toEqual({ partnerId: "a", conflict: false });
    // Two distinct sources with the lead empty still conflict, taking the contact.
    expect(
      resolveDealPartner({ leadPartnerId: null, contactPartnerId: "b", companyPartnerId: "b" }),
    ).toEqual({ partnerId: "b", conflict: false });
  });

  it("null when nothing is attributed", () => {
    expect(
      resolveDealPartner({ leadPartnerId: null, contactPartnerId: null, companyPartnerId: null }),
    ).toEqual({ partnerId: null, conflict: false });
  });
});
