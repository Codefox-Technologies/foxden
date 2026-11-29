import { describe, expect, it } from "vitest";
import type { CorsacDocument } from "@/modules/integrations/corsac/client";
import { boxCapacity, draftRecipientFor, effectiveDate, mapDraftFields, planDraft, type DraftInput } from "./plan";

const template: CorsacDocument = {
  id: "doc_tpl",
  kind: "template",
  title: "Mutual NDA",
  status: "draft",
  sentAt: null,
  completedAt: null,
  recipients: [
    { id: "r_them", name: "", email: "", role: "signer", roleName: "Client", orderIndex: 0 },
    { id: "r_us", name: "", email: "", role: "signer", roleName: "Codefox", orderIndex: 1 },
  ],
  fields: [
    { id: "f_co", recipientId: "r_them", type: "text", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.03, required: false, readOnly: false, label: "Company", value: null },
    { id: "f_title", recipientId: "r_them", type: "text", page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.03, required: false, readOnly: false, label: "Title", value: null },
    { id: "f_purpose", recipientId: "r_us", type: "text", page: 1, x: 0.5, y: 0.5, w: 0.8, h: 0.03, required: true, readOnly: false, label: "Purpose", value: "exploring a potential business relationship" },
    { id: "f_sig", recipientId: "r_them", type: "signature", page: 2, x: 0.1, y: 0.1, w: 0.3, h: 0.03, required: true, readOnly: false, label: null, value: null },
  ],
};

const base = (over: Partial<DraftInput> = {}): DraftInput => ({
  template,
  map: {
    roles: { counterparty: "Client", us: "Codefox" },
    facts: { counterparty_name: "f_co", signatory_title: "f_title" },
  },
  facts: { counterparty_name: "Meridian", signatory_title: "CFO" },
  parties: {
    counterparty: { name: "Thabo Nkosi", email: "thabo@meridian.test" },
    us: { name: "Bastian Mitchell", email: "bastian@codefox.test" },
  },
  missingParty: { counterparty: "no buyer address", us: "no signatory" },
  ...over,
});

describe("planDraft", () => {
  it("binds every role and locks what Fennec is authoritative about", () => {
    const result = planDraft(base());
    expect(result).toEqual({
      ok: true,
      plan: {
        body: {
          title: "Mutual NDA for Meridian",
          bindings: [
            { roleName: "Client", name: "Thabo Nkosi", email: "thabo@meridian.test" },
            { roleName: "Codefox", name: "Bastian Mitchell", email: "bastian@codefox.test" },
          ],
          prefill: {
            f_co: { value: "Meridian", readOnly: true },
            f_title: { value: "CFO", readOnly: true },
          },
        },
        sent: { counterparty_name: "Meridian", signatory_title: "CFO" },
        templateFields: { counterparty_name: "f_co", signatory_title: "f_title" },
      },
    });
  });

  it("never locks the purpose line", () => {
    const result = planDraft(
      base({
        map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { purpose: "f_purpose" } },
        facts: { purpose: "the migration of Meridian's Odoo ERP" },
      }),
    );
    expect(result.ok && result.plan.body.prefill).toEqual({
      f_purpose: { value: "the migration of Meridian's Odoo ERP", readOnly: false },
    });
  });

  it("leaves an absent fact out entirely — blank, never a placeholder", () => {
    for (const title of [null, undefined, "", "   "]) {
      const result = planDraft(base({ facts: { counterparty_name: "Meridian", signatory_title: title } }));
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.plan.body.prefill).toEqual({ f_co: { value: "Meridian", readOnly: true } });
      expect(result.plan.sent).not.toHaveProperty("signatory_title");
    }
  });

  it("sends no prefill at all when there is nothing to fill", () => {
    const result = planDraft(base({ facts: {} }));
    expect(result.ok && "prefill" in result.plan.body).toBe(false);
  });

  it("does not guess who signs for a role nobody mapped", () => {
    const result = planDraft(base({ map: { roles: { counterparty: "Client" }, facts: {} } }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('role "Codefox" is not mapped') });
  });

  it("says why when a party cannot be named", () => {
    expect(planDraft(base({ parties: { counterparty: null, us: { name: "A", email: "a@b.test" } } }))).toEqual({
      ok: false,
      error: "no buyer address",
    });
    expect(planDraft(base({ parties: { counterparty: { name: "T", email: "t@m.test" }, us: null } }))).toEqual({
      ok: false,
      error: "no signatory",
    });
  });

  it("refuses a map pointing at a box that is not there, or is not a text box", () => {
    expect(planDraft(base({ map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { counterparty_name: "f_gone" } } }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("not on template doc_tpl"),
    });
    expect(planDraft(base({ map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { signatory_name: "f_sig" } } }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("a signature field"),
    });
  });

  it("refuses a purpose box the template locked — the line could never be corrected", () => {
    const locked: CorsacDocument = {
      ...template,
      fields: template.fields.map((f) => (f.id === "f_purpose" ? { ...f, readOnly: true, required: false } : f)),
    };
    expect(
      planDraft(base({ template: locked, map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { purpose: "f_purpose" } } })),
    ).toMatchObject({ ok: false, error: expect.stringContaining("read-only on the template") });
  });

  it("refuses two parties on one address, which would make the draft's people ambiguous", () => {
    expect(
      planDraft(base({ parties: { counterparty: { name: "T", email: "Same@x.test" }, us: { name: "A", email: "same@x.test" } } })),
    ).toMatchObject({ ok: false, error: expect.stringContaining("same email address") });
  });

  it("insists somebody on the template is the counterparty", () => {
    const oneParty: CorsacDocument = { ...template, recipients: [template.recipients[1]!] };
    expect(
      planDraft(base({ template: oneParty, map: { roles: { us: "Codefox", counterparty: "Client" }, facts: {} } })),
    ).toMatchObject({ ok: false, error: expect.stringContaining("Nobody on the template is the counterparty") });
  });
});

