import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { keyPlaintextShape } from "@/lib/api/keys";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { apiKeys, auditEvents, forms, instanceSettings, users } from "@/lib/db/schema";
import { publicFormPayload } from "@/lib/forms/public-payload";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition, loadPublished } from "@/lib/forms/service";
import { resetDb } from "@/lib/test/db";
import contact from "../../../templates/contact.json";
import { forgetStoredCaptchaKeys } from "@/lib/anti-spam/captcha-keys";
import {
  clearCaptchaKeysAction,
  createApiKeyAction,
  revokeApiKeyAction,
  saveCaptchaKeysAction,
  updateInstanceSettingsAction,
} from "./actions";

const activeCookie = vi.hoisted(() => ({ value: null as string | null }));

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

const USER_ID = "usr_instance_settings";

describe("updateInstanceSettingsAction", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookie.value = null;
    await db.update(instanceSettings)
      .set({ orgName: null, operatorContact: null })
      .where(eq(instanceSettings.id, "default"));
    await db.insert(users).values({
      id: USER_ID,
      email: "instance-admin@example.test",
      name: "Instance Admin",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });

  it("updates the live disclosure identity without step-up and audits flat change flags", async () => {
    const { formId } = await importDefinition(contact, {
      key: "settings_disclosure",
      name: "Settings disclosure",
      dev: true,
    });
    await publishForm(formId, { type: "system" }, {
      retention: { responseDays: 90, fileDays: 90 },
    });

    expect(await updateInstanceSettingsAction({
      orgName: "  Pampas Customer  ",
      operatorContact: "  privacy@example.test  ",
    })).toEqual({ ok: true });

    const pub = await loadPublished("settings_disclosure");
    if (!pub) throw new Error("published fixture missing");
    const payload = await publicFormPayload(pub);
    expect(payload.disclosure.text).toContain("This form is operated by Pampas Customer; contact privacy@example.test.");

    const [settings] = await db.select().from(instanceSettings)
      .where(eq(instanceSettings.id, "default"));
    expect(settings).toMatchObject({
      orgName: "Pampas Customer",
      operatorContact: "privacy@example.test",
    });

    const [audit] = await db.select().from(auditEvents)
      .where(eq(auditEvents.action, "instance.settings_update"));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "instance",
      targetId: "default",
      meta: { orgNameChanged: true, contactChanged: true },
    });
    expect(Object.values(audit.meta).every((value) => typeof value === "boolean")).toBe(true);
  });
});

describe("createApiKeyAction / revokeApiKeyAction", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookie.value = null;
    await db.insert(users).values({
      id: USER_ID,
      email: "instance-admin@example.test",
      name: "Instance Admin",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });

  it("mints a key, returns the plaintext once, stores only the digest, and audits", async () => {
    const formData = new FormData();
    formData.set("label", "reporting script");
    formData.set("scope", "readwrite");
    const result = await createApiKeyAction(formData);
    if ("error" in result) throw new Error(result.error);
    expect(result.secret).toMatch(keyPlaintextShape);

    const [row] = await db.select().from(apiKeys);
    expect(row).toMatchObject({
      label: "reporting script",
      scope: "readwrite",
      createdBy: USER_ID,
      digestSha256: sha256Hex(result.secret),
      revokedAt: null,
    });
    expect(Object.values(row)).not.toContain(result.secret);

    const [audit] = await db.select().from(auditEvents)
      .where(eq(auditEvents.action, "api_key.create"));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "apiKey",
      targetId: row.id,
      meta: { label: "reporting script", scope: "readwrite" },
    });
  });

  it("coerces an unknown scope to read and refuses a missing or oversized label", async () => {
    const bogusScope = new FormData();
    bogusScope.set("label", "coerced");
    bogusScope.set("scope", "full");
    const minted = await createApiKeyAction(bogusScope);
    if ("error" in minted) throw new Error(minted.error);
    const [row] = await db.select().from(apiKeys);
    expect(row.scope).toBe("read");

    const blank = new FormData();
    blank.set("label", "   ");
    expect(await createApiKeyAction(blank)).toHaveProperty("error");

    const oversized = new FormData();
    oversized.set("label", "x".repeat(65));
    expect(await createApiKeyAction(oversized)).toHaveProperty("error");
  });

  it("revokes by setting revokedAt, audits the label, and refuses a second revoke", async () => {
    const formData = new FormData();
    formData.set("label", "short-lived");
    formData.set("scope", "read");
    const minted = await createApiKeyAction(formData);
    if ("error" in minted) throw new Error(minted.error);
    const [row] = await db.select().from(apiKeys);

    expect(await revokeApiKeyAction(row.id)).toEqual({ ok: true });
    const [revoked] = await db.select().from(apiKeys).where(eq(apiKeys.id, row.id));
    expect(revoked.revokedAt).not.toBeNull();

    const [audit] = await db.select().from(auditEvents)
      .where(eq(auditEvents.action, "api_key.revoke"));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "apiKey",
      targetId: row.id,
      meta: { label: "short-lived" },
    });

    expect(await revokeApiKeyAction(row.id)).toHaveProperty("error");
    expect(await revokeApiKeyAction("key_doesnotexist00")).toHaveProperty("error");
  });
});

