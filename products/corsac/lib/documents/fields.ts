import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fields } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getRecipient, requireDraftDocument, type RecipientRow } from "./recipients";
import { canOwnFields } from "./roles";
import { InvalidStateError } from "./service";

export type FieldRow = typeof fields.$inferSelect;

import { FIELD_TYPES, isChoiceType, parseFieldOptions, type FieldType } from "./field-types";
export { FIELD_TYPES };
export type { FieldType };

/** Invalid field input (geometry, type, assignment) — the document state is fine. */
export class InvalidFieldError extends Error {}

interface FieldGeometry {
  recipientId: string;
  type: FieldType;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  required: boolean;
  readOnly: boolean;
  value: string | null;
  options: string[] | null;
}

function validateField(
  f: FieldGeometry,
  pageCount: number,
  recipient: RecipientRow | null,
  docId: string,
): void {
  if (!(FIELD_TYPES as readonly string[]).includes(f.type))
    throw new InvalidFieldError(`unknown field type: ${f.type}`);
  if (!Number.isInteger(f.page) || f.page < 1 || f.page > pageCount)
    throw new InvalidFieldError(`page ${f.page} is out of range (document has ${pageCount} pages)`);
  // Fractions of page dimensions, top-left origin (spec §4).
  if (f.x < 0 || f.y < 0 || f.w <= 0 || f.h <= 0 || f.x + f.w > 1 || f.y + f.h > 1)
    throw new InvalidFieldError(
      "field box is out of page bounds (0 <= x,y; 0 < w,h; x+w <= 1; y+h <= 1)",
    );
  if (!recipient || recipient.documentId !== docId)
    throw new InvalidFieldError("recipient does not belong to this document");
  if (!canOwnFields(recipient.role))
    throw new InvalidFieldError(
      recipient.role === "cc"
        ? "fields can only be assigned to signer recipients"
        : `fields can only be assigned to signer recipients, not ${recipient.role}s`,
    );
  if (f.readOnly && f.required)
    throw new InvalidFieldError("a field cannot be both required and read-only");
  if (f.readOnly && !f.value)
    throw new InvalidFieldError("read-only fields require a prefill value");
  if (isChoiceType(f.type)) {
    const parsed = parseFieldOptions(f.options);
    if (!parsed.ok) throw new InvalidFieldError(parsed.error);
    if (f.value != null && !parsed.options.includes(f.value))
      throw new InvalidFieldError("the prefill value must be one of the options");
    f.options = parsed.options; // stored trimmed
  } else if (f.options != null) {
    throw new InvalidFieldError("options are only for dropdown and radio fields");
  }
}

export interface AddFieldInput {
  recipientId: string;
  type: FieldType;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  required?: boolean;
  readOnly?: boolean;
  label?: string;
  value?: string;
  /** Dropdown and radio only: the values a signer may pick (1 to 50, unique). */
  options?: string[];
  /** Set only by applyDetectedFields — absent/undefined means hand-placed. */
  detectedSource?: "acroform" | "tag" | "heuristic";
}

/**
 * What a field asks of its signer when the caller does not say: the builder's
 * rule (BuilderCanvas places every type but a checkbox as required), applied to
 * the API and MCP too. They used to default to optional, so a document built by
 * an agent could be finished at 0 of 5 fields and sealed with no signature. A
 * read-only field carries the sender's value and cannot be required.
 */
export function defaultRequired(input: { type: FieldType; readOnly?: boolean }): boolean {
  return !input.readOnly && input.type !== "checkbox";
}

export async function addField(outer: DbOrTx, docId: string, input: AddFieldInput): Promise<FieldRow> {
  return outer.transaction(async (dbx) => {
    const doc = await requireDraftDocument(dbx, docId);
    const candidate: FieldGeometry = {
      recipientId: input.recipientId,
      type: input.type,
      page: input.page,
      x: input.x,
      y: input.y,
      w: input.w,
      h: input.h,
      required: input.required ?? defaultRequired(input),
      readOnly: input.readOnly ?? false,
      value: input.value ?? null,
      options: input.options ?? null,
    };
    validateField(candidate, doc.pageCount ?? 0, await getRecipient(dbx, input.recipientId), docId);
    const [row] = await dbx
      .insert(fields)
      .values({
        id: newId("fld"),
        documentId: docId,
        ...candidate,
        label: input.label ?? null,
        detectedSource: input.detectedSource ?? null,
      })
      .returning();
    return row;
  });
}

export interface FieldPatch {
  recipientId?: string;
  type?: FieldType;
  page?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  required?: boolean;
  readOnly?: boolean;
  label?: string | null;
  value?: string | null;
  /** Dropdown and radio only; null clears. Dropped on its own when the type changes away. */
  options?: string[] | null;
}

export async function updateField(outer: DbOrTx, fieldId: string, patch: FieldPatch): Promise<FieldRow> {
  return outer.transaction(async (dbx) => {
    const [row] = await dbx.select().from(fields).where(eq(fields.id, fieldId)).limit(1);
    if (!row) throw new InvalidStateError(`field not found: ${fieldId}`);
    const doc = await requireDraftDocument(dbx, row.documentId);
    const merged: FieldGeometry = {
      recipientId: patch.recipientId ?? row.recipientId,
      type: (patch.type ?? row.type) as FieldType,
      page: patch.page ?? row.page,
      x: patch.x ?? row.x,
      y: patch.y ?? row.y,
      w: patch.w ?? row.w,
      h: patch.h ?? row.h,
      required: patch.required ?? row.required,
      readOnly: patch.readOnly ?? row.readOnly,
      value: patch.value === undefined ? row.value : patch.value,
      options: patch.options === undefined ? row.options : patch.options,
    };
    // Retyping a choice field to something else must not trip on options the
    // sender never touched; an explicit non-null patch still reaches validateField.
    if (!isChoiceType(merged.type) && patch.options === undefined) merged.options = null;
    const label = patch.label === undefined ? row.label : patch.label;
    validateField(merged, doc.pageCount ?? 0, await getRecipient(dbx, merged.recipientId), row.documentId);
    const [updated] = await dbx
      .update(fields)
      .set({ ...merged, label })
      .where(eq(fields.id, fieldId))
      .returning();
    return updated;
  });
}

export async function removeField(outer: DbOrTx, fieldId: string): Promise<void> {
  return outer.transaction(async (dbx) => {
    const [row] = await dbx.select().from(fields).where(eq(fields.id, fieldId)).limit(1);
    if (!row) throw new InvalidStateError(`field not found: ${fieldId}`);
    await requireDraftDocument(dbx, row.documentId);
    await dbx.delete(fields).where(eq(fields.id, fieldId));
  });
}
