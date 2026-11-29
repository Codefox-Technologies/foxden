"use server";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { checkUrl, type FormDefinition } from "@codefoxai/pampas-core";
import { isUniqueViolation, type ActionState } from "@codefox/shared/http/action";
import { adminUsageUrl } from "@/lib/ai/client";
import { extractDocumentText } from "@/lib/ai/extract";
import { aiUnavailableIssue, isGatewayRefusal } from "@/lib/ai/words";
import { generateForm, generateIntoForm } from "@/lib/forms/generate";
import { setRespondentLinkTemplate } from "@/lib/forms/link-template";
import { writeAudit } from "@/lib/audit/write";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { stepUpSatisfied, type StepUpActor } from "@/lib/auth/reauth";
import { requireAdminPageUser, requirePageUser } from "@/lib/auth/require-page-user";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { db } from "@/lib/db/client";
import { forms, recipients, sessions, users } from "@/lib/db/schema";
import { DOCUMENT_MAX_BYTES } from "@/lib/destinations/outbound";
import { FORM_KEY, slugifyFormKey } from "@/lib/forms/keys";
import {
  addRecipients,
  deleteRecipient,
  parseRecipientLines,
  sendInvite,
  updateRecipientPrefill,
} from "@/lib/recipients/service";
import {
  createEmptyForm,
  DefinitionInvalid,
  deleteDraftForm,
  duplicateForm,
  importDefinition,
  renameForm,
} from "@/lib/forms/service";
import { restoreVersion, withdrawVersion } from "@/lib/forms/versions";
import { acceptResponseAsOperator, deleteResponseAsOperator, restoreResponseAsOperator } from "@/lib/responses/admin";
import { PublicFormsOff } from "@/lib/forms/public-forms";
import { reopenForm, unpublishForm } from "@/lib/forms/publish";
import {
  CAPTCHA_MODES,
  setAiEnabled,
  setAllowedOrigins,
  setCaptchaMode,
  setFormPassword,
  setSocialPreview,
  type CaptchaMode,
} from "@/lib/forms/share-settings";
import { headHtmlWithinLimit } from "@/lib/head-html/stamp";
import { loadTemplate } from "@/lib/templates/registry";

export type FormActionState = ActionState<{
  stripped?: string[];
  notes?: string[];
  dropped?: number;
  formId?: string;
  /** Set beside an `error` that is Codefox Admin's AI refusal: where it is changed. */
  adminUsageUrl?: string;
}>;

/**
 * A generation that never reached a model — AI is off, or Admin refused — as
 * the words to show, plus Admin → Usage when Admin refused (that is where the
 * switch, the limits and the routing live). Undefined for any other failure.
 */
function aiUnavailableError(issues: { code: string; message: string }[] | undefined): { error: string; adminUsageUrl?: string } | undefined {
  const unavailable = aiUnavailableIssue(issues);
  if (!unavailable) return undefined;
  const usageUrl = isGatewayRefusal(unavailable.code) ? adminUsageUrl() : null;
  return { error: unavailable.message, ...(usageUrl ? { adminUsageUrl: usageUrl } : {}) };
}

function value(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}

function validateIdentity(name: string, key: string): string | undefined {
  if (!name) return "Enter a form name.";
  if (!key) return "Enter a form key.";
  if (!FORM_KEY.test(key)) return "The key must start with a letter and contain only lowercase letters, numbers, and underscores.";
}

function mutationError(error: unknown, fallback: string): FormActionState {
  if (isUniqueViolation(error)) {
    return { error: "That form key is already in use." };
  }
  return { error: fallback };
}

function issueText(issues: { path: string; message: string }[]): string {
  return issues.map((issue) => `${issue.path || "$"}: ${issue.message}`).join("\n");
}

export async function createFormAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  const name = value(formData, "name");
  const key = value(formData, "key");
  const error = validateIdentity(name, key);
  if (error) return { error };

  try {
    const result = await createEmptyForm({
      name,
      key,
      testMode: formData.get("testMode") === "on",
      createdBy: user.id,
    });
    revalidatePath("/forms");
    return result;
  } catch (caught) {
    return mutationError(caught, "The form could not be created. Try again.");
  }
}

