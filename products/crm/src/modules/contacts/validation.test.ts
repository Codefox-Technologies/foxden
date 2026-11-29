import { describe, expect, it } from "vitest";
import { normalizeEmail } from "@/common/normalize";
import { contactInputSchema, contactUpdateSchema } from "./validation";

describe("contact qualification fields", () => {
  it("carries lead source / vertical / company size through create", () => {
    const parsed = contactInputSchema.parse({
      firstName: "Sara",
      leadSource: "linkedin",
      vertical: "Logistics",
      companySize: "enterprise",
    });
    expect(parsed).toMatchObject({
      leadSource: "linkedin",
      vertical: "Logistics",
      companySize: "enterprise",
    });
  });

  it("treats a blank enum selection as undefined on create", () => {
    const parsed = contactInputSchema.parse({ firstName: "Sara", leadSource: "", companySize: "" });
    expect(parsed.leadSource).toBeUndefined();
    expect(parsed.companySize).toBeUndefined();
  });

  // The create path is still a closed set — the form is the only source, so an
  // option the dropdown never offered was hand-crafted. What changed is WHERE
  // that is decided: the set is per-instance now (settings `lead_sources` /
  // `company_sizes`), which a `z.enum` cannot read, so the check moved to
  // `createLeadAction` where the settings are loadable. Same move
  // `resolveCurrency` made when the currency list stopped being a literal.
  it("takes any option shape on create, leaving the closed set to the action", () => {
    expect(contactInputSchema.safeParse({ firstName: "S", leadSource: "trade_show" }).success).toBe(true);
    // The length cap is what the schema still owns.
    expect(contactInputSchema.safeParse({ firstName: "S", leadSource: "x".repeat(41) }).success).toBe(false);
  });

  it("lets an edit re-post the free text an import stored", () => {
    // The CSV import and MCP `update_lead` keep the source's own words, and the
    // edit modal posts back whatever the record holds. Enum-checking the patch
    // made every imported lead unsaveable once the form stopped blanking it.
    const parsed = contactUpdateSchema.safeParse({
      leadSource: "ZoomInfo",
      companySize: "SME (20–49)",
    });
    expect(parsed.success).toBe(true);
    // Still capped — an unbounded value is what bricks the form in the first place.
    expect(contactUpdateSchema.safeParse({ leadSource: "x".repeat(200) }).success).toBe(false);
    expect(contactUpdateSchema.safeParse({ companySize: "x".repeat(100) }).success).toBe(false);
  });
});

/**
 * The edit path used to take `email` as any string, so a rep could save
 * "john.doe@acme" — the address the New Contact form refuses. `normalizeEmail`
 * returns null for it, which cleared `normalized_email` and dropped the contact
 * out of the unique-email dedup index and out of the Gmail sync's contact set,
 * with the list still showing the address as if nothing were wrong.
 */
describe("contact email on edit", () => {
  it("refuses on edit what create refuses", () => {
    for (const email of ["john.doe@acme", "john doe@acme.com", "acme.com"]) {
      expect(contactInputSchema.safeParse({ firstName: "J", email }).success).toBe(false);
      expect(contactUpdateSchema.safeParse({ email }).success).toBe(false);
      // The reason it matters: none of these survive dedup normalization.
      expect(normalizeEmail(email)).toBeNull();
    }
  });

  it("still accepts a real address and a blank (the form clearing the field)", () => {
    expect(contactUpdateSchema.parse({ email: "john.doe@acme.com" }).email).toBe(
      "john.doe@acme.com",
    );
    expect(contactUpdateSchema.parse({ email: "" }).email).toBe("");
    expect(contactUpdateSchema.parse({ firstName: "J" }).email).toBeUndefined();
  });
});
