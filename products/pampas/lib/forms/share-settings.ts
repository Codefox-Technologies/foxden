import { eq } from "drizzle-orm";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { normalizeEmbedOrigin } from "@/app/(admin)/forms/[id]/share/origin";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { forms, type FormSettings } from "@/lib/db/schema";

/**
 * The Share page's settings, one writer each: test mode, the password, the captcha mode, the AI switch, the social
 * preview image and the allowed embed origins. (The page scripts stay their action's own: a manager's change behind a
 * step-up, which an MCP call cannot give.) The dashboard's actions and the MCP
 * tools save through these, so a setting changes the same way, with the same audit row, whoever changes it. The
 * caller decides who may (the actions' page guards, the tools' identity) and passes the audit actor.
 */

type AuditMeta = Record<string, string | number | boolean | null>;

/** `saved`, or `not_found` when the form is gone. */
export type ShareSettingOutcome = "saved" | "not_found";

/** A column (or columns) of the form, set and audited in one transaction. */
async function setColumns(
  formId: string,
  actor: Actor,
  values: Partial<typeof forms.$inferInsert>,
  audit: { action: string; meta: AuditMeta },
): Promise<ShareSettingOutcome> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(forms).set({ ...values, updatedAt: new Date() }).where(eq(forms.id, formId)).returning({ id: forms.id });
    if (rows.length === 0) return "not_found";
    await writeAudit(tx, { actor, action: audit.action, targetType: "form", targetId: formId, meta: audit.meta });
    return "saved";
  });
}

/** One key of `settings`, merged under the row lock so every other settings key survives the change. */
async function mergeSettings(
  formId: string,
  actor: Actor,
  merge: (settings: FormSettings) => FormSettings,
  audit: { action: string; meta: AuditMeta },
): Promise<ShareSettingOutcome> {
  return db.transaction(async (tx) => {
    const [form] = await tx.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId)).for("update");
    if (!form) return "not_found";
    await tx.update(forms).set({ settings: merge(form.settings), updatedAt: new Date() }).where(eq(forms.id, formId));
    await writeAudit(tx, { actor, action: audit.action, targetType: "form", targetId: formId, meta: audit.meta });
    return "saved";
  });
}

/**
 * Test mode on or off. In test mode new answers are marked as tests, left out of the counts and deleted every
 * night; answers already given keep the mark they were given with.
 */
export function setTestMode(formId: string, actor: Actor, enabled: boolean, auditMeta?: AuditMeta): Promise<ShareSettingOutcome> {
  return setColumns(formId, actor, { testMode: enabled }, { action: "form.test_mode", meta: { enabled, ...auditMeta } });
}

export const FORM_PASSWORD_MIN = 6;
export const FORM_PASSWORD_MAX = 200;

/** The password a respondent types before the form opens, or null to remove it. Stored only as its hash. */
export async function setFormPassword(
  formId: string,
  actor: Actor,
  password: string | null,
  auditMeta?: AuditMeta,
): Promise<ShareSettingOutcome | "password_invalid"> {
  let passwordHash: string | null = null;
  if (password !== null) {
    const trimmed = password.trim();
    if (trimmed.length < FORM_PASSWORD_MIN || trimmed.length > FORM_PASSWORD_MAX) return "password_invalid";
    passwordHash = await hashPassword(trimmed);
  }
  return setColumns(formId, actor, { passwordHash }, { action: "form.password_update", meta: { set: passwordHash !== null, ...auditMeta } });
}

export const CAPTCHA_MODES = ["off", "always", "on_signal"] as const;
export type CaptchaMode = (typeof CAPTCHA_MODES)[number];

/** When a respondent is asked for a captcha. Merged, never replaced: minFillSeconds and every other key survive. */
export async function setCaptchaMode(
  formId: string,
  actor: Actor,
  mode: CaptchaMode,
  auditMeta?: AuditMeta,
): Promise<ShareSettingOutcome | "mode_invalid"> {
  if (!CAPTCHA_MODES.includes(mode)) return "mode_invalid";
  return mergeSettings(
    formId,
    actor,
    (settings) => ({ ...settings, antiSpam: { ...settings.antiSpam, captcha: mode } }),
    { action: "form.captcha_mode", meta: { mode, ...auditMeta } },
  );
}

/** Whether this form's answers may be sent to AI (summaries, briefs). */
export function setAiEnabled(formId: string, actor: Actor, enabled: boolean, auditMeta?: AuditMeta): Promise<ShareSettingOutcome> {
  return mergeSettings(formId, actor, (settings) => ({ ...settings, aiEnabled: enabled }), {
    action: "form.ai_toggle",
    meta: { enabled, ...auditMeta },
  });
}

/** Whether a shared link shows the form's social preview image. */
export function setSocialPreview(formId: string, actor: Actor, enabled: boolean, auditMeta?: AuditMeta): Promise<ShareSettingOutcome> {
  return mergeSettings(formId, actor, (settings) => ({ ...settings, ogImage: enabled }), {
    action: "form.og_toggle",
    meta: { enabled, ...auditMeta },
  });
}

export const MAX_ALLOWED_ORIGINS = 20;

export type AllowedOriginsOutcome =
  | { ok: true; origins: string[] }
  | { ok: false; code: "too_many" | "not_found" }
  | { ok: false; code: "not_origin"; index: number };

/**
 * The sites that may frame the hosted page and save answers through the embed: exact origins, https except
 * http on this machine (normalizeEmbedOrigin), at most 20, duplicates folded. Replaces the whole list.
 */
export async function setAllowedOrigins(
  formId: string,
  actor: Actor,
  origins: unknown,
  opts: { allowHttp: boolean; auditMeta?: AuditMeta },
): Promise<AllowedOriginsOutcome> {
  if (!Array.isArray(origins) || origins.length > MAX_ALLOWED_ORIGINS) return { ok: false, code: "too_many" };
  let normalized: string[] = [];
  for (let index = 0; index < origins.length; index += 1) {
    const raw = origins[index];
    const origin = typeof raw === "string" ? normalizeEmbedOrigin(raw, opts.allowHttp) : null;
    if (!origin) return { ok: false, code: "not_origin", index };
    normalized.push(origin);
  }
  normalized = [...new Set(normalized)];
  const outcome = await setColumns(formId, actor, { allowedOrigins: normalized }, {
    action: "form.origins_update",
    meta: { count: normalized.length, ...opts.auditMeta },
  });
  return outcome === "saved" ? { ok: true, origins: normalized } : { ok: false, code: "not_found" };
}
