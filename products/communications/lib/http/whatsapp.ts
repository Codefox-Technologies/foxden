import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

// The four Meta credentials are write-only: checked with Meta, sealed, never returned (`{ set, hint }` only).
//
// Only their size is bounded here. What a usable value looks like belongs to `lib/whatsapp/connection.ts`, which
// says which one is wrong and where in Meta's dashboard to find it; a length rule in both places would answer the
// same mistake with two different sentences depending on which side refused first.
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

/**
 * One conversation, for the MCP window tool — the connector's one input with no HTTP route behind it. Not
 * `conversationGetInputSchema`: there is nothing here to paginate.
 */
export const whatsAppConversationInputSchema = z.object({ id: z.string().uuid() }).strict();

// The MCP writes (`lib/mcp/whatsapp-tools.ts`). Every one of them states what it last read, and none of them is
// optional with a default: a write that may be sent without the version the caller read is a write that can clobber
// a change it never saw, which is exactly the mistake an agent makes fastest.
export const whatsAppInboxInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  inboxId: z.string().uuid(),
}).strict();

/**
 * A delivery, and the state it was last read in.
 *
 * `expectedState` rather than a revision because these rows carry no revision; the state is their version, and
 * acting on a `failed` row the worker has since sent is the collision worth refusing. The states are listed rather
 * than free text so a nonsense value is refused before it reaches a query.
 */
export const whatsAppDeliveryActionInputSchema = z.object({
  id: z.string().uuid(),
  expectedState: z.enum(["pending", "sending", "failed", "held", "dead", "sent", "cancelled"]),
}).strict();
