import { describe, expect, it } from "vitest";
import { type ExistingContactFields, mapLushaToContactPatch } from "./mapping";
import type { LushaContact } from "./types";

const empty: ExistingContactFields = {
  email: null,
  phone: null,
  hqPhone: null,
  directPhone: null,
  jobTitle: null,
  linkedinUrl: null,
  location: null,
  lastName: "",
  hasCompany: false,
  doNotCall: false,
};

// Has the shape of a /v3/contacts/search-and-enrich hit; the person is invented.
const hit: LushaContact = {
  firstName: "Avery",
  lastName: "Stone",
  jobTitle: { title: "CEO" },
  company: { name: "Example Labs", domain: "example.com" },
  location: { country: "United States" },
  socialLinks: { linkedin: "https://www.linkedin.com/in/avery-stone-example" },
  emails: [
    { email: "avery.stone@example.org", type: "personal" },
    { email: "avery.stone@example.com", type: "work", confidence: "A+" },
  ],
  phones: [
    { number: "+1 202-555-0143", type: "mobile", doNotCall: true },
    { number: "+1 202-555-0187", type: "direct" },
  ],
};

describe("mapLushaToContactPatch", () => {
  it("fills every blank field and prefers the work email + mobile line", () => {
    const { patch, filled, doNotCall } = mapLushaToContactPatch(hit, empty);
    expect(patch.email).toBe("avery.stone@example.com");
    expect(patch.phone).toBe("+1 202-555-0143");
    expect(patch.directPhone).toBe("+1 202-555-0187");
    expect(patch.jobTitle).toBe("CEO");
    expect(patch.linkedinUrl).toContain("avery-stone-example");
    expect(patch.location).toBe("United States");
    expect(patch.companyName).toBe("Example Labs");
    expect(patch.lastName).toBe("Stone");
    expect(doNotCall).toBe(true);
    expect(patch.doNotCall).toBe(true); // DNC raised as a patch key (not a "filled" field)
    expect(filled).not.toContain("Do Not Call");
    expect(filled).toContain("email");
  });

  it("never lowers a Do-Not-Call flag a rep already set", () => {
    const { patch, doNotCall } = mapLushaToContactPatch(
      { ...hit, phones: [{ number: "+1 202-555-0143", type: "mobile" }] }, // no DNC from Lusha
      { ...empty, phone: "+1 555 111", doNotCall: true },
    );
    expect(doNotCall).toBe(false); // Lusha didn't flag it
    expect(patch.doNotCall).toBeUndefined(); // but we never write false over an existing true
  });

  it("never overwrites a field a human already filled", () => {
    const existing: ExistingContactFields = {
      ...empty,
      email: "me@x.com",
      phone: "+1 555 111",
      jobTitle: "VP Sales",
      lastName: "Doe",
      hasCompany: true,
    };
    const { patch, filled } = mapLushaToContactPatch(hit, existing);
    expect(patch.email).toBeUndefined();
    expect(patch.phone).toBeUndefined();
    expect(patch.jobTitle).toBeUndefined();
    expect(patch.companyName).toBeUndefined();
    expect(patch.lastName).toBeUndefined();
    // still fills the ones that were blank
    expect(filled).toEqual(expect.arrayContaining(["LinkedIn", "location", "direct phone"]));
  });

  it("returns an empty patch when Lusha has nothing new", () => {
    const { patch, filled, doNotCall } = mapLushaToContactPatch({ firstName: "X" }, empty);
    expect(filled).toHaveLength(0);
    expect(Object.keys(patch)).toHaveLength(0);
    expect(doNotCall).toBe(false);
  });
});
