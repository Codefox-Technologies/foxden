import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { validateDefinition, type FormDefinition } from "@codefoxai/pampas-core";
import { GET as getDefinition, PUT as putDefinition } from "./forms/[id]/definition/route";
import { POST as postPublish } from "./forms/[id]/publish/route";
import { POST as postPreviewDraft } from "./forms/[id]/preview-draft/route";
import { POST as postDraft } from "../public/forms/[key]/drafts/route";
import { POST as postSubmit } from "../public/drafts/[token]/submit/route";
import {
  restoreVersionAction,
  setCaptchaModeAction,
  setFormPasswordAction,
  unpublishFormAction,
  reopenFormAction,
  updateOriginsAction,
  withdrawVersionAction,
} from "@/app/(admin)/forms/actions";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { verifyPassword } from "@codefox/shared/auth/password.ts";
import { createSession } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { auditEvents, forms, formVersions, responses, users } from "@/lib/db/schema";
import { createEmptyForm, loadPublished } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { newId } from "@/lib/ids";
import { verifyDraftPreviewToken } from "@/lib/responses/preview";
import { resetDb } from "@/lib/test/db";

const activeCookieHeader = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const cookie = activeCookieHeader.value
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name}=`));
      return cookie ? { name, value: cookie.slice(name.length + 1) } : undefined;
    },
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const BASE_URL = "http://localhost:3000";
const ORIGIN = BASE_URL;
const USER_ID = "usr_admin_api";

function request(path: string, cookie?: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  const req = new Request(`${BASE_URL}${path}`, { ...init, headers });
  activeCookieHeader.value = req.headers.get("cookie");
  return req;
}

async function sessionCookie(): Promise<string> {
  await db.insert(users).values({
    id: USER_ID,
    email: "admin-api@example.test",
    name: "Admin API",
    passwordHash: "not-used-in-this-test",
    role: "admin",
  });
  const { token } = await createSession(db, USER_ID, {
    ip: "192.0.2.40",
    userAgent: "pampas-admin-api-test",
  });
  return `${SESSION_COOKIE}=${token}`;
}

async function formFixture() {
  const cookie = await sessionCookie();
  const { formId } = await createEmptyForm({
    name: "Customer survey",
    key: "customer_survey",
    testMode: false,
    createdBy: USER_ID,
  });
  const [form] = await db.select().from(forms).where(eq(forms.id, formId));
  return { cookie, formId, form };
}

function definitionRequest(formId: string, cookie: string, definition: unknown, revision: number) {
  return request(`/api/admin/forms/${formId}/definition`, cookie, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ definition, revision }),
  });
}

function publishRequest(formId: string, cookie: string, mode: "validate" | "publish", revision?: number) {
  return request(`/api/admin/forms/${formId}/publish`, cookie, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // The dialog always sends an explicit retention choice with a publish.
    body: JSON.stringify({ mode, retention: { responseDays: 365, fileDays: 365 }, ...(revision === undefined ? {} : { revision }) }),
  });
}

function validatedDefinition(base: FormDefinition, fields: unknown[]): FormDefinition {
  const result = validateDefinition({ ...base, fields });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.definition;
}

async function publicDraft(formKey = "customer_survey"): Promise<Response> {
  return postDraft(
    new Request(`https://public.test/api/public/forms/${formKey}/drafts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: "{}",
    }),
    { params: Promise.resolve({ key: formKey }) },
  );
}

