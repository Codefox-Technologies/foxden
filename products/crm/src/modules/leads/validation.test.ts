import { describe, expect, it } from "vitest";
import { newLeadSchema } from "./validation";

describe("newLeadSchema", () => {
  it("requires a name and at least an email or mobile", () => {
    expect(newLeadSchema.safeParse({ name: "Amina" }).success).toBe(false);
    expect(newLeadSchema.safeParse({ name: "Amina", email: "a@x.com" }).success).toBe(true);
    expect(newLeadSchema.safeParse({ name: "Amina", phone: "0555" }).success).toBe(true);
  });

  it("accepts a switchboard-only lead (a verified company, the decider's title as name)", () => {
    expect(
      newLeadSchema.safeParse({ name: "Operations Director", hqPhone: "011 555 0100" }).success,
    ).toBe(true);
  });

  it("still refuses a lead with no channel at all, or a direct line alone", () => {
    expect(newLeadSchema.safeParse({ name: "Operations Director" }).success).toBe(false);
    expect(
      newLeadSchema.safeParse({ name: "Operations Director", hqPhone: "", email: "", phone: "" }).success,
    ).toBe(false);
    expect(newLeadSchema.safeParse({ name: "Amina", directPhone: "04 123 4568" }).success).toBe(false);
  });

  it("carries the new contact fields through", () => {
    const parsed = newLeadSchema.parse({
      name: "Amina",
      phone: "0555 12 34 56",
      hqPhone: "04 123 4567",
      directPhone: "04 123 4568",
      jobTitle: "CTO",
      linkedinUrl: "https://linkedin.com/in/amina",
    });
    expect(parsed).toMatchObject({
      hqPhone: "04 123 4567",
      directPhone: "04 123 4568",
      jobTitle: "CTO",
      linkedinUrl: "https://linkedin.com/in/amina",
    });
  });

  it("accepts and carries the qualification fields (lead source / vertical / company size)", () => {
    const parsed = newLeadSchema.parse({
      name: "Amina",
      email: "a@x.com",
      leadSource: "sales_navigator",
      vertical: "Fintech",
      companySize: "mid_market",
    });
    expect(parsed).toMatchObject({
      leadSource: "sales_navigator",
      vertical: "Fintech",
      companySize: "mid_market",
    });
  });

  // See the note in contacts/validation.test.ts: the create path is still a
  // closed set, but the set is per-instance now, so `createLeadAction` checks
  // it against the configured options and the schema keeps only the cap.
  it("takes any option shape, leaving the configured set to the action", () => {
    expect(
      newLeadSchema.safeParse({ name: "A", email: "a@x.com", leadSource: "carrier_pigeon" }).success,
    ).toBe(true);
    expect(
      newLeadSchema.safeParse({ name: "A", email: "a@x.com", leadSource: "x".repeat(41) }).success,
    ).toBe(false);
  });

  it("treats blank qualification fields as undefined", () => {
    const parsed = newLeadSchema.parse({ name: "A", email: "a@x.com", leadSource: "", companySize: "" });
    expect(parsed.leadSource).toBeUndefined();
    expect(parsed.companySize).toBeUndefined();
  });
});
