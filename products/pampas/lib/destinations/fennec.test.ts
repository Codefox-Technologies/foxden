import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { FormDefinition } from "@codefoxai/pampas-core";
import type { AnswerLine } from "@/lib/email/templates";

// env() is memoised on first call and lib/db/client parses it at import
// time — set the process env before any hoisted import can read it.
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "fennec-unit-test-secret-32chars!!!!";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

import type { DestinationConfig } from "@/lib/db/schema";
import type { DeliveryContext } from "./deliver";
import { FennecNoEmail, renderFennecLead, renderFennecNote, TEST_MODE_LINE } from "./fennec";

// The other half of this contract lives in Fennec's test suite: both sides
// pin the SAME golden fixture through the packages/shared symlink, so the
// wire shape is verified across the boundary without a cross-product import.
const fixture = JSON.parse(
  readFileSync(
    new URL("../../packages/shared/src/contracts/fixtures/fennec-website-lead.json", import.meta.url),
    "utf8",
  ),
) as { lead: Record<string, unknown> };

const definition = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "f_name", key: "full_name", type: "short_text", label: "Your name", pageId: "p1", validation: {} },
    { id: "f_email", key: "work_email", type: "email", label: "Email", pageId: "p1", validation: {} },
    { id: "f_company", key: "company", type: "short_text", label: "Company", pageId: "p1", validation: {} },
    { id: "f_phone", key: "phone", type: "phone", label: "Phone", pageId: "p1", validation: {} },
    { id: "f_website", key: "website", type: "url", label: "Website", pageId: "p1", validation: {} },
    { id: "f_language", key: "language", type: "select", label: "Language", pageId: "p1", validation: {} },
    { id: "f_question", key: "question", type: "long_text", label: "Tell us", pageId: "p1", validation: {} },
    { id: "f_budget", key: "budget", type: "short_text", label: "Budget", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
} as unknown as FormDefinition;

const MAPPING: Record<string, string> = {
  name: "full_name",
  email: "work_email",
  company: "company",
  phone: "phone",
  website: "website",
  language: "language",
  message: "question",
};

const ANSWERS: AnswerLine[] = [
  { fieldId: "f_name", fieldKey: "full_name", value: "Ada Lovelace", text: "Ada Lovelace" },
  { fieldId: "f_email", fieldKey: "work_email", value: "ada@example.com", text: "ada@example.com" },
  { fieldId: "f_company", fieldKey: "company", value: "Analytical Engines", text: "Analytical Engines" },
  { fieldId: "f_phone", fieldKey: "phone", value: "+27 82 000 0000", text: "+27 82 000 0000" },
  { fieldId: "f_website", fieldKey: "website", value: "https://example.com", text: "https://example.com" },
  { fieldId: "f_language", fieldKey: "language", value: "en", text: "en" },
  { fieldId: "f_question", fieldKey: "question", value: "How do I pair Corsac?", text: "How do I pair Corsac?" },
  { fieldId: "f_budget", fieldKey: "budget", value: "R50k", text: "R50k" },
];

function ctxFixture(overrides: { response?: Record<string, unknown>; answers?: AnswerLine[] } = {}): DeliveryContext {
  return {
    delivery: { id: "dlv_1", replayOf: null, event: "response.submitted" },
    destination: { id: "dst_1", formId: "frm_1" },
    form: { id: "frm_1", key: "contact", name: "Contact" },
    definition,
    version: { id: "ver_1", number: 1 },
    response: {
      id: "rsp_1",
      status: "submitted",
      submittedAt: new Date("2026-08-23T10:00:00Z"),
      verifiedEmail: null,
      recipientId: null,
      hidden: {},
      utm: {},
      meta: {},
      ...overrides.response,
    },
    answers: overrides.answers ?? ANSWERS,
  } as unknown as DeliveryContext;
}

const config: Extract<DestinationConfig, { type: "fennec" }> = { type: "fennec", mapping: MAPPING };
const NOW = new Date("2026-08-23T10:00:05Z");

function render(ctx: DeliveryContext, event: "response.submitted" | "response.deleted" = "response.submitted"): string {
  return renderFennecLead(ctx, config, event, NOW);
}

