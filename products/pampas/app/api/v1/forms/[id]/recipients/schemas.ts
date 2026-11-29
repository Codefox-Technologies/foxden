import { extendV3ZodWithOpenApi } from "@/lib/api/zod-openapi";
import { z } from "zod/v3";

/**
 * Wire schemas for the recipient-facing /api/v1 endpoints of a form (plan 9
 * Task 6): recipients list/add, reminders, destinations list/patch, delivery
 * log. Corsac's convention: snake_case query params, camelCase response
 * bodies. The `.openapi()` calls are metadata only (names + descriptions for
 * lib/api/openapi.ts) — they never change what parses.
 */

extendV3ZodWithOpenApi();

export const addRecipientsBodySchema = z.object({
  // Format is NOT validated here: `addRecipients` counts bad emails into
  // `invalid` (dashboard parity) instead of 422ing the whole batch. The 1000
  // cap mirrors the dashboard paste path's MAX_LINES.
  recipients: z
    .array(z.object({ email: z.string().min(1), name: z.string().optional() }))
    .min(1)
    .max(1000)
    .openapi({
      description:
        "Up to 1000 per call. Email format is judged by the service: bad addresses count into `invalid`, never a 422 for the batch (dashboard parity).",
    }),
  auth_mode: z.enum(["link", "otp"]),
  single_use: z.boolean().optional(),
  expires_at: z.string().datetime({ offset: true }).optional().openapi({
    description: "ISO 8601 with offset; links stop working after this instant.",
  }),
  prefill: z.record(z.string(), z.string()).optional().openapi({
    description: "Field key → prefilled value. Values never read back out of this API.",
  }),
});

export const addRecipientsResponseSchema = z.object({
  created: z.number().int(),
  invalid: z.number().int(),
  duplicates: z.number().int().openapi({ description: "Addresses the form already had, or repeated in the batch (case ignored): skipped, never invited twice." }),
});

/**
 * `listRecipients` row minus `tokenHash` (never selected) and minus prefill
 * VALUES — `prefillKeys` carries the keys only (values are
 * respondent-adjacent data).
 */
export const recipientRowSchema = z
  .object({
    id: z.string(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    authMode: z.enum(["link", "otp"]),
    singleUse: z.boolean(),
    status: z.enum(["created", "sent", "opened", "started", "submitted", "expired"]),
    reminderCount: z.number().int(),
    lastRemindedAt: z.string().nullable(),
    remindersStopped: z.boolean(),
    expiresAt: z.string().nullable(),
    prefillKeys: z.array(z.string()).openapi({
      description: "The prefill KEYS only; values are respondent-adjacent data and never serialize.",
    }),
  })
  .openapi("Recipient", { description: "A recipient; tokens and prefill values never serialize." });

export const listRecipientsResponseSchema = z.object({
  data: z.array(recipientRowSchema),
});

/** `sendRemindersNow` counts, returned as-is. */
export const sendRemindersResponseSchema = z.object({
  invited: z.number().int(),
  reminded: z.number().int(),
  skipped: z.number().int(),
});

/**
 * Destination config, redacted for the API: the webhook URL is host + path
 * only (never query, never credentials) and the secret never serializes —
 * mirror of the dashboard's `shapeConfig` with the URL tightened.
 */
export const destinationConfigSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("email_notify"),
    to: z.array(z.string()),
    subject: z.string().optional(),
    replyToFieldId: z.string().optional(),
  }),
  z.object({
    type: z.literal("auto_reply"),
    emailFieldId: z.string(),
    includeAnswers: z.boolean(),
    includeRightsLink: z.boolean(),
  }),
  z.object({
    type: z.literal("webhook"),
    url: z.string().openapi({
      description: "Redacted to host + path; never scheme, credentials, query, or fragment.",
    }),
    events: z.array(z.string()),
    profile: z.enum(["den", "standard"]),
  }),
  z.object({
    type: z.literal("fennec"),
    mapping: z.record(z.string(), z.string()),
  }),
]);

export const destinationRowSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    enabled: z.boolean(),
    frequency: z.string(),
    config: destinationConfigSchema,
  })
  .openapi("Destination", {
    description: "A destination with its config redacted; secrets and full webhook URLs are dashboard-only.",
  });

export const listDestinationsResponseSchema = z.object({
  data: z.array(destinationRowSchema),
});

/**
 * PATCH body: `enabled` and/or `mapping` ONLY (§11: URL, secret and pairing
 * are dashboard-only). The route names any other key in a 422 before this
 * schema runs; `.strict()` is the belt behind that check.
 */
export const patchDestinationBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    mapping: z.record(z.string(), z.string()).optional().openapi({
      description: "Fennec destinations only: field key → Fennec attribute, revalidated against the working definition.",
    }),
  })
  .strict();

export const patchDestinationResponseSchema = z.object({ ok: z.literal(true) });

/** A `deliveries` row as stored, dates as ISO strings. */
export const deliverySchema = z.object({
  id: z.string(),
  destinationId: z.string(),
  event: z.string(),
  responseId: z.string().nullable(),
  recipientId: z.string().nullable(),
  status: z.string(),
  attempts: z.number().int(),
  lastStatusCode: z.number().int().nullable(),
  lastError: z.string().nullable(),
  payloadHash: z.string().nullable(),
  replayOf: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** An attempt as stored — signature redacted and body scrubbed at write. */
export const deliveryAttemptSchema = z.object({
  id: z.string(),
  deliveryId: z.string(),
  at: z.string(),
  statusCode: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  requestHeaders: z.record(z.string(), z.string()).nullable(),
  responseHeaders: z.record(z.string(), z.string()).nullable(),
  responseBody: z.string().nullable(),
  error: z.string().nullable(),
});

/** The `listDeliveryLog` row shape, keyset-paginated on (created_at, id). */
export const deliveryLogRowSchema = z
  .object({
    delivery: deliverySchema,
    attempts: z.array(deliveryAttemptSchema).openapi({
      description: "Attempts as stored; signatures redacted and bodies scrubbed at write time.",
    }),
  })
  .openapi("DeliveryLogRow", { description: "One delivery with its attempts." });

export const listDeliveriesResponseSchema = z.object({
  data: z.array(deliveryLogRowSchema),
  nextCursor: z.string().nullable().openapi({
    description: "Pass as `cursor` for the next page; null on the last page.",
  }),
});
