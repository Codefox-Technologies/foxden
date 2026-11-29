import { describe, expect, it } from "vitest";
import { contactPatchFromForm, contactUpdateSchema } from "../contacts/validation";
import { splitLeadContactPatch } from "./validation";

/**
 * Bastian: "I saw the edit button on the top right of the lead profile page, it
 * doesn't seem to save when I make changes."
 *
 * Three of the modal's fields were written to the contact while the lead page
 * rendered the lead's own columns, so those saves were invisible. The test that
 * would have caught it asserts the routing itself — which record each field is
 * bound for — rather than that the write "succeeded", because every one of them
 * did succeed. They just landed somewhere nobody was looking.
 */
function patchFrom(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  const parsed = contactUpdateSchema.safeParse(contactPatchFromForm(fd));
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "invalid");
  return parsed.data;
}

describe("splitLeadContactPatch", () => {
  it("sends the fields the lead page renders to the lead, not the contact", () => {
    const { contactPatch, leadPatch, companyName } = splitLeadContactPatch(
      patchFrom({
        firstName: "Sara",
        jobTitle: "CTO",
        location: "Dubai, UAE",
        companyName: "Acme LLC",
        leadSource: "referral",
        vertical: "Fintech",
        companySize: "sme",
      }),
    );

    expect(leadPatch).toEqual({
      leadSource: "referral",
      vertical: "Fintech",
      companySize: "sme",
      location: "Dubai, UAE",
    });
    expect(companyName).toBe("Acme LLC");

    // The contact patch must not still carry them: `updateContact` writes every
    // key it is given, so a leftover here is the old bug wearing a new shape.
    for (const k of ["leadSource", "vertical", "companySize", "location", "companyName"]) {
      expect(contactPatch).not.toHaveProperty(k);
    }
    expect(contactPatch.firstName).toBe("Sara");
    expect(contactPatch.jobTitle).toBe("CTO");
  });

  it("leaves a field the form did not post undefined on both sides", () => {
    // `undefined` means "not submitted" all the way down — updateContact and
    // updateLead both skip a key that is undefined, so an untouched field must
    // not arrive as "" and clear itself.
    const { contactPatch, leadPatch, companyName } = splitLeadContactPatch(
      patchFrom({ firstName: "Sara" }),
    );
    expect(leadPatch).toEqual({
      leadSource: undefined,
      vertical: undefined,
      companySize: undefined,
      location: undefined,
    });
    expect(companyName).toBeUndefined();
    expect(contactPatch.jobTitle).toBeUndefined();
  });
});

describe("the blank option on the two enum selects", () => {
  it("survives as \"\" so the field can be cleared", () => {
    // The select's "—" posts "". It used to become undefined, which every layer
    // reads as "leave unchanged" — so choosing "—" and saving put the old value
    // straight back, which is the same complaint from a different direction.
    const patch = patchFrom({ firstName: "Sara", leadSource: "", companySize: "" });
    expect(patch.leadSource).toBe("");
    expect(patch.companySize).toBe("");

    const { leadPatch } = splitLeadContactPatch(patch);
    expect(leadPatch.leadSource).toBe("");
    expect(leadPatch.companySize).toBe("");
  });

  it("carries the free text an import stored, and still bounds its length", () => {
    // The enum belongs to the dropdown, not to the column: the CSV import and MCP
    // `update_lead` keep the source's own words ("ZoomInfo"), and the modal posts
    // back whatever it was shown. Refusing them here made an imported lead
    // unsaveable the moment the form stopped silently blanking the two fields.
    const patch = patchFrom({ firstName: "Sara", leadSource: "ZoomInfo" });
    expect(splitLeadContactPatch(patch).leadPatch.leadSource).toBe("ZoomInfo");
    expect(() => patchFrom({ firstName: "Sara", leadSource: "x".repeat(200) })).toThrow();
  });
});
