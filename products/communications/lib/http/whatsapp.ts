import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

// The four Meta credentials are write-only: checked with Meta, sealed, never returned (`{ set, hint }` only).
export const whatsAppConnectionInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  phoneNumberId: z.string().max(40),
  // A permanent System User token is long: a few hundred characters, with no documented ceiling.
  accessToken: z.string().max(500),
  appSecret: z.string().max(200),
  verifyToken: z.string().max(200),
  inboxId: z.string().uuid(),
}).strict();

export function parseWhatsAppConnectionInput(value: unknown): z.infer<typeof whatsAppConnectionInputSchema> {
  const result = whatsAppConnectionInputSchema.safeParse(value);
  if (!result.success) {
    throw new AppError("invalid_whatsapp_connection", 400, "Supply the revision you last read, the phone number id, the access token, the app secret, the verify token and the inbox this number routes to.");
  }
  return result.data;
}

export const whatsAppRevisionInputSchema = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();

// The MCP writes (`lib/mcp/whatsapp-tools.ts`). Every one of them states what it last read, and none of them is
// optional with a default: a write that may be sent without the version the caller read is a write that can clobber
// a change it never saw, which is exactly the mistake an agent makes fastest.
export const whatsAppInboxInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  inboxId: z.string().uuid(),
}).strict();
