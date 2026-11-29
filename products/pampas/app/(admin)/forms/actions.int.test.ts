import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { validateDefinition } from "@codefoxai/pampas-core";
import { createFromTemplateAction, deleteFormAction, generateFormAction, reopenFormAction, setOgImageAction, unpublishFormAction, updateHeadHtmlAction } from "./actions";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { aiRuns, auditEvents, forms, sessions, users } from "@/lib/db/schema";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";
import { env } from "@/lib/config/env";
import { createEmptyForm } from "@/lib/forms/service";
import { HEAD_HTML_MAX_BYTES } from "@/lib/head-html/stamp";
import { sanitizeCss } from "@/lib/sanitize/css";
import { resetDb } from "@/lib/test/db";
import { loadTemplate } from "@/lib/templates/registry";

const activeCookie = vi.hoisted(() => ({ value: null as string | null }));
const generateDefinitionStub = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ai/generate", () => ({ generateDefinition: generateDefinitionStub }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const cookie = activeCookie.value
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name}=`));
      return cookie ? { name, value: cookie.slice(name.length + 1) } : undefined;
    },
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const USER_ID = "usr_template_action";

describe("generateFormAction", () => {
  beforeEach(async () => {
    await resetDb();
    generateDefinitionStub.mockReset();
    await db.insert(users).values({
      id: USER_ID,
      email: "template-admin@example.test",
      name: "Template Admin",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });

  it("records one generate run with the model usage after importing the form", async () => {
    const template = await loadTemplate("contact");
    generateDefinitionStub.mockResolvedValue({
      ok: true,
      definition: template.definition,
      notes: ["Generated from the description."],
      dropped: 0,
      detail: {
        model: "stub-best",
        tier: "best",
        latencyMs: 25,
        usage: { inputTokens: 17, outputTokens: 9 },
      },
    });
    const formData = new FormData();
    formData.set("name", "Generated contact form");
    formData.set("key", "generated_contact_form");
    formData.set("prompt", "Collect customer enquiries");

    const result = await generateFormAction({}, formData);

    expect(result.error).toBeUndefined();
    const rows = await db.select().from(aiRuns).where(eq(aiRuns.formId, result.formId!));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      feature: "generate",
      responseIds: [],
      responsesRevision: 1,
      model: "stub-best",
      tier: "best",
      inputTokens: 17,
      outputTokens: 9,
      latencyMs: 25,
      output: { ok: true, dropped: 0, notes: ["Generated from the description."] },
    });
  });
});

describe("createFromTemplateAction", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({
      id: USER_ID,
      email: "template-admin@example.test",
      name: "Template Admin",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });

  it("numbers the suggested key past one already taken, and uses a typed key as given", async () => {
    const first = await createFromTemplateAction("feedback", "Feedback");
    const second = await createFromTemplateAction("feedback", "Feedback");
    expect(second.error).toBeUndefined();
    const [made] = await db.select({ key: forms.key }).from(forms).where(eq(forms.id, second.formId!));
    expect(made!.key).toBe("feedback_2");
    expect(first.formId).not.toBe(second.formId);
    expect((await createFromTemplateAction("feedback", "Feedback", "feedback")).error).toBe("That form key is already in use.");
    const typed = await createFromTemplateAction("feedback", "Feedback", "my_feedback");
    const [mine] = await db.select({ key: forms.key }).from(forms).where(eq(forms.id, typed.formId!));
    expect(mine!.key).toBe("my_feedback");
  });

  it("creates an audited draft from the sanitised template definition", async () => {
    const result = await createFromTemplateAction("nps", "Q3 NPS");
    expect(result.error).toBeUndefined();
    expect(result.formId).toBeTypeOf("string");

    const [created] = await db.select().from(forms).where(eq(forms.id, result.formId!));
    const template = await loadTemplate("nps");
    const validated = validateDefinition(template.definition);
    if (!validated.ok) throw new Error("NPS template did not validate");
    const config = env();
    const sanitised = sanitizeCss(validated.definition.theme.customCss, [
      config.FORMS_ORIGIN,
      config.BASE_URL,
    ]);

    expect(created).toMatchObject({ name: "Q3 NPS", key: "q3_nps", status: "draft" });
    expect(created.workingDefinition).toEqual({
      ...validated.definition,
      theme: { ...validated.definition.theme, customCss: sanitised.css },
    });

    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, result.formId!));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      action: "form.create",
      targetType: "form",
      meta: { template: "nps" },
    });
  });
});

async function headHtmlFixture(role: "admin" | "member") {
  const userId = `usr_head_html_${role}`;
  await db.insert(users).values({
    id: userId,
    email: `head-html-${role}@example.test`,
    name: `Head HTML ${role}`,
    passwordHash: "not-used-in-this-test",
    role,
  });
  const { token } = await createSession(db, userId, {});
  activeCookie.value = `${SESSION_COOKIE}=${token}`;
  const { formId } = await createEmptyForm({
    name: "Head HTML form",
    key: `head_html_${role}`,
    testMode: false,
    createdBy: userId,
  });
  return { formId, sessionId: sha256Hex(token), userId };
}

async function stampFreshReauth(sessionId: string): Promise<void> {
  await db
    .update(sessions)
    .set({ reauthAt: new Date() })
    .where(eq(sessions.id, sessionId));
}

describe("updateHeadHtmlAction", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookie.value = null;
  });

  it("refuses a member actor without writing the form or an audit", async () => {
    const { formId } = await headHtmlFixture("member");

    expect(await updateHeadHtmlAction(formId, {
      html: '<script src="https://scripts.example/widget.js"></script>',
      hosts: ["https://scripts.example"],
      mode: "immediate",
    })).toEqual({ error: "forbidden" });

    const [unchanged] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(unchanged.customHeadHtml).toBeNull();
    expect(unchanged.customHeadHosts).toEqual([]);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "form.head_html_update"))).toEqual([]);
  });

  it("requires a fresh password step-up before writing", async () => {
    const { formId } = await headHtmlFixture("admin");

    expect(await updateHeadHtmlAction(formId, {
      html: '<script src="https://scripts.example/widget.js"></script>',
      hosts: ["https://scripts.example"],
      mode: "immediate",
    })).toEqual({ error: "reauth_required" });

    const [unchanged] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(unchanged.customHeadHtml).toBeNull();
    expect(unchanged.customHeadHosts).toEqual([]);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "form.head_html_update"))).toEqual([]);
  });

  it("writes HTML, normalized hosts, mode, and one flat hash-diff audit", async () => {
    const { formId, sessionId, userId } = await headHtmlFixture("admin");
    const htmlBefore = '<meta name="source" content="café">';
    const htmlAfter = '<script src="https://scripts.example/widget.js"></script>';
    await db.update(forms).set({
      customHeadHtml: htmlBefore,
      customHeadHosts: ["https://old.example"],
      settings: { retention: { responseDays: 30 }, headHtml: { mode: "immediate" } },
    }).where(eq(forms.id, formId));
    await stampFreshReauth(sessionId);

    expect(await updateHeadHtmlAction(formId, {
      html: htmlAfter,
      hosts: [" https://SCRIPTS.example/ ", "https://scripts.example"],
      mode: "after_welcome",
    })).toEqual({ ok: true });

    const [updated] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(updated.customHeadHtml).toBe(htmlAfter);
    expect(updated.customHeadHosts).toEqual(["https://scripts.example"]);
    expect(updated.settings).toEqual({
      retention: { responseDays: 30 },
      headHtml: { mode: "after_welcome" },
    });

    const audits = await db.select().from(auditEvents)
      .where(eq(auditEvents.action, "form.head_html_update"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "user",
      actorId: userId,
      action: "form.head_html_update",
      targetType: "form",
      targetId: formId,
      meta: {
        bytesBefore: new TextEncoder().encode(htmlBefore).byteLength,
        bytesAfter: new TextEncoder().encode(htmlAfter).byteLength,
        sha256Before: sha256Hex(htmlBefore),
        sha256After: sha256Hex(htmlAfter),
        hostsBefore: 1,
        hostsAfter: 1,
        hostsList: "https://scripts.example",
      },
    });
    expect(Object.values(audits[0].meta).every((item) =>
      item === null || ["string", "number", "boolean"].includes(typeof item)
    )).toBe(true);
  });

  it("rejects oversized HTML before writing", async () => {
    const { formId, sessionId } = await headHtmlFixture("admin");
    await stampFreshReauth(sessionId);

    expect(await updateHeadHtmlAction(formId, {
      html: "x".repeat(HEAD_HTML_MAX_BYTES + 1),
      hosts: [],
      mode: "immediate",
    })).toEqual({ error: "head_html_too_large" });

    expect((await db.select().from(forms).where(eq(forms.id, formId)))[0].customHeadHtml)
      .toBeNull();
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "form.head_html_update"))).toEqual([]);
  });

  it("rejects a non-HTTPS host before writing", async () => {
    const { formId, sessionId } = await headHtmlFixture("admin");
    await stampFreshReauth(sessionId);

    expect(await updateHeadHtmlAction(formId, {
      html: "<script></script>",
      hosts: ["http://scripts.example"],
      mode: "immediate",
    })).toEqual({ error: "head_html_hosts_invalid" });

    expect((await db.select().from(forms).where(eq(forms.id, formId)))[0].customHeadHtml)
      .toBeNull();
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "form.head_html_update"))).toEqual([]);
  });
});

describe("setOgImageAction", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookie.value = null;
  });

  it("merges the setting and writes a flat toggle audit", async () => {
    const { formId, userId } = await headHtmlFixture("member");

    expect(await setOgImageAction(formId, false)).toEqual({});

    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.settings).toEqual({ ogImage: false });
    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "form.og_toggle"));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: userId,
      targetType: "form",
      targetId: formId,
      meta: { enabled: false },
    });
  });
});

describe("the forms list's Close, Reopen and Delete", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({ id: USER_ID, email: "template-admin@example.test", name: "Template Admin", passwordHash: "x", role: "admin" });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });

  it("deletes a draft nobody answered, and refuses one with a response", async () => {
    const { formId } = await createEmptyForm({ name: "Blank", key: "blank", testMode: false, createdBy: USER_ID });
    expect(await deleteFormAction(formId)).toEqual({});
    expect(await db.select().from(forms).where(eq(forms.id, formId))).toHaveLength(0);

    // A form with test responses only, set back to an unpublished draft: its answers would go with it.
    const kept = await seedPublishedFormWithResponses(1, { testMode: true });
    await db.update(forms).set({ status: "draft", publishedVersionId: null }).where(eq(forms.id, kept.formId));
    expect((await deleteFormAction(kept.formId)).error).toMatch(/Close it instead/);
    expect(await db.select().from(forms).where(eq(forms.id, kept.formId))).toHaveLength(1);
  });

  it("reopens a closed form on its version, and refuses one never published", async () => {
    const { formId } = await seedPublishedFormWithResponses(0);
    const [{ pinned }] = await db.select({ pinned: forms.publishedVersionId }).from(forms).where(eq(forms.id, formId));
    await unpublishFormAction(formId);
    expect((await db.select({ status: forms.status }).from(forms).where(eq(forms.id, formId)))[0]!.status).toBe("closed");
    expect(await reopenFormAction(formId)).toEqual({});
    const [row] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(row).toMatchObject({ status: "published", publishedVersionId: pinned });

    const draft = await createEmptyForm({ name: "Draft", key: "draft_form", testMode: false, createdBy: USER_ID });
    expect((await reopenFormAction(draft.formId)).error).toBeDefined();
  });
});
