import { z } from "zod/v3";

/**
 * PATCH /api/v1/recipients/{id} body — contact edits and the access code; the §5 evidence
 * rules (token rotation, recipient_updated, fresh invite, viewed-refusal)
 * live in editRecipient. strict(): unknown keys are a loud 422.
 */
export const editRecipientBodySchema = z
  .object({
    name: z.string().min(1).optional(),
    email: z.string().email().optional(),
    // Set or reset the access code (4 to 32 characters) on a draft or pending
    // signer who has not finished. The old code stops working at once.
    accessCode: z.string().min(4).max(32).optional(),
  })
  .strict();