describe("renderFennecLead", () => {
  it("renders exactly the golden fixture lead", () => {
    // The shared golden fixture predates `pampasResponseId` (appended last, optional on Fennec's side).
    expect(JSON.parse(render(ctxFixture()))).toEqual({ ...fixture.lead, pampasResponseId: "rsp_1" });
  });

  it("appends pampasResponseId after every other key, in the one stringified body", () => {
    const keys = Object.keys(JSON.parse(render(ctxFixture())));
    expect(keys.at(-1)).toBe("pampasResponseId");
    expect(render(ctxFixture())).toMatch(/,"pampasResponseId":"rsp_1"\}$/);
  });

  it("throws FennecNoEmail when no email exists anywhere", () => {
    const answers = ANSWERS.filter((a) => a.fieldKey !== "work_email");
    expect(() => render(ctxFixture({ answers }))).toThrow(FennecNoEmail);
  });

  it("response.deleted carries the fold identity ONLY: name + email + the fixed erasure message", () => {
    const lead = JSON.parse(render(ctxFixture(), "response.deleted"));
    // Ruling (§10 erasure direction): company/phone/website/language/submittedAt
    // must be ABSENT — the note re-transmits no content at the moment of erasure.
    expect(Object.keys(lead)).toEqual(["name", "email", "message"]);
    expect(lead.name).toBe("Ada Lovelace");
    expect(lead.email).toBe("ada@example.com");
    expect(lead.message).toBe(
      "source: pampas:contact\n\nThis submission was deleted in Pampas (response rsp_1). Treat this as the erasure signal for their data.",
    );
  });

  it("a test-mode response's lead and note carry the test line under the source line; a real one does not", () => {
    const test = ctxFixture({ response: { testMode: true } });
    expect(JSON.parse(render(test)).message.startsWith(`source: pampas:contact\n${TEST_MODE_LINE}\n\n`)).toBe(true);
    expect(JSON.parse(render(test, "response.deleted")).message.startsWith(`source: pampas:contact\n${TEST_MODE_LINE}\n\n`)).toBe(true);
    expect(JSON.parse(renderFennecNote(test, config, "A brief.")).message.startsWith(`source: pampas:contact\n${TEST_MODE_LINE}\n\nA brief.`)).toBe(true);
    expect(render(ctxFixture())).not.toContain(TEST_MODE_LINE);
    expect(renderFennecNote(ctxFixture(), config, "A brief.")).not.toContain(TEST_MODE_LINE);
  });
});

/**
 * The second shape on the same wire: a partner-submitted referral, where every
 * field a report groups by travels in its own key instead of as a `Label: value`
 * line inside the message body.
 */
const partnerFixture = JSON.parse(
  readFileSync(
    new URL("../../packages/shared/src/contracts/fixtures/fennec-partner-lead.json", import.meta.url),
    "utf8",
  ),
) as { lead: Record<string, unknown> };

const partnerDefinition = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "p_first", key: "first_name", type: "short_text", label: "First name", pageId: "p1", validation: {} },
    { id: "p_last", key: "surname", type: "short_text", label: "Surname", pageId: "p1", validation: {} },
    { id: "p_title", key: "job_title", type: "short_text", label: "Job title", pageId: "p1", validation: {} },
    { id: "p_company", key: "company", type: "short_text", label: "Company", pageId: "p1", validation: {} },
    { id: "p_mobile", key: "mobile", type: "phone", label: "Mobile", pageId: "p1", validation: {} },
    { id: "p_email", key: "email", type: "email", label: "Email", pageId: "p1", validation: {} },
    { id: "p_hq", key: "office", type: "phone", label: "Office number", pageId: "p1", validation: {} },
    { id: "p_talk", key: "conversation", type: "long_text", label: "What conversation did you have with them?", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
} as unknown as FormDefinition;

const PARTNER_MAPPING: Record<string, string> = {
  email: "email",
  company: "company",
  phone: "mobile",
  message: "conversation",
  firstName: "first_name",
  lastName: "surname",
  jobTitle: "job_title",
  hqPhone: "office",
};