export async function importFormAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  const name = value(formData, "name");
  const key = value(formData, "key");
  const error = validateIdentity(name, key);
  if (error) return { error };

  let definition: unknown;
  try {
    definition = JSON.parse(value(formData, "definition"));
  } catch {
    return { error: "Enter a valid JSON definition." };
  }

  try {
    const result = await importDefinition(definition, {
      name,
      key,
      testMode: formData.get("testMode") === "on",
      dev: process.env.NODE_ENV === "development",
    });
    await writeAudit(db, {
      actor: { type: "user", id: user.id },
      action: "form.import",
      targetType: "form",
      targetId: result.formId,
      meta: { strippedCount: result.stripped.length },
    });
    revalidatePath("/forms");
    return result;
  } catch (caught) {
    if (caught instanceof DefinitionInvalid) {
      return {
        error: caught.issues
          .map((issue) => `${issue.path || "$"}: ${issue.message}`)
          .join("\n"),
      };
    }
    return mutationError(caught, "The definition could not be imported. Try again.");
  }
}

/** `base`, or `base_2`, `base_3`… : the first key no form holds yet. */
async function freeFormKey(base: string): Promise<string> {
  let key = base;
  for (let n = 2; (await db.select({ id: forms.id }).from(forms).where(eq(forms.key, key)).limit(1)).length > 0; n += 1) key = `${base}_${n}`;
  return key;
}

/**
 * A template's form. `key` is the one the person typed, used as given; left
 * out, it is derived from the name and numbered past any key already taken,
 * so a template's suggested name always creates (Feedback → feedback_2).
 */
export async function createFromTemplateAction(
  templateId: string,
  name: string,
  key?: string,
): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  const trimmedName = name.trim();
  const typedKey = key?.trim();
  const derived = slugifyFormKey(trimmedName);
  const error = validateIdentity(trimmedName, typedKey ?? derived);
  if (error) return { error };
  if (!templateId) return { error: "Choose a template." };

  try {
    const template = await loadTemplate(templateId);
    const result = await importDefinition(template.definition, {
      name: trimmedName,
      key: typedKey ?? await freeFormKey(derived),
      dev: process.env.NODE_ENV === "development",
    });
    await writeAudit(db, {
      actor: { type: "user", id: user.id },
      action: "form.create",
      targetType: "form",
      targetId: result.formId,
      meta: { template: templateId },
    });
    revalidatePath("/forms");
    return result;
  } catch (caught) {
    return mutationError(caught, "The template could not be created. Try again.");
  }
}

export async function generateFormAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  const name = value(formData, "name");
  const key = value(formData, "key");
  const error = validateIdentity(name, key) ?? (value(formData, "prompt") ? undefined : "Describe the form you want.");
  if (error) return { error };

  try {
    // Uploaded-file bytes are extracted here — the File API and the size
    // ceiling stay with the HTTP caller; the shared core takes text and a URL.
    let documentText: string | undefined;
    let documentTruncated = false;
    const documentFile = formData.get("documentFile");
    if (documentFile instanceof File && documentFile.size > 0) {
      if (documentFile.size > DOCUMENT_MAX_BYTES) return { error: "The document is too large." };
      const extracted = await extractDocumentText(new Uint8Array(await documentFile.arrayBuffer()));
      if ("error" in extracted) return { error: extracted.error };
      documentText = extracted.text;
      documentTruncated = extracted.truncated;
    }

    const result = await generateForm({
      name,
      key,
      prompt: value(formData, "prompt"),
      documentText,
      documentTruncated,
      documentUrl: value(formData, "documentUrl") || undefined,
      templateId: value(formData, "templateId") || undefined,
      testMode: formData.get("testMode") === "on",
      actor: { type: "user", id: user.id },
    });
    if (!result.ok) {
      // Preserve the action's original error vocabulary exactly.
      if (result.code === "document_url_blocked") return { error: "webhook_url_blocked" };
      if (result.code === "document_too_large") return { error: "document_too_large" };
      if (result.code === "document_fetch_failed") return { error: "The document could not be imported." };
      if (result.code === "key_in_use") return { error: "That form key is already in use." };
      if (result.code === "ai_unavailable") return aiUnavailableError(result.issues) ?? { error: result.message };
      return { error: result.message };
    }
    revalidatePath("/forms");
    return { formId: result.formId, stripped: result.stripped, notes: result.notes, dropped: result.dropped };
  } catch (caught) {
    return mutationError(caught, "The form could not be generated. Try again.");
  }
}

