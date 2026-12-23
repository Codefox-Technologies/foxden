import { z } from "zod/v3";

/**
 * Wire schemas for the recipient-facing /api/v1 endpoints of a form (plan 9
 * Task 6): recipients list/add, reminders, destinations list/patch, delivery
 * log. Corsac's convention: snake_case query params, camelCase response
 * bodies.
 */

export const addRecipientsBodySchema = z.object({
  // Format is NOT validated here: `addRecipients` counts bad emails into
  // `invalid` (dashboard parity) instead of 422ing the whole batch. The 1000
  // cap mirrors the dashboard paste path's MAX_LINES.
  recipients: z
    .array(z.object({ email: z.string().min(1), name: z.string().optional() }))
    .min(1)
    .max(1000),
  auth_mode: z.enum(["link", "otp"]),
  single_use: z.boolean().optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
  prefill: z.record(z.string(), z.string()).optional(),
});

/**
 * PATCH body: `enabled` and/or `mapping` ONLY (§11: URL, secret and pairing
 * are dashboard-only). The route names any other key in a 422 before this
 * schema runs; `.strict()` is the belt behind that check.
 */
export const patchDestinationBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    mapping: z.record(z.string(), z.string()).optional(),
  })
  .strict();
