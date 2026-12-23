import { z } from "zod/v3";

/** strict(): a silently stripped `otp_required` would send without the requested OTP step-up. */
export const sendDocumentBodySchema = z
  .object({
    ordering: z.enum(["parallel", "sequential"]).optional(),
    emailSubject: z.string().nullable().optional(),
    emailMessage: z.string().nullable().optional(),
    otpRequired: z.boolean().optional(),
    /** Let a signer who has not started pass their part to someone else (default off). */
    signersMayDelegate: z.boolean().optional(),
    /** Days between reminders; 0 = off, null = instance default. */
    reminderCadenceDays: z.number().int().min(0).nullable().optional(),
    /** Max reminders per recipient (manual nudges count); null = instance default. */
    reminderCap: z.number().int().min(1).nullable().optional(),
    /** Optional signing deadline, ISO 8601 UTC, in the future; null = never expires. */
    expiresAt: z.string().datetime().nullable().optional(),
    /** Signer recipient ids in send order; positions become orderIndex 1..n. */
    signerOrder: z.array(z.string()).optional(),
  })
  .strict();
