"use server";

import type { EnrichState } from "@/components/enrich-button";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import type { CustomColumn } from "@/modules/custom-fields/values";
import { makeCsvActions, type CsvPreviewState } from "@/lib/csv-import-action";
import type { SkippedDuplicate } from "@/modules/contacts/dedup";
import { requireUser } from "@/lib/session";
import { archiveContact, unarchiveContact, updateContact } from "@/modules/contacts/service";
import { enrichContact } from "@/modules/integrations/lusha/service";
import {
  startCall,
  type CallableField,
  type StartCallResult,
} from "@/modules/calls/click-to-call";
import {
  contactPatchFromForm,
  contactUpdateSchema,
} from "@/modules/contacts/validation";
import {
  commitImport,
  guessMapping,
  previewImport,
  type CsvField,
  type CsvRowPreview,
  type RefusedRow,
} from "@/modules/capture/csv";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { enforceRequired } from "@/modules/data-model/required";

export async function updateContactAction(
  contactId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = contactUpdateSchema.safeParse(contactPatchFromForm(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  try {
    await db.transaction(async (tx) => {
      await updateContact(tx, contactId, parsed.data, user.id, { attributeHistory: true });
      await enforceRequired(tx, "contact", contactId, parsed.data);
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/contacts");
  return {};
}

/**
 * Enrich a contact from Lusha (fills blank phone/email/title/LinkedIn/company/
 * location). Costs Lusha credits, so it's a deliberate click. `extraRevalidate`
 * is the caller's own page path (e.g. the lead detail) so both the lead and the
 * contact view refresh; null when called from the contact page itself.
 */
export async function enrichContactAction(
  contactId: string,
  extraRevalidate: string | null,
  _prev: EnrichState,
  _formData: FormData,
): Promise<EnrichState> {
  const user = await requireUser();
  const res = await enrichContact({ contactId, actorUserId: user.id, attributeHistory: true });
  if (!res.ok) {
    const messages: Record<typeof res.reason, string> = {
      no_contact: "Contact not found.",
      no_identity: "Not enough to search Lusha; add an email, LinkedIn URL, or a company.",
      not_found: "No match found in Lusha for this person.",
      not_configured: "Lusha isn't configured (set LUSHA_API_KEY).",
      rate_limited: "Lusha rate limit reached: try again in a minute.",
      auth: "Lusha rejected the API key.",
      error: res.detail ? `Lusha error: ${res.detail}` : "Lusha request failed.",
    };
    return { status: res.reason === "not_found" ? "empty" : "error", message: messages[res.reason] };
  }
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/contacts");
  if (extraRevalidate) revalidatePath(extraRevalidate);
  const credits = `${res.creditsCharged} credit${res.creditsCharged === 1 ? "" : "s"}`;
  if (res.filled.length === 0) {
    return { status: "empty", message: `Already complete: no new fields · ${credits}` };
  }
  const dnc = res.doNotCall ? " · ⚠ Do Not Call" : "";
  return { status: "ok", message: `Filled ${res.filled.join(", ")} · ${credits}${dnc}` };
}

/**
 * Toggle a contact's hard Do-Not-Call flag. A deliberate rep action (unlike
 * enrichment, which only ever raises it) — a rep can both set and clear it.
 * `extraRevalidate` refreshes the caller's own page (e.g. a lead detail).
 */
export async function setDoNotCallAction(
  contactId: string,
  next: boolean,
  extraRevalidate: string | null,
): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => updateContact(tx, contactId, { doNotCall: next }, user.id));
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/contacts");
  if (extraRevalidate) revalidatePath(extraRevalidate);
}

/**
 * Click-to-call: ring the acting rep's CloudTalk phone, then dial this contact and
 * bridge them (CloudTalk Make Call API). The number is read off the contact
 * server-side (the client only names which field), and Do-Not-Call is re-checked
 * there — the button hiding client-side is not the gate. Nothing on the page
 * changes, so no revalidate; the finished call auto-logs via the CloudTalk webhook.
 */
export async function startCallAction(
  contactId: string,
  field: CallableField,
): Promise<StartCallResult> {
  const user = await requireUser();
  return startCall(db, { actorUserId: user.id, contactId, field });
}

/** Fields the inline (double-click) editor may patch on a contact. Whitelisted so
 * a crafted client can't reach columns the edit form never exposes. */
const CONTACT_INLINE_FIELDS = [
  "firstName",
  "lastName",
  "jobTitle",
  "email",
  "phone",
  "hqPhone",
  "directPhone",
  "linkedinUrl",
  "companyName",
  "leadSource",
  "vertical",
  "companySize",
  "location",
  "preferredLanguage",
] as const;
type ContactInlineField = (typeof CONTACT_INLINE_FIELDS)[number];

/** Save a single contact field from the inline editor. Bound to (contactId, field)
 * on the page; the client passes the new value. Present-key patch, so every other
 * field is left untouched. Used by the Contact, Lead, Partner-lead and Partner
 * detail pages (their contact rows). */
export async function patchContactFieldAction(
  contactId: string,
  field: ContactInlineField,
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!CONTACT_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  // Picking the blank "—" on Lead Source / Company Size is an explicit clear, so
  // null the column rather than writing "" (matches the Lead page).
  let patch: Parameters<typeof updateContact>[2];
  if (value === "" && (field === "leadSource" || field === "companySize")) {
    patch = { [field]: null } as Parameters<typeof updateContact>[2];
  } else {
    const parsed = contactUpdateSchema.safeParse({ [field]: value });
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
    patch = parsed.data;
  }
  try {
    await db.transaction(async (tx) => {
      await updateContact(tx, contactId, patch, user.id, { attributeHistory: true });
      await enforceRequired(tx, "contact", contactId, patch);
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/contacts");
  revalidatePath("/leads");
  revalidatePath("/partner-leads");
  revalidatePath("/partners");
  return {};
}

export async function archiveContactAction(contactId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => archiveContact(tx, contactId, user.id));
  revalidatePath("/contacts");
  redirect("/contacts");
}

/** The undo for Archive, from the archived person's More menu (`unarchive_contact` over MCP). */
export async function unarchiveContactAction(contactId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => unarchiveContact(tx, contactId, user.id));
  revalidatePath("/contacts");
  revalidatePath(`/contacts/${contactId}`);
}

const contactCsv = makeCsvActions<CsvField, CsvRowPreview, Exclude<CsvCommitResult, { error: string }>>({
  entity: "contact",
  guess: guessMapping,
  preview: previewImport,
  commit: (tx, rows, mapping, fields, actorUserId) => commitImport(tx, rows, mapping, actorUserId, fields),
  path: "/contacts",
});

type CsvPreviewResult = CsvPreviewState<CsvField, CsvRowPreview>;

export async function previewCsvAction(formData: FormData): Promise<CsvPreviewResult> {
  return contactCsv.preview(formData);
}

export async function remapCsvAction(
  csvText: string,
  mapping: (CsvField | CustomColumn)[],
): Promise<CsvPreviewResult> {
  return contactCsv.remap(csvText, mapping);
}

type CsvCommitResult =
  | { created: number; merged: number; skipped: number; skippedDuplicates: SkippedDuplicate[]; refused: RefusedRow[] }
  | { error: string };

export async function commitCsvAction(
  csvText: string,
  mapping: (CsvField | CustomColumn)[],
): Promise<CsvCommitResult> {
  return contactCsv.commit(csvText, mapping);
}