const PARTNER_ANSWERS: AnswerLine[] = [
  { fieldId: "p_first", fieldKey: "first_name", value: "Thabo", text: "Thabo" },
  { fieldId: "p_last", fieldKey: "surname", value: "Nkosi", text: "Nkosi" },
  { fieldId: "p_title", fieldKey: "job_title", value: "Chief Technology Officer", text: "Chief Technology Officer" },
  { fieldId: "p_company", fieldKey: "company", value: "Vantage Logistics", text: "Vantage Logistics" },
  { fieldId: "p_mobile", fieldKey: "mobile", value: "+27 82 555 1234", text: "+27 82 555 1234" },
  { fieldId: "p_email", fieldKey: "email", value: "thabo@vantage-logistics.co.za", text: "thabo@vantage-logistics.co.za" },
  { fieldId: "p_hq", fieldKey: "office", value: "+27 11 555 0100", text: "+27 11 555 0100" },
  {
    fieldId: "p_talk",
    fieldKey: "conversation",
    value: "Met him at their depot open day. They are replacing a paper job card system before their audit in March.",
    text: "Met him at their depot open day. They are replacing a paper job card system before their audit in March.",
  },
];

const PARTNER_TOKEN =
  "cHRyX3N0cmF0aXgucHVfa2FyaW0uMTc4OTU5NDQwMDAwMA.0000000000000000000000000000000000000000000000000000000000000000";

function partnerCtx(): DeliveryContext {
  return {
    delivery: { id: "dlv_2", replayOf: null, event: "response.submitted" },
    destination: { id: "dst_2", formId: "frm_2" },
    form: { id: "frm_2", key: "partner-lead", name: "Partner referral" },
    definition: partnerDefinition,
    version: { id: "ver_1", number: 1 },
    response: {
      id: "rsp_2",
      status: "submitted",
      submittedAt: new Date("2026-09-16T19:40:00Z"),
      verifiedEmail: null,
      recipientId: null,
      // The intake token arrives on the frame's URL and Pampas captures it as a
      // declared hidden field. It is the only thing that tells Fennec whose
      // commission this is, and it is NOT an answer — so a renderer that reads
      // answers alone drops it, which is exactly what happened.
      hidden: { submission_token: PARTNER_TOKEN },
      utm: {},
      meta: {},
    },
    answers: PARTNER_ANSWERS,
  } as unknown as DeliveryContext;
}

const partnerConfig: Extract<DestinationConfig, { type: "fennec" }> = {
  type: "fennec",
  mapping: PARTNER_MAPPING,
};

describe("renderFennecLead — partner referral shape", () => {
  it("renders exactly the golden partner fixture", () => {
    const body = renderFennecLead(partnerCtx(), partnerConfig, "response.submitted", NOW);
    expect(JSON.parse(body)).toEqual({ ...partnerFixture.lead, pampasResponseId: partnerCtx().response.id });
  });

  it("a response to the old two-page form, delivered after the remap, still carries every answer", () => {
    // The update path remaps the destination before the new form goes live, and
    // a retry or replay renders against the version the response was given on.
    // What the new mapping no longer names rides in the message as before.
    const ctx = partnerCtx();
    const old = {
      ...ctx,
      definition: {
        ...partnerDefinition,
        fields: [
          ...partnerDefinition.fields.filter((f) => f.key !== "conversation"),
          { id: "p_li", key: "linkedin", type: "url", label: "LinkedIn profile", pageId: "p1", validation: {} },
          { id: "p_need", key: "need", type: "long_text", label: "What do they need, and why now?", pageId: "p1", validation: {} },
          { id: "p_how", key: "relationship", type: "long_text", label: "How do you know them?", pageId: "p1", validation: {} },
        ],
      },
      answers: [
        ...PARTNER_ANSWERS.filter((a) => a.fieldKey !== "conversation"),
        { fieldId: "p_li", fieldKey: "linkedin", value: "https://www.linkedin.com/in/thabo-example", text: "https://www.linkedin.com/in/thabo-example" },
        { fieldId: "p_need", fieldKey: "need", value: "A job card system before March.", text: "A job card system before March." },
        { fieldId: "p_how", fieldKey: "relationship", value: "Former colleague.", text: "Former colleague." },
      ],
    } as unknown as DeliveryContext;
    const body = JSON.parse(renderFennecLead(old, partnerConfig, "response.submitted", NOW)) as { message: string };
    expect(body.message).toBe(
      "source: pampas:partner-lead\n\n" +
        "LinkedIn profile: https://www.linkedin.com/in/thabo-example\n" +
        "What do they need, and why now?: A job card system before March.\n" +
        "How do you know them?: Former colleague.",
    );
  });

  it("carries the partner-intake token off the HIDDEN field, which is the only thing that makes the feature work", () => {
    // The token is not an answer and is not mappable — it arrives on the frame's
    // URL and Pampas captures it as a declared hidden field. Without this the
    // whole of Fennec's Phase 3 silently files every referral uncredited.
    const ctx = partnerCtx();
    const body = JSON.parse(
      renderFennecLead(ctx, partnerConfig, "response.submitted", NOW),
    ) as { submissionToken?: string };
    expect(body.submissionToken).toBe(PARTNER_TOKEN);

    // Clamped to Fennec's own maximum, because the clamps here are the only net.
    const long = {
      ...ctx,
      response: { ...ctx.response, hidden: { submission_token: "x".repeat(900) } },
    } as unknown as DeliveryContext;
    expect(
      (JSON.parse(renderFennecLead(long, partnerConfig, "response.submitted", NOW)) as { submissionToken: string })
        .submissionToken,
    ).toHaveLength(400);
  });

  it("a form that maps only the original seven renders byte-for-byte what it did before", () => {
    // The regression that matters most: the website contact form must not change
    // shape because a second form wanted more fields.
    // The shared golden fixture predates `pampasResponseId` (appended last, optional on Fennec's side).
    expect(JSON.parse(render(ctxFixture()))).toEqual({ ...fixture.lead, pampasResponseId: "rsp_1" });
  });
});