describe("what a box can print", () => {
  it("is estimated for Corsac's one-line, 8pt-floor stamp across an A4 page", () => {
    expect(boxCapacity({ w: 0.8 })).toBe(107);
    expect(boxCapacity({ w: 0.3 })).toBe(39);
    expect(boxCapacity({ w: 0 })).toBe(0);
  });

  it("leaves off a purpose line the box would cut short, and refuses a box too narrow to hold one", () => {
    const narrow: CorsacDocument = {
      ...template,
      fields: template.fields.map((f) => (f.id === "f_purpose" ? { ...f, w: 0.3 } : f)),
    };
    expect(
      planDraft(base({ template: narrow, map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { purpose: "f_purpose" } }, facts: { purpose: "x" } })),
    ).toMatchObject({ ok: false, error: expect.stringContaining("Widen it") });

    const wide: CorsacDocument = {
      ...template,
      fields: template.fields.map((f) => (f.id === "f_purpose" ? { ...f, w: 0.8 } : f)),
    };
    const long = planDraft(
      base({ template: wide, map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { purpose: "f_purpose" } }, facts: { purpose: "a".repeat(108) } }),
    );
    expect(long.ok && long.plan.body.prefill).toBeFalsy();
    const fits = planDraft(
      base({ template: wide, map: { roles: { counterparty: "Client", us: "Codefox" }, facts: { purpose: "f_purpose" } }, facts: { purpose: "a".repeat(107) } }),
    );
    expect(fits.ok && fits.plan.sent.purpose).toHaveLength(107);
  });
});

describe("mapDraftFields", () => {
  const bindings = [
    { roleName: "Client", name: "Thabo Nkosi", email: "Thabo@Meridian.test" },
    { roleName: "Codefox", name: "Bastian Mitchell", email: "bastian@codefox.test" },
  ];
  // What Corsac really returns: fresh ids, the bound people, NO role names.
  const draft: CorsacDocument = {
    ...template,
    id: "doc_new",
    kind: "document",
    recipients: [
      { id: "r_us_new", name: "Bastian Mitchell", email: "bastian@codefox.test", role: "signer", roleName: null, orderIndex: null },
      { id: "r_them_new", name: "Thabo Nkosi", email: "thabo@meridian.test", role: "signer", roleName: null, orderIndex: null },
    ],
    // Reordered on the way back, as a query may return them.
    fields: [...template.fields]
      .reverse()
      .map((f) => ({ ...f, id: `${f.id}_new`, recipientId: f.recipientId === "r_them" ? "r_them_new" : "r_us_new" })),
  };

  it("finds each box on the copy through the person its role was bound to", () => {
    expect(mapDraftFields(template, draft, { counterparty_name: "f_co", purpose: "f_purpose" }, bindings)).toEqual({
      counterparty_name: "f_co_new",
      purpose: "f_purpose_new",
    });
    expect(draftRecipientFor(template, draft, bindings, "Client")).toBe("r_them_new");
    expect(draftRecipientFor(template, draft, bindings, "Codefox")).toBe("r_us_new");
  });

  it("never takes a box from the other party that happens to sit in the same place", () => {
    const swapped: CorsacDocument = {
      ...draft,
      fields: draft.fields.map((f) => (f.id === "f_co_new" ? { ...f, recipientId: "r_us_new" } : f)),
    };
    expect(mapDraftFields(template, swapped, { counterparty_name: "f_co" }, bindings)).toEqual({});
  });
});

describe("effectiveDate", () => {
  it("is the business calendar's date, not the server's", () => {
    // 22:30 UTC on the 16th is already the 17th in Dubai.
    expect(effectiveDate(new Date("2026-09-16T22:30:00Z"), "Asia/Dubai")).toBe("17 September 2026");
    expect(effectiveDate(new Date("2026-09-16T22:30:00Z"), "Africa/Johannesburg")).toBe("17 September 2026");
    expect(effectiveDate(new Date("2026-09-16T21:30:00Z"), "Africa/Johannesburg")).toBe("16 September 2026");
  });
});