export type BuilderGenerationActionState = ActionState<{
  definition?: FormDefinition;
  notes: string[];
  dropped: number;
  /** As on FormActionState: Admin → Usage beside an AI refusal. */
  adminUsageUrl?: string;
}>;

/** Generates for the builder without writing; the client applies one undoable command. */
export async function generateDefinitionAction(
  formId: string,
  prompt: string,
  templateId?: string,
): Promise<BuilderGenerationActionState> {
  const user = await requirePageUser(`/forms/${formId}/build`);
  try {
    // The shared path (MCP's generate_definition calls it too): the run is recorded against the form.
    const generated = await generateIntoForm(formId, prompt, { templateId, externalUserId: user.id });
    if (!generated) return { error: "The form could not be generated. Try again.", notes: [], dropped: 0 };
    if (!generated.ok || !generated.definition) {
      const unavailable = aiUnavailableError(generated.issues);
      if (unavailable) return { ...unavailable, notes: [], dropped: 0 };
      return {
        error: issueText(generated.issues ?? []) || "The form could not be generated.",
        notes: generated.notes,
        dropped: generated.dropped,
      };
    }
    return {
      definition: generated.definition,
      notes: generated.notes,
      dropped: generated.dropped,
    };
  } catch {
    return { error: "The form could not be generated. Try again.", notes: [], dropped: 0 };
  }
}

export async function duplicateFormAction(formId: string): Promise<void> {
  const user = await requirePageUser("/forms");
  await duplicateForm(formId, { type: "user", id: user.id });
  revalidatePath("/forms");
}

/** The forms list's bulk Duplicate: each picked form copied as a draft, in the order picked. */
export async function duplicateFormsAction(formIds: string[]): Promise<void> {
  const user = await requirePageUser("/forms");
  for (const formId of formIds) await duplicateForm(formId, { type: "user", id: user.id });
  revalidatePath("/forms");
}

export async function renameFormAction(
  formId: string,
  name: string,
): Promise<FormActionState> {
  const user = await requirePageUser(`/forms/${formId}/build`);
  try {
    const result = await renameForm(formId, { type: "user", id: user.id }, name);
    if (!result.ok) {
      return { error: result.code === "name_required" ? "Enter a form name." : "The form could not be found." };
    }
    revalidatePath("/forms");
    revalidatePath(`/forms/${formId}/build`);
    return {};
  } catch {
    return { error: "The form name could not be saved. Try again." };
  }
}

function normalizeOrigin(
  raw: unknown,
  allowHttp = process.env.NODE_ENV === "development",
): string | null {
  if (typeof raw !== "string") return null;
  const candidate = raw.trim();
  if (candidate.includes("*") || checkUrl(candidate, allowHttp)) return null;

  const parsed = new URL(candidate);
  if (
    parsed.pathname !== "/"
    || parsed.search !== ""
    || parsed.hash !== ""
    || candidate.includes("?")
    || candidate.includes("#")
  ) return null;
  return parsed.origin;
}

/** The signed-in admin plus their CURRENT session row (the step-up stamp lives there) and whether they have a password. */
async function currentActor(): Promise<StepUpActor> {
  const user = await requireAdminPageUser();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const [row] = token
    ? await db
        .select({
          id: sessions.id,
          reauthAt: sessions.reauthAt,
          codefoxSid: sessions.codefoxSid,
          hasPassword: sql<boolean>`${users.passwordHash} is not null`,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.id, sessionDigest(token)))
    : [];
  if (!row) redirect("/login");
  const { hasPassword, ...session } = row;
  return { userId: user.id, session, hasPassword };
}

export type HeadHtmlActionResult =
  | { ok: true }
  | { error: "reauth_required" | "forbidden" | "head_html_too_large" | "head_html_hosts_invalid" };

