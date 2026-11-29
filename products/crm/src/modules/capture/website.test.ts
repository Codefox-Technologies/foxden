import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hmacSignature, verifyHmacSignature } from "@/common/crypto";
import { websiteLeadSchema } from "./validation";

// The other half of this contract lives in Pampas' test suite: both sides pin
// the SAME golden fixture (via the packages/shared symlink), so the wire
// shape is verified across the boundary without a cross-product import that
// the isolated per-product CIs cannot resolve.
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/src/contracts/fixtures/fennec-website-lead.json", import.meta.url),
    "utf8",
  ),
) as { lead: Record<string, unknown> };

describe("pampas website-lead contract (golden fixture)", () => {
  it("parses the pinned lead with websiteLeadSchema, language and message intact", () => {
    const parsed = websiteLeadSchema.parse(fixture.lead);
    expect(parsed.name).toBe("Ada Lovelace");
    expect(parsed.email).toBe("ada@example.com");
    expect(parsed.language).toBe("en");
    expect(parsed.message).toBe("source: pampas:contact\n\nHow do I pair Corsac?\nBudget: R50k");
    expect(parsed.submittedAt).toBe("2026-08-23T10:00:00.000Z");
  });

  it("rejects a lead with an empty name", () => {
    expect(() => websiteLeadSchema.parse({ ...fixture.lead, name: "" })).toThrow();
  });

  it("takes Pampas' response id when it sends one, and still parses a body without it", () => {
    expect(websiteLeadSchema.parse(fixture.lead).pampasResponseId).toBeUndefined();
    expect(websiteLeadSchema.parse({ ...fixture.lead, pampasResponseId: "rsp_01HZX-abc_9" }).pampasResponseId).toBe("rsp_01HZX-abc_9");
    expect(websiteLeadSchema.parse({ ...fixture.lead, pampasResponseId: null }).pampasResponseId).toBeNull();
  });

  it("refuses a response id that could be another address", () => {
    for (const bad of ["", "../x", "rsp 1", "rsp/1", "x".repeat(121)]) {
      expect(() => websiteLeadSchema.parse({ ...fixture.lead, pampasResponseId: bad })).toThrow();
    }
  });

  it("reads a page locale down to its language, and never refuses one", () => {
    // A refused language failed the delivery in the worker after the sender
    // had its 202, and the lead was never created. Whether "de" is kept is the
    // instance's language list's call, in the service (PLAT-15).
    const language = (value: unknown) => websiteLeadSchema.parse({ ...fixture.lead, language: value }).language;
    expect(language("de")).toBe("de");
    expect(language(42)).toBe("en");
    expect(language(null)).toBe("en");
    expect(language("fr-FR")).toBe("fr");
    expect(language("EN-gb")).toBe("en");
    expect(language("AR")).toBe("ar");
  });
});

const partnerFixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/src/contracts/fixtures/fennec-partner-lead.json", import.meta.url),
    "utf8",
  ),
) as { lead: Record<string, unknown> };

describe("pampas partner-lead contract (golden fixture)", () => {
  it("parses every field into its own name, not into the message body", () => {
    // The point of the second shape. On the eight-key wire, job title, surname,
    // industry, size and region arrived as `Label: value` lines inside `message`
    // — unreadable by a report, unsearchable, and invisible to every play that
    // reads leads.vertical.
    const parsed = websiteLeadSchema.parse(partnerFixture.lead);
    expect(parsed.firstName).toBe("Thabo");
    expect(parsed.lastName).toBe("Nkosi");
    expect(parsed.jobTitle).toBe("Chief Technology Officer");
    expect(parsed.hqPhone).toBe("+27 11 555 0100");
    // The portal's one-page form (Bastian): the conversation the partner
    // had is the message, and nothing else rides in it.
    expect(parsed.message).toBe(
      "source: pampas:partner-lead\n\nMet him at their depot open day. They are replacing a paper job card system before their audit in March.",
    );
  });

  it("still takes the fields the partner form no longer asks for, from any form that does", () => {
    const parsed = websiteLeadSchema.parse({
      ...partnerFixture.lead,
      linkedinUrl: "https://www.linkedin.com/in/thabo-nkosi-example",
      vertical: "Logistics",
      companySize: "mid_market",
      location: "South Africa",
    });
    expect(parsed.vertical).toBe("Logistics");
    expect(parsed.companySize).toBe("mid_market");
    expect(parsed.location).toBe("South Africa");
    expect(parsed.linkedinUrl).toContain("linkedin.com");
  });

  it("a surname containing a space survives intact", () => {
    // `splitName` splits on the FIRST space, so "Anna Maria Botha" gives a
    // surname of "Maria Botha" and every mail merge after it is wrong. Two
    // fields is the fix, and this is the case that proves it.
    const parsed = websiteLeadSchema.parse({
      ...partnerFixture.lead,
      name: "Anna Maria Botha",
      firstName: "Anna",
      lastName: "Maria Botha",
    });
    expect(parsed.lastName).toBe("Maria Botha");
  });

  it("the old eight-key body still parses, and the new keys are simply absent", () => {
    // Backwards-compatible in both directions: a sender that has not been
    // updated keeps working, and this is the assertion that says so.
    const parsed = websiteLeadSchema.parse(fixture.lead);
    expect(parsed.firstName ?? null).toBeNull();
    expect(parsed.vertical ?? null).toBeNull();
    expect(parsed.leadSource ?? null).toBeNull();
    expect(parsed.name).toBe("Ada Lovelace");
  });

  it("carries a lead source when the sender has one, instead of stripping it", () => {
    // Stripped as an unknown key until now, so every web-form lead read "Not set"
    // on an instance whose intake is its own website.
    expect(websiteLeadSchema.parse({ ...fixture.lead, leadSource: "trade_show" }).leadSource).toBe("trade_show");
  });

  it("clamps match what Pampas' renderer promises to send", () => {
    // Pampas clamps on the way out because Fennec answers 202 to any signed
    // body and parses later, in a worker, where a bad lead fails where nobody is
    // looking. The clamps are therefore the only net, and they have to agree.
    const tooLong = { ...partnerFixture.lead, jobTitle: "x".repeat(121) };
    expect(() => websiteLeadSchema.parse(tooLong)).toThrow();
    expect(
      websiteLeadSchema.parse({ ...partnerFixture.lead, jobTitle: "x".repeat(120) }).jobTitle,
    ).toHaveLength(120);
  });
});

describe("den signature profile (what /api/webhooks/website verifies)", () => {
  it("round-trips `sha256=<hmac-hex over the raw body>` with our own helpers", () => {
    const secret = "fennec_secret_0123456789";
    const raw = JSON.stringify(fixture.lead);
    expect(verifyHmacSignature(secret, raw, `sha256=${hmacSignature(secret, raw)}`)).toBe(true);
  });
});