describe("the captcha keys saved in Settings", () => {
  const siteverify = (codes: string[]) => vi.fn(async () => new Response(JSON.stringify({ success: false, "error-codes": codes })));

  beforeEach(async () => {
    await resetDb();
    forgetStoredCaptchaKeys();
    await db.update(instanceSettings)
      .set({ captchaProvider: null, captchaSiteKey: null, captchaSecretEnc: null })
      .where(eq(instanceSettings.id, "default"));
    await db.insert(users).values({ id: USER_ID, email: "instance-admin@example.test", name: "Instance Admin", passwordHash: "not-used-in-this-test", role: "admin" });
    const { token } = await createSession(db, USER_ID, {});
    activeCookie.value = `${SESSION_COOKIE}=${token}`;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("are checked with the provider, stored with the secret sealed, audited, and used by a form that asks at once", async () => {
    const fetchMock = siteverify(["invalid-input-response"]);
    vi.stubGlobal("fetch", fetchMock);
    expect(await saveCaptchaKeysAction({ provider: "turnstile", siteKey: " 0x4AAASITE ", secret: " 0x4AAASECRET " })).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();

    const [row] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
    expect(row).toMatchObject({ captchaProvider: "turnstile", captchaSiteKey: "0x4AAASITE" });
    expect(row!.captchaSecretEnc).toBeTruthy();
    expect(row!.captchaSecretEnc).not.toContain("0x4AAASECRET");

    const [audit] = await db.select().from(auditEvents).where(eq(auditEvents.action, "instance.captcha_update"));
    expect(audit?.meta).toEqual({ provider: "turnstile", replaced: false, checked: true });
    expect(JSON.stringify(audit?.meta)).not.toContain("0x4AAASECRET");

    const { formId } = await importDefinition(contact, { key: "captcha_settings", name: "Captcha settings", dev: true });
    await db.update(forms).set({ settings: { antiSpam: { captcha: "always" } } }).where(eq(forms.id, formId));
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 90, fileDays: 90 } });
    const pub = await loadPublished("captcha_settings");
    if (!pub) throw new Error("published fixture missing");
    expect((await publicFormPayload(pub)).captcha).toEqual({ provider: "turnstile", siteKey: "0x4AAASITE", mode: "always" });
  });

  it("refuses a secret the provider does not know, and saves nothing", async () => {
    vi.stubGlobal("fetch", siteverify(["invalid-input-secret"]));
    const result = await saveCaptchaKeysAction({ provider: "turnstile", siteKey: "site", secret: "made-up" });
    expect(result.error).toContain("does not know that secret key");
    const [row] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
    expect(row?.captchaProvider).toBeNull();
  });

  it("refuses another provider and a blank key before asking anyone", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await saveCaptchaKeysAction({ provider: "recaptcha", siteKey: "a", secret: "b" })).error).toContain("Turnstile or hCaptcha");
    expect((await saveCaptchaKeysAction({ provider: "hcaptcha", siteKey: "a", secret: "  " })).error).toContain("both");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removing them empties all three and forms stop asking", async () => {
    vi.stubGlobal("fetch", siteverify(["invalid-input-response"]));
    await saveCaptchaKeysAction({ provider: "hcaptcha", siteKey: "site", secret: "secret" });
    expect(await clearCaptchaKeysAction()).toEqual({ ok: true });
    const [row] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
    expect(row).toMatchObject({ captchaProvider: null, captchaSiteKey: null, captchaSecretEnc: null });
    const { formId } = await importDefinition(contact, { key: "captcha_cleared", name: "Captcha cleared", dev: true });
    await db.update(forms).set({ settings: { antiSpam: { captcha: "always" } } }).where(eq(forms.id, formId));
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 90, fileDays: 90 } });
    const pub = await loadPublished("captcha_cleared");
    if (!pub) throw new Error("published fixture missing");
    expect((await publicFormPayload(pub)).captcha).toBeUndefined();
  });
});