export async function updateHeadHtmlAction(
  formId: string,
  input: { html: string; hosts: string[]; mode: "immediate" | "after_welcome" },
): Promise<HeadHtmlActionResult> {
  // Unlike a page redirect, the action contract must give member callers a
  // stable refusal. currentActor then applies the same admin + live-session
  // step-up pattern as the instance settings actions.
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (user.role !== "admin") return { error: "forbidden" };
  const actor = await currentActor();
  if (!stepUpSatisfied(actor)) return { error: "reauth_required" };

  if (typeof input.html !== "string" || !headHtmlWithinLimit(input.html)) {
    return { error: "head_html_too_large" };
  }
  if (
    !Array.isArray(input.hosts)
    || input.hosts.length > 20
    || (input.mode !== "immediate" && input.mode !== "after_welcome")
  ) {
    return { error: "head_html_hosts_invalid" };
  }

  let normalizedHosts: string[] = [];
  for (const host of input.hosts) {
    const normalized = normalizeOrigin(host, false);
    if (!normalized) return { error: "head_html_hosts_invalid" };
    normalizedHosts.push(normalized);
  }
  normalizedHosts = [...new Set(normalizedHosts)];

  const saved = await db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        customHeadHtml: forms.customHeadHtml,
        customHeadHosts: forms.customHeadHosts,
      })
      .from(forms)
      .where(eq(forms.id, formId))
      .for("update");
    if (!before) return false;

    await tx
      .update(forms)
      .set({
        customHeadHtml: input.html,
        customHeadHosts: normalizedHosts,
        settings: sql`${forms.settings} || ${JSON.stringify({ headHtml: { mode: input.mode } })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(forms.id, formId));

    const htmlBefore = before.customHeadHtml ?? "";
    await writeAudit(tx, {
      actor: { type: "user", id: actor.userId },
      action: "form.head_html_update",
      targetType: "form",
      targetId: formId,
      meta: {
        bytesBefore: new TextEncoder().encode(htmlBefore).byteLength,
        bytesAfter: new TextEncoder().encode(input.html).byteLength,
        sha256Before: sha256Hex(htmlBefore),
        sha256After: sha256Hex(input.html),
        hostsBefore: before.customHeadHosts.length,
        hostsAfter: normalizedHosts.length,
        hostsList: normalizedHosts.join(",").slice(0, 512),
      },
    });
    return true;
  });
  if (!saved) return { error: "forbidden" };
  revalidatePath(`/forms/${formId}/share`);
  return { ok: true };
}

export async function updateOriginsAction(
  formId: string,
  origins: string[],
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  try {
    const outcome = await setAllowedOrigins(formId, { type: "user", id: user.id }, origins, {
      allowHttp: process.env.NODE_ENV === "development",
    });
    if (!outcome.ok) {
      if (outcome.code === "too_many") return { error: "Add no more than 20 origins." };
      if ("index" in outcome) return { error: `entry ${outcome.index + 1} is not an origin` };
      return { error: "The form could not be found." };
    }
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The origins could not be saved. Try again." };
  }
}

export async function setFormPasswordAction(
  formId: string,
  password: string | null,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  try {
    const outcome = await setFormPassword(formId, { type: "user", id: user.id }, password);
    if (outcome === "password_invalid") return { error: "Use a password between 6 and 200 characters." };
    if (outcome === "not_found") return { error: "The form could not be found." };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The password could not be saved. Try again." };
  }
}

export async function setCaptchaModeAction(
  formId: string,
  mode: CaptchaMode,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (!CAPTCHA_MODES.includes(mode)) return { error: "Choose a captcha mode." };

  try {
    const outcome = await setCaptchaMode(formId, { type: "user", id: user.id }, mode);
    if (outcome === "mode_invalid") return { error: "Choose a captcha mode." };
    if (outcome === "not_found") return { error: "The form could not be found." };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The captcha mode could not be saved. Try again." };
  }
}

export async function setAiEnabledAction(
  formId: string,
  enabled: boolean,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (typeof enabled !== "boolean") return { error: "Choose whether to allow AI features." };

  try {
    const outcome = await setAiEnabled(formId, { type: "user", id: user.id }, enabled);
    if (outcome === "not_found") return { error: "The form could not be found." };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The AI setting could not be saved. Try again." };
  }
}

export async function setOgImageAction(
  formId: string,
  enabled: boolean,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (typeof enabled !== "boolean") {
    return { error: "Choose whether to show the social preview image." };
  }

  try {
    const outcome = await setSocialPreview(formId, { type: "user", id: user.id }, enabled);
    if (outcome === "not_found") return { error: "The form could not be found." };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The social preview setting could not be saved. Try again." };
  }
}

/**
 * Accept a suspected-spam response (spec §9): clear the flag and fire the
 * withheld deliveries, in one transaction. The conditional UPDATE doubles as
 * the double-click guard — no still-flagged row, nothing fires. `spamReasons`
 * stay untouched as history (the flag, not the reasons, drives exclusion).
 */
export async function acceptResponseAction(
  formId: string,
  responseId: string,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/responses/${responseId}`);
  try {
    const result = await acceptResponseAsOperator(formId, responseId, { type: "user", id: user.id });
    if (!result.ok) return { error: result.code };
    revalidatePath(`/forms/${formId}/responses`);
    revalidatePath(`/forms/${formId}/responses/${responseId}`);
    return {};
  } catch {
    return { error: "The response could not be accepted. Try again." };
  }
}

