import { z } from "zod/v3";
import { RECIPIENT_ROLES } from "@/lib/documents/roles";

/** strict(): a silently dropped `order_index` would scramble sequential signing. */
export const addRecipientBodySchema = z
  .object({
    name: z.string().min(1),
    email: z.string().email(),
    role: z.enum(RECIPIENT_ROLES),
    orderIndex: z.number().int().optional(),
    authMethod: z.enum(["email_link", "email_link_otp", "email_link_code"]).optional(),
    // The code the sender shares out of band (4 to 32 characters). Implies authMethod "email_link_code"; stored
    // only as a hash and never returned. Signers on a document only.
    accessCode: z.string().min(4).max(32).optional(),
    // Template placeholders only (role label instantiation binds on);
    // ignored on kind-'document' drafts.
    roleName: z.string().min(1).optional(),
  })
  .strict();
