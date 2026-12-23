"use server";

import type { EnrichState } from "@/components/enrich-button";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import type { CustomColumn } from "@/modules/custom-fields/values";
import { makeCsvActions, type CsvPreviewState } from "@/lib/csv-import-action";
import type { SkippedDuplicate } from "@/modules/contacts/dedup";
import { requireAdmin, requireUser } from "@/lib/session";
import { allowSwitchboard, archiveContact, unarchiveContact, updateContact } from "@/modules/contacts/service";
import { allowContactEmail } from "@/modules/messaging/unsubscribe";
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
import { lushaMissing } from "@/modules/integrations/lusha/missing";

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
 * Fills blanks only. Costs Lusha credits, so it is a deliberate click. `extraRevalidate` is the caller's
 * own page path; null from the contact page itself.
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
      not_configured: lushaMissing(),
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
 * A rep can set and clear it, but one a data provider raised is cleared only by somebody who can manage
 * Fennec.
 */
export async function setDoNotCallAction(
  contactId: string,
  next: boolean,
  extraRevalidate: string | null,
): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => updateContact(tx, contactId, { doNotCall: next }, user.id));
  } catch (err) {
    return actionError(err, "Calls could not be changed. Try again.");
  }
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/contacts");
  if (extraRevalidate) revalidatePath(extraRevalidate);
  return {};
}

/** Allow calls again to the switchboard this contact shares, refused for everyone on it. */
export async function allowSwitchboardAction(contactId: string, extraRevalidate: string | null): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => allowSwitchboard(tx, contactId, user.id));
  } catch (err) {
    return actionError(err, "Calls could not be changed. Try again.");
  }
  revalidatePath(`/contacts/${contactId}`);
  if (extraRevalidate) revalidatePath(extraRevalidate);
  return {};
}

/**
 * For a person who can manage Fennec, on the contact's page; no tool does it. A stop asked for after that
 * page was drawn stays.
 */
export async function allowEmailAction(contactId: string, seenAt: string): Promise<ActionState> {
  const user = await requireAdmin();
  const seen = new Date(seenAt);
  if (Number.isNaN(seen.getTime())) return { error: "Reload the page and try again." };
  try {
    const done = await allowContactEmail(db, { contactId, seenAt: seen, actorUserId: user.id });
    revalidatePath(`/contacts/${contactId}`);
    return done === "newer" ? { error: "They asked again to stop since this page was opened, so nothing was changed. Read it again first." } : {};
  } catch (err) {
    return actionError(err, "Email could not be allowed again. Try again.");
  }
}

/**
 * The number is read off the contact on the server (the client only names which field), and Do-Not-Call is
 * re-checked there: hiding the button is not the gate. The finished call is logged by the CloudTalk
 * webhook.
 */
export async function startCallAction(
  contactId: string,
  field: CallableField,
): Promise<StartCallResult> {
  const user = await requireUser();
  return startCall(db, { actorUserId: user.id, contactId, field });
}

/** An allow-list, so a crafted client cannot reach columns the edit form never exposes. */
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

export async function patchContactFieldAction(
  contactId: string,
  field: ContactInlineField,
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!CONTACT_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  // The blank option is an explicit clear, so null the column rather than writing "".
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