export async function deleteResponseAction(
  formId: string,
  responseId: string,
): Promise<{ error?: string }> {
  return deleteResponse(formId, responseId);
}

/** The spam banner's Reject: the same delete, audited with reason "spam" so Activity can tell it from a plain delete. */
export async function rejectSpamResponseAction(
  formId: string,
  responseId: string,
): Promise<{ error?: string }> {
  return deleteResponse(formId, responseId, { reason: "spam" });
}

async function deleteResponse(
  formId: string,
  responseId: string,
  auditMeta?: { reason: "spam" },
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/responses/${responseId}`);
  try {
    const result = await deleteResponseAsOperator(formId, responseId, { type: "user", id: user.id }, auditMeta);
    if (!result.ok) return { error: "This response no longer exists." };
    revalidatePath(`/forms/${formId}/responses`);
    revalidatePath(`/forms/${formId}/responses/${responseId}`);
    return {};
  } catch {
    return { error: "The response could not be deleted. Try again." };
  }
}

export async function restoreResponseAction(
  formId: string,
  responseId: string,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/responses/${responseId}`);
  try {
    const result = await restoreResponseAsOperator(formId, responseId, { type: "user", id: user.id });
    if (!result.ok) return { error: result.code };
    revalidatePath(`/forms/${formId}/responses`);
    revalidatePath(`/forms/${formId}/responses/${responseId}`);
    return {};
  } catch {
    return { error: "The response could not be restored. Try again." };
  }
}

function revalidateFormLifecycle(formId: string) {
  revalidatePath("/forms");
  revalidatePath(`/forms/${formId}/build`);
  revalidatePath(`/forms/${formId}/versions`);
}

export async function unpublishFormAction(formId: string): Promise<void> {
  const user = await requirePageUser(`/forms/${formId}/build`);
  const result = await unpublishForm(formId, { type: "user", id: user.id });
  if (!result.ok) throw new Error("form not found");
  revalidateFormLifecycle(formId);
}

/**
 * The forms list's Reopen: a closed form takes responses again on the version
 * it was closed on. Unlike publishing, no unpublished edits go live with it.
 */
export async function reopenFormAction(formId: string): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  // The shared path (MCP's reopen_form calls it too).
  const reopened = await reopenForm(formId, { type: "user", id: user.id }).catch((e: unknown) => {
    if (e instanceof PublicFormsOff) return e;
    throw e;
  });
  if (reopened instanceof PublicFormsOff) return { error: reopened.message };
  if (!reopened.ok) return { error: "Only a closed form whose live version was not withdrawn can be reopened. Publish from the builder to open it again." };
  revalidateFormLifecycle(formId);
  return {};
}

/**
 * The forms list's Delete, for a draft that was never published and has no
 * responses at all (test and unfinished ones included): nothing anyone sent is
 * lost. Anything else is closed instead, so its responses stay.
 */
export async function deleteFormAction(formId: string): Promise<FormActionState> {
  const user = await requirePageUser("/forms");
  // The shared path (MCP's delete_form calls it too).
  const deleted = await deleteDraftForm(formId, { type: "user", id: user.id });
  if (!deleted.ok) return { error: "Only a draft that was never published and has no responses can be deleted. Close it instead." };
  revalidatePath("/forms");
  return {};
}

export async function withdrawVersionAction(formId: string, versionId: string): Promise<void> {
  const user = await requirePageUser(`/forms/${formId}/versions`);
  const result = await withdrawVersion(formId, { type: "user", id: user.id }, versionId);
  if (!result.ok) throw new Error("version not found");
  revalidateFormLifecycle(formId);
}

