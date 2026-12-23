import { z } from "zod/v3";

/** The evidence rules (token rotation, recipient_updated, fresh invite, viewed refusal) live in editRecipient. */
export const editRecipientBodySchema = z
  .object({
    name: z.string().min(1).optional(),
    email: z.string().email().optional(),
    // On a draft or a pending signer who has not finished (4 to 32 characters). The old code stops working at
    // once.
    accessCode: z.string().min(4).max(32).optional(),
  })
  .strict();
