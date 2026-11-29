import { eq } from "drizzle-orm";
import { CAPTCHA_PROVIDERS, checkCaptchaKeys, forgetStoredCaptchaKeys, serverCaptchaKeys, type CaptchaProvider } from "@/lib/anti-spam/captcha-keys";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { serverSetupUrl } from "@/lib/config/org";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";

/**
 * Settings' writers for the whole instance: who runs this server and the captcha keys Pampas keeps when it
 * runs alone. The Settings page's actions and the MCP tools change them through these, with one audit shape each.
 * Who may (a manager, and for some a step-up) is the caller's check.
 */

type AuditMeta = Record<string, string | number | boolean | null>;

/** The organisation's name and the operator's contact as this server shows them to respondents; "" clears either. */
export async function updateInstanceSettings(
  actor: Actor,
  input: { orgName: string; operatorContact: string },
  auditMeta?: AuditMeta,
): Promise<void> {
  const orgName = input.orgName.trim() || null;
  const operatorContact = input.operatorContact.trim() || null;
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ orgName: instanceSettings.orgName, operatorContact: instanceSettings.operatorContact })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, "default"))
      .for("update");
    if (!before) throw new Error("default instance settings row missing");

    await tx.update(instanceSettings)
      .set({ orgName, operatorContact, updatedAt: new Date() })
      .where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, {
      actor,
      action: "instance.settings_update",
      targetType: "instance",
      targetId: "default",
      meta: {
        orgNameChanged: (before.orgName?.trim() || null) !== orgName,
        contactChanged: (before.operatorContact?.trim() || null) !== operatorContact,
        ...auditMeta,
      },
    });
  });
}

export type SaveCaptchaKeysOutcome =
  | { ok: true; provider: CaptchaProvider; checked: boolean }
  | { ok: false; code: "admin_managed" | "server_keys" | "provider_invalid" | "keys_missing" | "keys_malformed" | "secret_refused" | "mismatch" };

/**
 * The captcha keys kept in Pampas' own settings, for a Pampas that runs alone. Asked about before they are saved
 * (`checkCaptchaKeys`): a made-up secret would wall every respondent of every form that asks for a captcha. While
 * Codefox Admin is connected the keys are Admin's to set, on the server, and while the server has keys of its own
 * they win, so a save here would change nothing: both are refused with where to go instead.
 */
export async function saveCaptchaKeys(
  actor: Actor,
  input: { provider: string; siteKey: string; secret: string },
  auditMeta?: AuditMeta,
): Promise<SaveCaptchaKeysOutcome> {
  if (serverSetupUrl()) return { ok: false, code: "admin_managed" };
  if (serverCaptchaKeys()) return { ok: false, code: "server_keys" };
  const provider = CAPTCHA_PROVIDERS.find((p) => p === input.provider);
  if (!provider) return { ok: false, code: "provider_invalid" };
  const siteKey = input.siteKey.trim();
  const secret = input.secret.trim();
  if (!siteKey || !secret) return { ok: false, code: "keys_missing" };
  if (/\s/.test(siteKey) || /\s/.test(secret) || siteKey.length > 200 || secret.length > 200) return { ok: false, code: "keys_malformed" };

  const check = await checkCaptchaKeys({ provider, siteKey, secret });
  if (check.status === "secret_refused") return { ok: false, code: "secret_refused" };
  if (check.status === "mismatch") return { ok: false, code: "mismatch" };

  await db.transaction(async (tx) => {
    const [before] = await tx.select({ provider: instanceSettings.captchaProvider }).from(instanceSettings).where(eq(instanceSettings.id, "default")).for("update");
    if (!before) throw new Error("default instance settings row missing");
    await tx.update(instanceSettings)
      .set({ captchaProvider: provider, captchaSiteKey: siteKey, captchaSecretEnc: encryptSecret(secret), updatedAt: new Date() })
      .where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, {
      actor,
      action: "instance.captcha_update",
      targetType: "instance",
      targetId: "default",
      meta: { provider, replaced: before.provider !== null, checked: check.status === "ok", ...auditMeta },
    });
  });
  forgetStoredCaptchaKeys();
  return { ok: true, provider, checked: check.status === "ok" };
}

/** Forget Pampas' own captcha keys. Refused (`admin_managed`) while Codefox Admin manages them. */
export async function clearCaptchaKeys(actor: Actor, auditMeta?: AuditMeta): Promise<{ ok: true } | { ok: false; code: "admin_managed" }> {
  if (serverSetupUrl()) return { ok: false, code: "admin_managed" };
  await db.transaction(async (tx) => {
    await tx.update(instanceSettings)
      .set({ captchaProvider: null, captchaSiteKey: null, captchaSecretEnc: null, updatedAt: new Date() })
      .where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, {
      actor,
      action: "instance.captcha_clear",
      targetType: "instance",
      targetId: "default",
      ...(auditMeta ? { meta: auditMeta } : {}),
    });
  });
  forgetStoredCaptchaKeys();
  return { ok: true };
}
