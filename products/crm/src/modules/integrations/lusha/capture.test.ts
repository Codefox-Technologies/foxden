import { beforeEach, describe, expect, it, vi } from "vitest";
import { isLinkedinProfileUrl } from "./linkedin-url";

const cacheProfilePhoto = vi.fn();
vi.mock("@/modules/contact-photos/capture", () => ({ cacheProfilePhoto: (...args: unknown[]) => cacheProfilePhoto(...args) }));
const updateContact = vi.fn();
const findContactByLinkedin = vi.fn();

// Only the already-in-the-CRM branch is exercised below, so the lead-creation and
// enrichment collaborators are stubbed away rather than reached.
vi.mock("@/db/client", () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) },
}));
vi.mock("@/modules/contacts/service", () => ({
  updateContact: (...args: unknown[]) => updateContact(...args),
}));
vi.mock("@/modules/contacts/repository", () => ({
  findContactByLinkedin: (...args: unknown[]) => findContactByLinkedin(...args),
}));
vi.mock("@/modules/settings/registry", () => ({ intakeLeadSource: async () => "linkedin" }));
vi.mock("@/modules/capture/service", () => ({ CODEFOX_PIPELINE_SLUG: "codefox" }));
vi.mock("@/modules/pipelines/service", () => ({ getPipelineBySlug: async () => null, defaultPipeline: async () => ({ brandId: "br_test" }) }));
vi.mock("@/modules/leads/service", () => ({ createInboundLead: async () => ({ contactId: "ct_new", leadId: "ld_new" }) }));
vi.mock("./service", () => ({ enrichContact: async () => ({ ok: false, reason: "not_found" }) }));

import { captureFromLinkedin } from "./capture";

describe("isLinkedinProfileUrl", () => {
  it("accepts real member-profile URLs (any subdomain, trailing bits)", () => {
    for (const u of [
      "https://www.linkedin.com/in/avery-stone-example",
      "https://linkedin.com/in/john-doe-123/",
      "http://www.linkedin.com/in/foo?utm=x",
      "https://uk.linkedin.com/in/bar",
    ]) {
      expect(isLinkedinProfileUrl(u)).toBe(true);
    }
  });

  it("rejects non-profile, non-linkedin, and look-alike hosts", () => {
    for (const u of [
      "https://www.linkedin.com/company/acme",
      "https://www.linkedin.com/feed/",
      "https://example.com/in/foo",
      "https://linkedin.com.evil.com/in/foo", // suffix look-alike
      "not a url",
      "javascript:alert(1)",
      "",
    ]) {
      expect(isLinkedinProfileUrl(u)).toBe(false);
    }
  });
});

/** What postgres.js raises on a unique index: SQLSTATE in `code`, plus a severity. */
const rawUniqueViolation = (constraint: string) =>
  Object.assign(new Error(`duplicate key value violates unique constraint "${constraint}"`), {
    name: "PostgresError",
    code: "23505",
    severity: "ERROR",
    constraint_name: constraint,
  });

/**
 * What this code ACTUALLY catches. Every query goes through drizzle, and
 * drizzle wraps the driver error in a `DrizzleQueryError` — `name: "Error"`,
 * no `code`, no `constraint_name`, the real error on `.cause`. Verified against
 * this repo's drizzle 0.44.7 and a live Postgres 17.
 *
 * The first version of these tests used the RAW shape, which no catch block in
 * this app is ever handed. They passed while the retry ladder was dead code:
 * every real collision fell through to the rethrow, so the capture failed
 * outright and lost the job title and location it could have saved.
 */
const uniqueViolation = (constraint: string) =>
  Object.assign(
    new Error('Failed query: update "contacts" set "email" = $1\nparams: jane.doe@acme.com'),
    { cause: rawUniqueViolation(constraint) },
  );

/** A contact matched on the LinkedIn URL whose every fillable field is blank. */
const blankJane = {
  id: "ct_jane",
  jobTitle: null,
  location: null,
  notes: null,
  companyId: null,
  email: null,
  phone: null,
  directPhone: null,
  hqPhone: null,
  doNotCall: false,
};

const jane = (extra: Record<string, unknown> = {}) => ({
  url: "https://www.linkedin.com/in/jane-doe",
  jobTitle: "Head of Ops",
  location: "Dubai",
  actorUserId: "usr_rep",
  ...extra,
});

