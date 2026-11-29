import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { forms, instanceSettings, responses } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { mintPreviewToken } from "@/lib/responses/preview";
import contact from "../../../templates/contact.json";
import { GET as getForm, OPTIONS as optionsForm } from "./forms/[key]/route";
import { POST as postDraft, OPTIONS as optionsDrafts } from "./forms/[key]/drafts/route";
import { POST as postPassword } from "./forms/[key]/password/route";
import { PUT as putDraft } from "./drafts/[token]/route";
import { POST as postSubmit } from "./drafts/[token]/submit/route";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { mintPasswordProof } from "@/lib/responses/password-gate";

const ORIGIN = "http://localhost:3000";
const good = { name: "Ada", email: "ada@example.com", reason: "build", message: "hi" };

async function published(definition: typeof contact = contact) {
  const { formId } = await importDefinition(definition, { key: "contact", name: "Contact", dev: true });
  const version = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return { formId, ...version };
}

async function draft() {
  const created = await postDraft(
    new Request("https://x/api/public/forms/contact/drafts", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: "{}" }),
    { params: Promise.resolve({ key: "contact" }) },
  );
  const { resumeToken } = await created.json();
  return resumeToken as string;
}

describe("public API routes", () => {
  beforeEach(async () => {
    await resetDb();
    await db.update(instanceSettings)
      .set({ orgName: null, operatorContact: null })
      .where(eq(instanceSettings.id, "default"));
  });

  it("GET /forms/{key} returns the published definition with cache headers", async () => {
    await published({ ...contact, settings: { ...contact.settings, privacy: { url: "https://example.com/privacy" } } });
    const res = await getForm(new Request("https://x/api/public/forms/contact"), { params: Promise.resolve({ key: "contact" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("vary")).toBe("origin");
    const body = await res.json();
    expect(body.key).toBe("contact");
    expect(body.versionNumber).toBe(1);
    expect(body.closed).toBe(false);
    expect(body.honeypot).toMatch(/^hp_[0-9a-f]{12}$/);
    expect(body.disclosure).toEqual({
      text: expect.stringContaining(`This form is operated by ${env().ORG_NAME}`),
      privacyUrl: "https://example.com/privacy",
    });
    expect(body.disclosure.text).toContain("Answers are kept for 365 days.");
    expect(body.disclosure.text).toContain("Marketing tags from the link you followed are recorded.");
  });

  it("a rate-limited submit answers 429 with RateLimit-* and Retry-After headers", async () => {
    await published();
    const req = () =>
      new Request("https://x/api/public/drafts/bogus/submit", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "198.51.100.77" },
        body: JSON.stringify({ answers: {} }),
      });
    for (let i = 0; i < 30; i++) {
      const res = await postSubmit(req(), { params: Promise.resolve({ token: "bogus" }) });
      expect(res.status).toBe(404); // burns a token even on a dead draft
    }
    const limited = await postSubmit(req(), { params: Promise.resolve({ token: "bogus" }) });
    expect(limited.status).toBe(429);
    expect((await limited.json()).code).toBe("rate_limited");
    expect(limited.headers.get("ratelimit-limit")).toBe("30");
    expect(limited.headers.get("ratelimit-remaining")).toBe("0");
    expect(Number(limited.headers.get("ratelimit-reset"))).toBeGreaterThan(0);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("GET /forms/{key} reports closed with the message once responseLimit is reached, and drafts refuse with 409", async () => {
    const def = { ...contact, settings: { ...contact.settings, closing: { responseLimit: 1, closedMessage: "Full up." } } };
    const { formId } = await importDefinition(def, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const resumeToken = await draft();
    // Filled like a person, so the fill-time signal stays quiet: a response flagged as spam does not count.
    await sql`UPDATE responses SET started_at = now() - interval '1 hour'`;
    const submitted = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: good }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(submitted.status).toBe(201);

    const res = await getForm(new Request("https://x/api/public/forms/contact"), { params: Promise.resolve({ key: "contact" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.closed).toBe(true);
    expect(body.closedMessage).toBe("Full up.");

    const refused = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: "{}" }),
      { params: Promise.resolve({ key: "contact" }) },
    );
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe("form_closed");
  });

  it("GET /forms/{key} still varies on Origin, but skips cache-control, on a 404", async () => {
    const res = await getForm(new Request("https://x/api/public/forms/missing"), { params: Promise.resolve({ key: "missing" }) });
    expect(res.status).toBe(404);
    expect(res.headers.get("vary")).toBe("origin");
    expect(res.headers.get("cache-control")).toBeNull();
  });

  it("POST /forms/{key}/drafts rejects a missing Origin, accepts an allowed one, echoes it in CORS headers", async () => {
    await published();
    const noOrigin = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      { params: Promise.resolve({ key: "contact" }) },
    );
    expect(noOrigin.status).toBe(403);
    expect((await noOrigin.json()).code).toBe("origin_not_allowed");

    const withOrigin = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: "{}" }),
      { params: Promise.resolve({ key: "contact" }) },
    );
    expect(withOrigin.status).toBe(201);
    expect(withOrigin.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const draftBody = await withOrigin.json();
    expect(draftBody.resumeToken).toBeTruthy();
  });

  it("creates a test draft for a valid preview token and ignores an invalid token", async () => {
    const { formId, versionId } = await published();
    const token = mintPreviewToken(formId, versionId);
    const valid = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ preview: token }),
      }),
      { params: Promise.resolve({ key: "contact" }) },
    );
    expect(valid.status).toBe(201);
    const validBody = await valid.json() as { responseId: string; testMode: boolean };
    expect(validBody.testMode).toBe(true);
    const [testResponse] = await db
      .select()
      .from(responses)
      .where(eq(responses.id, validBody.responseId));
    expect(testResponse.testMode).toBe(true);

    const invalid = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ preview: `${token}invalid` }),
      }),
      { params: Promise.resolve({ key: "contact" }) },
    );
    expect(invalid.status).toBe(201);
    const invalidBody = await invalid.json() as { responseId: string; testMode: boolean };
    expect(invalidBody.testMode).toBe(false);
    const [normalResponse] = await db
      .select()
      .from(responses)
      .where(eq(responses.id, invalidBody.responseId));
    expect(normalResponse.testMode).toBe(false);
  });

  it("accepts a draft from a form's allowed origin and echoes it in CORS headers", async () => {
    const { formId } = await published();
    await db
      .update(forms)
      .set({ allowedOrigins: ["https://example.com"] })
      .where(eq(forms.id, formId));

    const response = await postDraft(
      new Request("https://x/api/public/forms/contact/drafts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://example.com",
        },
        body: "{}",
      }),
      { params: Promise.resolve({ key: "contact" }) },
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://example.com");
  });

  it("OPTIONS only echoes an allowed origin; a foreign origin gets a bare 204", async () => {
    await published();
    const allowed = await optionsDrafts(new Request("https://x/api/public/forms/contact/drafts", { method: "OPTIONS", headers: { origin: ORIGIN } }), { params: Promise.resolve({ key: "contact" }) });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);

    const foreign = await optionsDrafts(new Request("https://x/api/public/forms/contact/drafts", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), { params: Promise.resolve({ key: "contact" }) });
    expect(foreign.status).toBe(204);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();

    // GET's own OPTIONS is gated the same way, even though the GET response itself is open.
    const formOptions = await optionsForm(new Request("https://x/api/public/forms/contact", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), { params: Promise.resolve({ key: "contact" }) });
    expect(formOptions.status).toBe(204);
    expect(formOptions.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("ignores a forged top-level 'error' field in the request body", async () => {
    await published();
    const resumeToken = await draft();
    const res = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ error: "pwned", answers: good }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.rightsToken).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("pwned");
  });

  it("rejects a submit body without a well-formed answers object", async () => {
    await published();
    const resumeToken = await draft();
    for (const bad of ["{}", '{"answers":null}']) {
      const res = await postSubmit(
        new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: bad }),
        { params: Promise.resolve({ token: resumeToken }) },
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("invalid_body");
    }
  });

  it("PUT /drafts/{token} rejects a malformed body", async () => {
    await published();
    const resumeToken = await draft();
    const res = await putDraft(
      new Request(`https://x/api/public/drafts/${resumeToken}`, { method: "PUT", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: null, currentPageId: "p1", updatedAt: new Date().toISOString() }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_body");
  });

  it("PUT saves a draft, POST submit validates server-side, rejects tampering without echoing values, caps a hostile fieldId, and is idempotent", async () => {
    await published();
    const resumeToken = await draft();

    const saved = await putDraft(
      new Request(`https://x/api/public/drafts/${resumeToken}`, { method: "PUT", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: { name: "A" }, currentPageId: "p1", updatedAt: new Date().toISOString() }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(saved.status).toBe(200);
    expect((await saved.json()).updatedAt).toBeTruthy();

    const bad = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: { ...good, email: "not-an-email" } }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(bad.status).toBe(400);
    const badBody = await bad.json();
    expect(badBody).toEqual({ code: "invalid_email", issues: [{ fieldId: "email", code: "invalid_email" }] });
    expect(JSON.stringify(badBody)).not.toContain("value");
    expect(JSON.stringify(badBody)).not.toContain("not-an-email");

    // an oversized fieldId (from a hostile `unknown_field` key) is capped to 64 chars in the response body
    const longKey = "z".repeat(200);
    const capped = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: { ...good, [longKey]: 1 } }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(capped.status).toBe(400);
    const cappedBody = await capped.json();
    expect(cappedBody.code).toBe("unknown_field");
    expect(cappedBody.issues[0].fieldId).toHaveLength(64);

    const ok = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: good }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(ok.status).toBe(201);
    const okBody = await ok.json();
    expect(okBody.rightsToken).toBeTruthy();

    const again = await postSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: good }) }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(again.status).toBe(200);
    const againBody = await again.json();
    expect(againBody.rightsToken).toBe(okBody.rightsToken);
  });

  describe("password gate", () => {
    // Hash set directly (same idiom as the allowedOrigins tests above) — the Task 9
    // action itself is covered in admin.int.test.ts and needs the auth-cookie mocks.
    async function gated() {
      const { formId, versionId } = await published();
      const passwordHash = await hashPassword("hunter42");
      await db.update(forms).set({ passwordHash }).where(eq(forms.id, formId));
      return { formId, versionId, passwordHash };
    }

    const params = { params: Promise.resolve({ key: "contact" }) };
    const passwordReq = (body: unknown, ip: string) =>
      new Request("https://x/api/public/forms/contact/password", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip },
        body: JSON.stringify(body),
      });
    const draftReq = (body: string) =>
      new Request("https://x/api/public/forms/contact/drafts", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body });

    it("GET without a proof answers 401 password_required and leaks neither definition nor closed state", async () => {
      await gated();
      const res = await getForm(new Request("https://x/api/public/forms/contact", { headers: { origin: ORIGIN } }), params);
      expect(res.status).toBe(401);
      expect(res.headers.get("vary")).toBe("origin");
      expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const body = await res.json();
      expect(body.code).toBe("password_required");
      expect(body).not.toHaveProperty("definition");
      expect(body).not.toHaveProperty("closed");
      expect(body).not.toHaveProperty("closedMessage");
      expect(body).not.toHaveProperty("honeypot"); // the honeypot name rides the gated payload only
    });

    it("POST /password refuses a wrong password with 403 and mints a proof that opens the private, uncached definition", async () => {
      await gated();
      const wrong = await postPassword(passwordReq({ password: "not-it-at-all" }, "203.0.113.1"), params);
      expect(wrong.status).toBe(403);
      expect((await wrong.json()).code).toBe("password_incorrect");

      const right = await postPassword(passwordReq({ password: "hunter42" }, "203.0.113.1"), params);
      expect(right.status).toBe(200);
      const { pw, expiresAt } = await right.json() as { pw: string; expiresAt: string };
      expect(pw).toMatch(/^\d+\.[A-Za-z0-9_-]+$/);
      expect(new Date(expiresAt).getTime()).toBe(Number(pw.split(".")[0]));

      const res = await getForm(new Request("https://x/api/public/forms/contact", { headers: { origin: ORIGIN, "x-pampas-pw": pw } }), params);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, max-age=0");
      const body = await res.json();
      expect(body.passwordProtected).toBe(true);
      expect(body.definition).toBeTruthy();
      expect(body.closed).toBe(false);
      expect(body.honeypot).toMatch(/^hp_[0-9a-f]{12}$/);
    });


    it("trims the submitted password before verify — set-side trims too, so a stray space never locks anyone out", async () => {
      await gated(); // stores hash("hunter42") — exactly what the set action keeps for "hunter42 "
      const spaced = await postPassword(passwordReq({ password: "  hunter42  " }, "203.0.113.9"), params);
      expect(spaced.status).toBe(200);
      expect((await spaced.json()).pw).toMatch(/^\d+\.[A-Za-z0-9_-]+$/);
      const bare = await postPassword(passwordReq({ password: "hunter42" }, "203.0.113.9"), params);
      expect(bare.status).toBe(200);
    });

    it("POST /password on an unprotected form answers 400 not_password_protected", async () => {
      await published();
      const res = await postPassword(passwordReq({ password: "whatever-99" }, "203.0.113.2"), params);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("not_password_protected");
    });

    it("createDraft refuses without a proof (401) and creates the draft with one", async () => {
      const { formId, passwordHash } = await gated();
      const refused = await postDraft(draftReq("{}"), params);
      expect(refused.status).toBe(401);
      expect((await refused.json()).code).toBe("password_required");

      const ok = await postDraft(draftReq(JSON.stringify({ pw: mintPasswordProof(formId, passwordHash) })), params);
      expect(ok.status).toBe(201);
      expect((await ok.json()).resumeToken).toBeTruthy();
    });

    it("a draft minted with a valid proof still submits after the password changes; the old proof refuses all NEW access", async () => {
      const { formId, passwordHash } = await gated();
      const oldProof = mintPasswordProof(formId, passwordHash);
      const created = await postDraft(draftReq(JSON.stringify({ pw: oldProof })), params);
      expect(created.status).toBe(201);
      const { resumeToken } = await created.json() as { resumeToken: string };

      await db.update(forms).set({ passwordHash: await hashPassword("a-new-password") }).where(eq(forms.id, formId));

      const gatedGet = await getForm(new Request("https://x/api/public/forms/contact", { headers: { origin: ORIGIN, "x-pampas-pw": oldProof } }), params);
      expect(gatedGet.status).toBe(401);
      const refused = await postDraft(draftReq(JSON.stringify({ pw: oldProof })), params);
      expect(refused.status).toBe(401);

      const submitted = await postSubmit(
        new Request(`https://x/api/public/drafts/${resumeToken}/submit`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ answers: good }) }),
        { params: Promise.resolve({ token: resumeToken }) },
      );
      expect(submitted.status).toBe(201);
    });

    it("rate-limits the 11th password attempt from one IP inside a minute", async () => {
      await gated();
      for (let i = 0; i < 10; i++) {
        const res = await postPassword(passwordReq({ password: "wrong-guess" }, "203.0.113.99"), params);
        expect(res.status).toBe(403);
      }
      const eleventh = await postPassword(passwordReq({ password: "wrong-guess" }, "203.0.113.99"), params);
      expect(eleventh.status).toBe(429);
      expect((await eleventh.json()).code).toBe("rate_limited");
    });
  });
});