describe("the lead fields a mapping may bind", () => {
  it("are exactly the ones the renderer can send", async () => {
    const { FENNEC_LEAD_FIELDS } = await import("./fennec-fields");
    const everyField = {
      ...definition,
      fields: FENNEC_LEAD_FIELDS.map((lead, i) => ({
        id: `f_${i}`,
        key: `k_${lead}`,
        type: lead === "email" ? "email" : "short_text",
        label: lead,
        pageId: "p1",
        validation: {},
      })),
    } as unknown as FormDefinition;
    const answers = FENNEC_LEAD_FIELDS.map((lead, i) => ({
      fieldId: `f_${i}`,
      fieldKey: `k_${lead}`,
      label: lead,
      type: "short_text",
      value: lead === "email" ? "thabo@meridian.test" : lead === "language" ? "en" : `v-${lead}`,
      text: lead === "email" ? "thabo@meridian.test" : lead === "language" ? "en" : `v-${lead}`,
    })) as unknown as AnswerLine[];
    const mapping = Object.fromEntries(FENNEC_LEAD_FIELDS.map((lead) => [lead, `k_${lead}`]));
    const body = JSON.parse(
      renderFennecLead(
        {
          form: { id: "frm_1", key: "partner-lead", name: "Partner referral" },
          definition: everyField,
          response: { id: "rsp_1", hidden: {}, verifiedEmail: null, submittedAt: null },
          answers,
        } as never,
        { type: "fennec", mapping },
        "response.submitted",
        new Date(),
      ),
    ) as Record<string, unknown>;
    // Every bound field comes out as its own key — none is swallowed into the
    // message, which is what "mapped" means.
    for (const lead of FENNEC_LEAD_FIELDS) {
      if (lead === "message") continue;
      expect(body, lead).toHaveProperty(lead);
    }
    // And in the one order the signature is computed over.
    expect(Object.keys(body)).toEqual([
      "name", "email", "company", "phone", "website", "language", "message",
      "firstName", "lastName", "jobTitle", "linkedinUrl", "hqPhone", "vertical", "companySize", "location", "pampasResponseId",
    ]);
  });
});

describe("a new Fennec destination's mapping", () => {
  it("binds each lead field a form field names, by key or label, then by type, each field once", async () => {
    const { defaultFennecMapping } = await import("./fennec-fields");
    expect(
      defaultFennecMapping([
        { key: "first_name", label: "First name", type: "short_text" },
        { key: "surname", label: "Surname", type: "short_text" },
        { key: "work_address", label: "Work email", type: "email" },
        { key: "org", label: "Company name", type: "short_text" },
        { key: "cell", label: "Mobile", type: "phone" },
        { key: "q1", label: "Anything else?", type: "long_text" },
        { key: "budget", label: "Budget", type: "number" },
      ]),
    ).toEqual({ email: "work_address", firstName: "first_name", lastName: "surname", company: "org", phone: "cell", message: "q1" });
    expect(defaultFennecMapping([{ key: "a", label: "Favourite colour", type: "short_text" }])).toEqual({});
  });
});