describe("captureFromLinkedin — fill-blanks collisions on a known contact", () => {
  beforeEach(() => {
    updateContact.mockReset();
    findContactByLinkedin.mockReset().mockResolvedValue(blankJane);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("keeps the non-colliding phone when only the email belongs to someone else", async () => {
    updateContact
      .mockRejectedValueOnce(uniqueViolation("contacts_normalized_email_uq"))
      .mockResolvedValueOnce(undefined);

    const res = await captureFromLinkedin(
      jane({ email: "jane.doe@acme.com", phone: "+971501234567" }),
    );

    expect(res).toMatchObject({ ok: true, alreadyExisted: true, contactId: "ct_jane" });
    expect(res).toHaveProperty("conflicted", ["email"]);
    expect(res).toHaveProperty("filled", ["job title", "location", "phone"]);

    // The retry still carries the mobile — click-to-call and inbound attribution
    // both key off contacts.phone, so dropping it is the expensive mistake.
    const retryPatch = updateContact.mock.calls[1]?.[2] as { email?: string; phone?: string };
    expect(retryPatch.phone).toBe("+971501234567");
    expect(retryPatch.email).toBeUndefined();
  });

  it("keeps the non-colliding email when only the phone belongs to someone else", async () => {
    // The mirror of the case above: the ladder must follow the constraint the
    // error names, not a fixed order, or it drops the good email and then reports
    // the email as the one already taken.
    updateContact
      .mockRejectedValueOnce(uniqueViolation("contacts_normalized_phone_uq"))
      .mockResolvedValueOnce(undefined);

    const res = await captureFromLinkedin(
      jane({ email: "jane.doe@acme.com", phone: "+971501234567" }),
    );

    expect(res).toHaveProperty("conflicted", ["phone"]);
    expect(res).toHaveProperty("filled", ["job title", "location", "email"]);

    const retryPatch = updateContact.mock.calls[1]?.[2] as { email?: string; phone?: string };
    expect(retryPatch.email).toBe("jane.doe@acme.com");
    expect(retryPatch.phone).toBeUndefined();
  });

  it("drops the phone too, and only then, when both identifiers collide", async () => {
    updateContact
      .mockRejectedValueOnce(uniqueViolation("contacts_normalized_email_uq"))
      .mockRejectedValueOnce(uniqueViolation("contacts_normalized_phone_uq"))
      .mockResolvedValueOnce(undefined);

    const res = await captureFromLinkedin(
      jane({ email: "jane.doe@acme.com", phone: "+971501234567" }),
    );

    expect(res).toHaveProperty("conflicted", ["email", "phone"]);
    expect(res).toHaveProperty("filled", ["job title", "location"]);
    expect(updateContact).toHaveBeenCalledTimes(3);
  });

  it("does not write an empty patch when the colliding email was the only fill", async () => {
    updateContact.mockRejectedValueOnce(uniqueViolation("contacts_normalized_email_uq"));

    const res = await captureFromLinkedin({
      url: "https://www.linkedin.com/in/jane-doe",
      email: "jane.doe@acme.com",
      actorUserId: "usr_rep",
    });

    expect(res).toHaveProperty("conflicted", ["email"]);
    expect(res).toHaveProperty("filled", []);
    expect(updateContact).toHaveBeenCalledTimes(1);
  });

  it("rethrows a 23505 on an index dropping an identifier cannot fix", async () => {
    updateContact.mockRejectedValueOnce(uniqueViolation("contacts_linkedin_url_uq"));

    // The constraint name is on `.cause`, not on the message drizzle wraps it
    // in — so assert the error travels up intact rather than that its top-level
    // text happens to mention the index.
    await expect(
      captureFromLinkedin(jane({ email: "jane.doe@acme.com", phone: "+971501234567" })),
    ).rejects.toMatchObject({ cause: { constraint_name: "contacts_linkedin_url_uq" } });
    expect(updateContact).toHaveBeenCalledTimes(1);
  });

  it("rethrows a connection failure instead of reporting a clean capture", async () => {
    // postgres.js builds these as `write ECONNREFUSED db:5432`, code === errno.
    updateContact.mockRejectedValueOnce(
      Object.assign(new Error("write ECONNREFUSED 10.0.0.4:5432"), {
        code: "ECONNREFUSED",
        errno: "ECONNREFUSED",
        address: "10.0.0.4",
      }),
    );

    await expect(
      captureFromLinkedin(jane({ email: "jane.doe@acme.com", phone: "+971501234567" })),
    ).rejects.toThrow(/ECONNREFUSED/);
    expect(updateContact).toHaveBeenCalledTimes(1);
  });
});


it("saves a captured photo for an existing contact and reports the filled field", async () => {
  findContactByLinkedin.mockResolvedValue(blankJane);
  updateContact.mockReset().mockResolvedValue(undefined);
  cacheProfilePhoto.mockResolvedValue(true);
  const result = await captureFromLinkedin(jane({ photoUrl: "https://cdn.example.com/jane.jpg", photoSource: "apollo" }));
  expect(result.ok && result.filled).toContain("profile photo");
  expect(cacheProfilePhoto).toHaveBeenCalledWith(expect.objectContaining({ contactId: "ct_jane", source: "apollo", profileUrl: jane().url }));
  cacheProfilePhoto.mockRejectedValueOnce(new Error("image unavailable"));
  expect((await captureFromLinkedin(jane({ photoUrl: "https://cdn.example.com/gone.jpg" }))).ok).toBe(true);
});


it("keeps the photo on a new capture even when the extension already handled enrichment", async () => {
  findContactByLinkedin.mockResolvedValue(null);
  cacheProfilePhoto.mockResolvedValue(true);
  const result = await captureFromLinkedin(jane({ name: "Jane Doe", photoUrl: "https://cdn.example.com/jane.jpg", providers: ["lusha"] }));
  expect(result).toMatchObject({ ok: true, alreadyExisted: false, contactId: "ct_new", filled: ["profile photo"], creditsCharged: 0 });
});