async function publicSubmit(resumeToken: string): Promise<Response> {
  return postSubmit(
    new Request(`https://public.test/api/public/drafts/${resumeToken}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ answers: {} }),
    }),
    { params: Promise.resolve({ token: resumeToken }) },
  );
}

describe("admin forms API routes", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookieHeader.value = null;
  });

  it("returns 401 without a session cookie", async () => {
    const res = await getDefinition(
      request("/api/admin/forms/missing/definition"),
      { params: Promise.resolve({ id: "missing" }) },
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: "unauthorized" });
  });

  it("mints and audits a form-scoped preview URL for a form that was never published", async () => {
    const { cookie, formId } = await formFixture();
    const preview = await postPreviewDraft(
      request(`/api/admin/forms/${formId}/preview-draft`, cookie, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(preview.status).toBe(200);
    const { url } = await preview.json() as { url: string };
    const parsed = new URL(url);
    expect(parsed.origin).toBe(env().FORMS_ORIGIN);
    expect(parsed.pathname).toBe("/f/customer_survey");
    const token = parsed.searchParams.get("preview");
    expect(token).toBeTruthy();
    expect(verifyDraftPreviewToken(token!, formId)).toBe(true);
    expect(verifyDraftPreviewToken(token!, "frm_other")).toBe(false);

    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "form.preview_draft"));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "form",
      targetId: formId,
      meta: { revision: expect.any(Number) },
    });
    expect(Object.keys(audit.meta)).toEqual(["revision"]);
  });

  it("saves normalized unique HTTPS origins and audits only their count", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await updateOriginsAction(formId, [
      " https://EXAMPLE.com/ ",
      "https://example.com",
      "https://embed.example.test/",
    ]);

    expect(result).toEqual({});
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.allowedOrigins).toEqual([
      "https://example.com",
      "https://embed.example.test",
    ]);
    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(and(
        eq(auditEvents.action, "form.origins_update"),
        eq(auditEvents.targetId, formId),
      ));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "form",
      meta: { count: 2 },
    });
    expect(Object.keys(audit.meta)).toEqual(["count"]);
  });

  it.each([
    ["path", "https://example.com/embed"],
    ["credentials", "https://user:secret@example.com"],
    ["HTTP outside development", "http://example.com"],
  ])("rejects an origin with %s by index without echoing its value", async (_case, invalid) => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await updateOriginsAction(formId, ["https://valid.example", invalid]);

    expect(result).toEqual({ error: "entry 2 is not an origin" });
    expect(result.error).not.toContain(invalid);
    const [unchanged] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(unchanged.allowedOrigins).toEqual([]);
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "form.origins_update"));
    expect(audits).toEqual([]);
  });

  it("rejects more than 20 origin entries", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await updateOriginsAction(
      formId,
      Array.from({ length: 21 }, (_, index) => `https://site-${index}.example`),
    );

    expect(result).toEqual({ error: "Add no more than 20 origins." });
  });

  it("sets a trimmed form password as an argon2id hash and audits only { set: true }", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await setFormPasswordAction(formId, "  hunter42  ");

    expect(result).toEqual({});
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(updated.passwordHash!, "hunter42")).resolves.toBe(true);
    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(and(
        eq(auditEvents.action, "form.password_update"),
        eq(auditEvents.targetId, formId),
      ));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "form",
      meta: { set: true },
    });
    expect(Object.keys(audit.meta)).toEqual(["set"]);
  });

  it("clears the form password on null and audits { set: false }", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;
    await setFormPasswordAction(formId, "hunter42");

    const result = await setFormPasswordAction(formId, null);

    expect(result).toEqual({});
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.passwordHash).toBeNull();
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "form.password_update"))
      .orderBy(auditEvents.at);
    expect(audits.map((event) => event.meta)).toEqual([{ set: true }, { set: false }]);
  });

  it("sets the captcha mode preserving minFillSeconds and audits { mode } only", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;
    await db.update(forms)
      .set({ settings: { antiSpam: { captcha: "off", minFillSeconds: 5 }, retention: { responseDays: 30 } } })
      .where(eq(forms.id, formId));

    const result = await setCaptchaModeAction(formId, "on_signal");

    expect(result).toEqual({});
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.settings).toEqual({
      antiSpam: { captcha: "on_signal", minFillSeconds: 5 },
      retention: { responseDays: 30 },
    });
    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(and(
        eq(auditEvents.action, "form.captcha_mode"),
        eq(auditEvents.targetId, formId),
      ));
    expect(audit).toMatchObject({ actorType: "user", actorId: USER_ID, targetType: "form", meta: { mode: "on_signal" } });
    expect(Object.keys(audit.meta)).toEqual(["mode"]);
  });

  it("rejects a captcha mode outside the enum without writing settings or an audit event", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await setCaptchaModeAction(formId, "sometimes" as "off");

    expect(result.error).toBeTruthy();
    const [unchanged] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(unchanged.settings).toEqual({});
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "form.captcha_mode"))).toEqual([]);
  });

  it("rejects a 4-character password without writing a hash or an audit event", async () => {
    const { cookie, formId } = await formFixture();
    activeCookieHeader.value = cookie;

    const result = await setFormPasswordAction(formId, "abcd");

    expect(result.error).toBeTruthy();
    const [unchanged] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(unchanged.passwordHash).toBeNull();
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "form.password_update"));
    expect(audits).toEqual([]);
  });

  it("GET returns the working definition shape and the forms list route refreshes", async () => {
    const { cookie, formId, form } = await formFixture();
    const versionId = newId("ver");
    await db.insert(formVersions).values({
      id: versionId,
      formId,
      number: 4,
      definition: form.workingDefinition,
    });
    await db
      .update(forms)
      .set({ status: "published", publishedVersionId: versionId })
      .where(eq(forms.id, formId));

    const res = await getDefinition(
      request(`/api/admin/forms/${formId}/definition`, cookie),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      definition: form.workingDefinition,
      revision: 1,
      status: "published",
      keysLocked: false,
      publishedVersionNumber: 4,
      retention: null,
    });
  });

  it("PUT with the current revision updates the definition and bumps the revision", async () => {
    const { cookie, formId, form } = await formFixture();
    const definition = {
      ...form.workingDefinition,
      screens: {
        ...form.workingDefinition.screens,
        thankYou: { title: "Saved" },
      },
    };

    const res = await putDefinition(
      definitionRequest(formId, cookie, definition, form.definitionRevision),
      { params: Promise.resolve({ id: formId }) },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revision: 2, cssReport: [] });
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.definitionRevision).toBe(2);
    expect(updated.workingDefinition.screens.thankYou.title).toBe("Saved");
  });

  it("sanitises custom CSS before PUT stores it and reports stripped constructs", async () => {
    const { cookie, formId, form } = await formFixture();
    const definition = {
      ...form.workingDefinition,
      theme: {
        ...form.workingDefinition.theme,
        customCss: '@import "https://evil.example/theme.css";\n.card { color: red; }',
      },
    };

    const res = await putDefinition(
      definitionRequest(formId, cookie, definition, form.definitionRevision),
      { params: Promise.resolve({ id: formId }) },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      revision: 2,
      cssReport: [{ at: "1:1", reason: "import" }],
    });
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.workingDefinition.theme.customCss).not.toContain("@import");
    expect(updated.workingDefinition.theme.customCss).toContain(".pf-form .card { color: red; }");
  });

  it("PUT audits form.definition_update under the user, once per sitting of autosaves", async () => {
    const { cookie, formId, form } = await formFixture();
    const definition = { ...form.workingDefinition, screens: { ...form.workingDefinition.screens, thankYou: { title: "Saved" } } };
    for (const revision of [1, 2, 3]) {
      const res = await putDefinition(definitionRequest(formId, cookie, definition, revision), { params: Promise.resolve({ id: formId }) });
      expect(res.status).toBe(200);
    }
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "form.definition_update"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "user", actorId: USER_ID, targetType: "form", targetId: formId });
    expect(audits[0].meta).toEqual({ revision: 2, fields: 0, fieldsAdded: 0, fieldsRemoved: 0, pages: 1 });
  });

  it("PUT with a revision past int4 is a 409, not a 500", async () => {
    const { cookie, formId, form } = await formFixture();
    const res = await putDefinition(
      definitionRequest(formId, cookie, form.workingDefinition, 3_000_000_000),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "revision_conflict", revision: 1 });
  });

  it("PUT with a stale revision returns the current revision and leaves the row untouched", async () => {
    const { cookie, formId, form } = await formFixture();
    const before = (await db.select().from(forms).where(eq(forms.id, formId)))[0];
    const definition = {
      ...form.workingDefinition,
      screens: {
        ...form.workingDefinition.screens,
        thankYou: { title: "Must not save" },
      },
    };

    const res = await putDefinition(
      definitionRequest(formId, cookie, definition, form.definitionRevision + 1),
      { params: Promise.resolve({ id: formId }) },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "revision_conflict", revision: 1 });
    const [after] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(after).toEqual(before);
  });

  it("PUT with an invalid definition returns issues and leaves the row untouched", async () => {
    const { cookie, formId, form } = await formFixture();
    const before = (await db.select().from(forms).where(eq(forms.id, formId)))[0];
    const definition = {
      ...form.workingDefinition,
      fields: [
        { id: "field_1", key: "duplicate", type: "short_text", label: "First", pageId: "p1" },
        { id: "field_2", key: "duplicate", type: "short_text", label: "Second", pageId: "p1" },
      ],
    };

    const res = await putDefinition(
      definitionRequest(formId, cookie, definition, form.definitionRevision),
      { params: Promise.resolve({ id: formId }) },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("definition_invalid");
    expect(body.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: "fields.1.key",
        code: "duplicate_key",
        message: expect.any(String),
      }),
    ]));
    const [after] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(after).toEqual(before);
  });

  it("locks keys only after a non-test response exists without blocking PUT", async () => {
    const { cookie, formId, form } = await formFixture();
    const versionId = newId("ver");
    await db.insert(formVersions).values({
      id: versionId,
      formId,
      number: 1,
      definition: form.workingDefinition,
    });
    await db.insert(responses).values({
      id: newId("rsp"),
      formId,
      versionId,
      status: "submitted",
      resumeTokenHash: "test-response",
      testMode: true,
    });

    const testOnly = await getDefinition(
      request(`/api/admin/forms/${formId}/definition`, cookie),
      { params: Promise.resolve({ id: formId }) },
    );
    expect((await testOnly.json()).keysLocked).toBe(false);

    await db.insert(responses).values({
      id: newId("rsp"),
      formId,
      versionId,
      status: "submitted",
      resumeTokenHash: "live-response",
      testMode: false,
    });
    const locked = await getDefinition(
      request(`/api/admin/forms/${formId}/definition`, cookie),
      { params: Promise.resolve({ id: formId }) },
    );
    expect((await locked.json()).keysLocked).toBe(true);

    const definition = {
      ...form.workingDefinition,
      screens: {
        ...form.workingDefinition.screens,
        thankYou: { title: "Still saves" },
      },
    };
    const saved = await putDefinition(
      definitionRequest(formId, cookie, definition, form.definitionRevision),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ revision: 2, cssReport: [] });
  });

  it("validates a publish with its diff and in-flight draft count, then publishes v2", async () => {
    const { cookie, formId, form } = await formFixture();
    const first = await postPublish(
      publishRequest(formId, cookie, "publish"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ versionId: expect.any(String), number: 1 });

    const draftResponse = await publicDraft();
    expect(draftResponse.status).toBe(201);
    const draft = await draftResponse.json() as { resumeToken: string };
    expect(draft.resumeToken).toBeTruthy();

    const nextDefinition = validatedDefinition(form.workingDefinition, [{
      id: "field_added",
      key: "new_question",
      type: "short_text",
      label: "New question",
      pageId: "p1",
    }]);
    await db.update(forms).set({ workingDefinition: nextDefinition }).where(eq(forms.id, formId));

    const validation = await postPublish(
      publishRequest(formId, cookie, "validate"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(validation.status).toBe(200);
    expect(await validation.json()).toEqual({
      ok: true,
      changed: true,
      diff: expect.objectContaining({
        fieldsAdded: [{
          id: "field_added",
          key: "new_question",
          label: "New question",
          type: "short_text",
        }],
      }),
      liveWithdrawn: false,
      draftsInFlight: 1,
      nextVersion: 2,
      warnings: [],
      revision: expect.any(Number),
    });

    const published = await postPublish(
      publishRequest(formId, cookie, "publish"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(published.status).toBe(200);
    const second = await published.json() as { versionId: string; number: number };
    expect(second.number).toBe(2);
    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.publishedVersionId).toBe(second.versionId);
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, formId))).toHaveLength(2);
  });

  it("refuses a publish whose reviewed revision is stale with 409 draft_changed, and publishes the current one", async () => {
    const { cookie, formId } = await formFixture();
    const params = { params: Promise.resolve({ id: formId }) };
    const preview = await (await postPublish(publishRequest(formId, cookie, "validate"), params)).json() as { revision: number };
    await db.update(forms).set({ definitionRevision: preview.revision + 1 }).where(eq(forms.id, formId));

    const stale = await postPublish(publishRequest(formId, cookie, "publish", preview.revision), params);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      code: "draft_changed",
      message: "The form changed since you reviewed it. Review it again.",
    });
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, formId))).toHaveLength(0);

    const current = await postPublish(publishRequest(formId, cookie, "publish", preview.revision + 1), params);
    expect(current.status).toBe(200);
  });

  it("returns validation issues at 200 in validate mode and 422 in publish mode", async () => {
    const { cookie, formId, form } = await formFixture();
    const invalid = {
      ...form.workingDefinition,
      fields: [
        { id: "field_1", key: "same", type: "short_text", label: "First", pageId: "p1" },
        { id: "field_2", key: "same", type: "short_text", label: "Second", pageId: "p1" },
      ],
    } as unknown as FormDefinition;
    await db.update(forms).set({ workingDefinition: invalid }).where(eq(forms.id, formId));

    const validation = await postPublish(
      publishRequest(formId, cookie, "validate"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(validation.status).toBe(200);
    expect(await validation.json()).toEqual({ issues: expect.arrayContaining([
      expect.objectContaining({ code: "duplicate_key", path: "fields.1.key" }),
    ]) });

    const publication = await postPublish(
      publishRequest(formId, cookie, "publish"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(publication.status).toBe(422);
    expect(await publication.json()).toEqual({
      code: "definition_invalid",
      issues: expect.arrayContaining([expect.objectContaining({ code: "duplicate_key" })]),
    });
  });

  it("warns without blocking when PII fields have no privacy URL", async () => {
    const { cookie, formId, form } = await formFixture();
    const withEmail = validatedDefinition(form.workingDefinition, [{
      id: "email_field",
      key: "email_address",
      type: "email",
      label: "Email address",
      pageId: "p1",
    }]);
    await db.update(forms).set({ workingDefinition: withEmail }).where(eq(forms.id, formId));

    const warning = await postPublish(
      publishRequest(formId, cookie, "validate"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(warning.status).toBe(200);
    expect((await warning.json()).warnings).toEqual(["privacy_url_missing"]);

    await db.update(forms).set({
      workingDefinition: {
        ...withEmail,
        settings: {
          ...withEmail.settings,
          privacy: { ...withEmail.settings.privacy, url: "https://example.test/privacy" },
        },
      },
    }).where(eq(forms.id, formId));

    const clear = await postPublish(
      publishRequest(formId, cookie, "validate"),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(clear.status).toBe(200);
    expect((await clear.json()).warnings).toEqual([]);
  });

  it("maps a missing or malformed retention choice to 422 { code } at the publish route", async () => {
    const { cookie, formId } = await formFixture();
    const missing = await postPublish(
      request(`/api/admin/forms/${formId}/publish`, cookie, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "publish" }),
      }),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ code: "retention_required" });

    const invalid = await postPublish(
      request(`/api/admin/forms/${formId}/publish`, cookie, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "publish", retention: { responseDays: 30, fileDays: 60 } }),
      }),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({ code: "retention_invalid" });
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, formId))).toEqual([]);
  });

  it("unpublishes without unpinning the version, blocks new drafts, and lets an existing draft submit", async () => {
    const { cookie, formId } = await formFixture();
    const version = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const created = await publicDraft();
    expect(created.status).toBe(201);
    const { resumeToken } = await created.json() as { resumeToken: string };

    activeCookieHeader.value = cookie;
    await unpublishFormAction(formId);
    const [closed] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(closed.status).toBe("closed");
    expect(closed.publishedVersionId).toBe(version.versionId);
    expect((await loadPublished("customer_survey"))?.version.id).toBe(version.versionId);

    const submitted = await publicSubmit(resumeToken);
    expect(submitted.status).toBe(201);
    const refused = await publicDraft();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ code: "form_closed" });
    expect((await db.select().from(responses).where(eq(responses.versionId, version.versionId)))[0].status).toBe("submitted");
  });

  it("withdraws a version so its in-flight draft fails with version_withdrawn", async () => {
    const { cookie, formId } = await formFixture();
    const version = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const created = await publicDraft();
    const { resumeToken } = await created.json() as { resumeToken: string };

    activeCookieHeader.value = cookie;
    await withdrawVersionAction(formId, version.versionId);
    const submitted = await publicSubmit(resumeToken);
    expect(submitted.status).toBe(410);
    expect(await submitted.json()).toEqual({ code: "version_withdrawn" });

    // Withdrawing the live version closes the form, and Reopen will not bring the withdrawn version back.
    expect((await db.select({ status: forms.status }).from(forms).where(eq(forms.id, formId)))[0].status).toBe("closed");
    expect(await reopenFormAction(formId)).toEqual({ error: expect.stringContaining("not withdrawn") });
    expect((await db.select({ status: forms.status }).from(forms).where(eq(forms.id, formId)))[0].status).toBe("closed");
  });

  it("restores an immutable version into the working copy and bumps the revision", async () => {
    const { cookie, formId, form } = await formFixture();
    const version = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const changed = validatedDefinition(form.workingDefinition, [{
      id: "temporary",
      key: "temporary",
      type: "long_text",
      label: "Temporary",
      pageId: "p1",
    }]);
    const saved = await putDefinition(
      definitionRequest(formId, cookie, changed, form.definitionRevision),
      { params: Promise.resolve({ id: formId }) },
    );
    expect(await saved.json()).toEqual({ revision: 2, cssReport: [] });

    activeCookieHeader.value = cookie;
    await restoreVersionAction(formId, version.versionId);
    const [restored] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(restored.workingDefinition).toEqual(form.workingDefinition);
    expect(restored.definitionRevision).toBe(3);
  });

  it("closes uploads on v1 when v2 removes its file-upload field", async () => {
    const { formId, form } = await formFixture();
    const withUpload = validatedDefinition(form.workingDefinition, [{
      id: "documents",
      key: "documents",
      type: "file_upload",
      label: "Documents",
      pageId: "p1",
    }]);
    await db.update(forms).set({ workingDefinition: withUpload }).where(eq(forms.id, formId));
    const first = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.update(forms).set({ workingDefinition: form.workingDefinition }).where(eq(forms.id, formId));
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    const [previous] = await db.select().from(formVersions).where(eq(formVersions.id, first.versionId));
    expect(previous.uploadsClosedAt).toBeInstanceOf(Date);
  });
});
