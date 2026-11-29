import { z } from "zod/v3";
import { FIELD_TYPES } from "@/lib/documents/field-types";
import { RECIPIENT_ROLES } from "@/lib/documents/roles";

/**
 * Zod schemas for /api/v1/documents (spec §8: one schema per endpoint drives
 * validation, types, and generated OpenAPI). No Next/server imports — the
 * OpenAPI registry imports these objects directly.
 */

/** Multipart text fields on POST /documents; the PDF arrives as the `file` part.
 *  No `kind` — POST /templates is the sanctioned template-creation path. */
export const createDocumentFieldsSchema = z.object({
  title: z.string().min(1),
  test_mode: z.enum(["true", "false"]).optional(),
});

export const apiRecipientSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(RECIPIENT_ROLES),
  orderIndex: z.number().int().nullable(),
  authMethod: z.enum(["email_link", "email_link_otp", "email_link_code"]),
  roleName: z.string().nullable(),
  sentAt: z.string().nullable(),
  openedAt: z.string().nullable(),
  viewedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
  declineReason: z.string().nullable(),
  reminderCount: z.number().int(),
});

export const apiFieldSchema = z.object({
  id: z.string(),
  recipientId: z.string(),
  type: z.enum(FIELD_TYPES),
  page: z.number().int(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  required: z.boolean(),
  readOnly: z.boolean(),
  label: z.string().nullable(),
  value: z.string().nullable(),
  options: z.array(z.string()).nullable(),
  insertedAt: z.string().nullable(),
});

export const apiDocumentSchema = z.object({
  id: z.string(),
  kind: z.enum(["document", "template"]),
  title: z.string(),
  status: z.enum(["draft", "pending", "completed", "declined", "voided", "expired"]),
  ordering: z.enum(["parallel", "sequential"]),
  testMode: z.boolean(),
  distribution: z.enum(["email", "direct_link"]),
  emailSubject: z.string().nullable(),
  emailMessage: z.string().nullable(),
  otpRequired: z.boolean(),
  signersMayDelegate: z.boolean(),
  reminderCadenceDays: z.number().int().nullable(), // §9: 0 = off, null = instance default
  reminderCap: z.number().int().nullable(), // §9: null = instance default
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
  voidedAt: z.string().nullable(),
  recipients: z.array(apiRecipientSchema).optional(),
  fields: z.array(apiFieldSchema).optional(),
});

export const listDocumentsResponseSchema = z.object({
  data: z.array(apiDocumentSchema),
  nextCursor: z.string().nullable(),
});
