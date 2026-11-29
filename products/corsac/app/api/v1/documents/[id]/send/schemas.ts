import { z } from "zod/v3";

/**
 * Optional POST /api/v1/documents/{id}/send body — send-time settings
 * applied via updateSendSettings before dispatch. Empty body → defaults.
 * strict(): request bodies reject unknown keys loudly (a silently-stripped
 * `otp_required` would send WITHOUT the requested OTP step-up) — the pinned
 * convention for every /api/v1 request-body schema.
 */
export const sendDocumentBodySchema = z
  .object({
    ordering: z.enum(["parallel", "sequential"]).optional(),
    emailSubject: z.string().nullable().optional(),
    emailMessage: z.string().nullable().optional(),
    otpRequired: z.boolean().optional(),
    /** Let a signer who has not started pass their part to someone else (default off). */
    signersMayDelegate: z.boolean().optional(),
    /** §9 auto-reminders: days between nudges; 0 = off, null = instance default. */
    reminderCadenceDays: z.number().int().min(0).nullable().optional(),
    /** §9: max reminders per recipient (manual nudges count); null = instance default. */
    reminderCap: z.number().int().min(1).nullable().optional(),
    /** Optional signing deadline, ISO 8601 UTC, in the future; null = never expires. */
    expiresAt: z.string().datetime().nullable().optional(),
    /** Signer recipient ids in send order; positions become orderIndex 1..n. */
    signerOrder: z.array(z.string()).optional(),
  })
  .strict();