export async function restoreVersionAction(formId: string, versionId: string): Promise<void> {
  const user = await requirePageUser(`/forms/${formId}/versions`);
  const result = await restoreVersion(formId, { type: "user", id: user.id }, versionId);
  if (!result.ok) throw new Error("version not found");
  revalidateFormLifecycle(formId);
}

async function formExists(formId: string): Promise<boolean> {
  const rows = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, formId)).limit(1);
  return rows.length > 0;
}

export async function addRecipientsAction(
  formId: string,
  lines: string,
  opts: { authMode: "link" | "otp"; singleUse: boolean; expiresDays?: number },
): Promise<{ created: number; invalid: number; duplicates?: number; error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (opts.authMode !== "link" && opts.authMode !== "otp") {
    return { created: 0, invalid: 0, error: "Choose an access mode." };
  }
  if (!(await formExists(formId))) return { created: 0, invalid: 0, error: "The form could not be found." };

  const parsed = parseRecipientLines(lines);
  if (parsed.rows.length === 0) {
    return { created: 0, invalid: parsed.invalid.length, error: "Enter at least one recipient, one per line." };
  }

  const days = opts.expiresDays;
  const expiresAt = typeof days === "number" && Number.isFinite(days) && days > 0
    ? new Date(Date.now() + Math.floor(days) * 86_400_000)
    : undefined;

  try {
    const result = await addRecipients(formId, { type: "user", id: user.id }, parsed.rows, {
      authMode: opts.authMode,
      singleUse: opts.singleUse === true,
      expiresAt,
    });
    revalidatePath(`/forms/${formId}/share`);
    return { created: result.created, invalid: result.invalid + parsed.invalid.length, duplicates: result.duplicates };
  } catch {
    return { created: 0, invalid: 0, error: "The recipients could not be added. Try again." };
  }
}

export async function sendInviteAction(
  formId: string,
  recipientId: string,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  try {
    const result = await sendInvite(formId, { type: "user", id: user.id }, recipientId);
    if (!result.ok) return { error: result.code };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The invite could not be sent. Try again." };
  }
}

export async function sendAllInvitesAction(
  formId: string,
): Promise<{ sent: number; limited?: boolean; mailOff?: boolean; error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  try {
    const unsent = await db
      .select({ id: recipients.id })
      .from(recipients)
      .where(and(eq(recipients.formId, formId), eq(recipients.status, "created"), isNull(recipients.deletedAt)))
      .orderBy(asc(recipients.createdAt));

    let sent = 0;
    for (const row of unsent) {
      const result = await sendInvite(formId, { type: "user", id: user.id }, row.id);
      if (!result.ok && result.code === "mail_off") return { sent, mailOff: true }; // no mail service: none can go out
      if (!result.ok && result.code === "email_limited") {
        revalidatePath(`/forms/${formId}/share`);
        return { sent, limited: true };
      }
      if (result.ok) sent += 1;
    }
    revalidatePath(`/forms/${formId}/share`);
    return { sent };
  } catch {
    return { sent: 0, error: "The invites could not be sent. Try again." };
  }
}

export async function deleteRecipientAction(
  formId: string,
  recipientId: string,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  try {
    await deleteRecipient(formId, { type: "user", id: user.id }, recipientId);
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The recipient could not be deleted. Try again." };
  }
}

export async function updateRecipientPrefillAction(
  formId: string,
  recipientId: string,
  lines: string,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);

  const prefill: Record<string, string> = {};
  for (const raw of lines.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const separator = line.indexOf("=");
    const key = separator === -1 ? "" : line.slice(0, separator).trim();
    if (!key) return { error: "Each line must be key=value." };
    prefill[key] = line.slice(separator + 1).trim();
  }

  try {
    await updateRecipientPrefill(formId, { type: "user", id: user.id }, recipientId, prefill);
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The prefill could not be saved. Try again." };
  }
}

export async function setRespondentLinkTemplateAction(
  formId: string,
  template: string | null,
): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);

  try {
    // The shared path (MCP's set_respondent_link_template calls it too):
    // validated against the allowed origins under the row lock, merged into
    // settings, audited as form.link_template.
    const outcome = await setRespondentLinkTemplate(formId, { type: "user", id: user.id }, template);
    if (outcome === "not_found") return { error: "The form could not be found." };
    if (outcome !== "saved") return { error: outcome };
    revalidatePath(`/forms/${formId}/share`);
    return {};
  } catch {
    return { error: "The link template could not be saved. Try again." };
  }
}
