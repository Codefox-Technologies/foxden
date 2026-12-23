import { z } from "zod/v3";
import { CONVERSATION_CHANNELS, CONVERSATION_SORTS, UPDATED_WITHIN, WAITING_OVER } from "@/lib/domain/conversation-list";
import { ATTACHMENTS_MAX_PER_MESSAGE, attachmentUploadSchema } from "@/lib/domain/attachments";

const inboxSlug = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100);
const cursor = z.string().min(1).max(1_000);

export const emptyInputSchema = z.object({}).strict();
export const loginInputSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(256),
}).strict();
export const firstManagerInputSchema = z.object({
  token: z.string().max(200).optional(),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(256),
}).strict();
export const passwordResetRequestSchema = z.object({ email: z.string().trim().email().max(320) }).strict();
export const passwordResetConfirmSchema = z.object({
  token: z.string().min(16).max(200),
  password: z.string().min(1).max(256),
}).strict();
export const visitorSessionInputSchema = z.object({
  inboxSlug,
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).optional(),
  carrier: z.enum(["cookie", "token"]).optional(),
  captchaToken: z.string().min(1).max(2048).optional(),
}).strict();
export const visitorEmailInputSchema = z.object({
  email: z.string().trim().email().max(320).nullable(),
}).strict();
export const conversationListInputSchema = z.object({
  inboxId: z.string().uuid().optional(),
  status: z.enum(["open", "waiting", "resolved", "unresolved"]).optional(),
  assigned: z.union([z.enum(["me", "unassigned"]), z.string().uuid()]).optional(),
  handledBy: z.enum(["agent", "people"]).optional(),
  channel: z.enum(CONVERSATION_CHANNELS).optional(),
  search: z.string().max(200).optional(),
  updatedWithin: z.enum(UPDATED_WITHIN).optional(),
  waitingOver: z.enum(WAITING_OVER).optional(),
  needs: z.enum(["me"]).optional(),
  tag: z.string().max(100).optional().describe("Only conversations carrying this tag. Matched after the same trimming and lower-casing a tag is stored with; list_tags names the tags in use."),
  sort: z.enum(CONVERSATION_SORTS).optional(),
  cursor: cursor.optional(),
}).strict();
export const conversationGetInputSchema = z.object({
  id: z.string().uuid(),
  before: cursor.optional(),
}).strict();
const conversationUpdateFields = z.object({
  expectedVersion: z.number().int().nonnegative(),
  status: z.enum(["open", "waiting", "resolved"]).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
}).strict();
export const conversationUpdateInputSchema = conversationUpdateFields.refine((input) => input.status !== undefined || input.assigneeId !== undefined);
export const staffMessageInputSchema = z.object({
  body: z.string(),
  kind: z.enum(["outgoing", "note"]),
  requestId: z.string().uuid(),
  expectedVersion: z.number().int().nonnegative(),
  aiRunId: z.string().uuid().optional(),
  // The same images, caps and checks as a visitor's message (`visitorMessageInputSchema`).
  attachments: z.array(attachmentUploadSchema).max(ATTACHMENTS_MAX_PER_MESSAGE).optional(),
}).strict();
// Plain objects rather than the refined schema above, because a `.refine()` wrapper does not survive
// rendering to JSON Schema.
export const conversationUpdateToolInputSchema = conversationUpdateFields.extend({ id: z.string().uuid() });
// The same images the composer pastes, as base64 (a `foxden-file:` handle becomes one at the gateway), under the
// HTTP body's own caps and checks: what a person can attach to a reply or a note, an agent can.
export const conversationMessageToolInputSchema = staffMessageInputSchema.extend({
  id: z.string().uuid(),
  attachments: staffMessageInputSchema.shape.attachments.describe("Images to send with the message, as the composer pastes them: each a `contentType` (PNG, JPEG, GIF or WebP) and its bytes as standard base64 `contentBase64`, no data: prefix. Optional; at most the composer's own count and size per image."),
});
// Returning a conversation to the agent: the route's own inline body (`expectedVersion`) with its path `id`.
export const conversationVersionToolInputSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().nonnegative(),
}).strict();

// Tags (lib/domain/staff.ts normalises them). The bound here is only a guard on the wire; the service's own rule
// (1 to 32 characters once trimmed) is what a person is told.
const tagText = z.string().max(100);
export const conversationTagInputSchema = z.object({
  tag: tagText.describe("The tag, up to 32 characters. Stored trimmed and lower-cased, so 'Billing ' and 'billing' are the same tag."),
}).strict();
export const conversationTagToolInputSchema = z.object({
  id: z.string().uuid().describe("The conversation's ID, from list_conversations or get_conversation."),
  tag: tagText.describe("The tag, up to 32 characters. Stored trimmed and lower-cased, so 'Billing ' and 'billing' are the same tag."),
}).strict();
export const tagListInputSchema = z.object({
  inboxId: z.string().uuid().optional().describe("Only tags on conversations in this inbox, from list_inboxes. Omit for every inbox you can see."),
}).strict();

export const visitorConversationInputSchema = z.object({
  inbox: inboxSlug,
  before: cursor.optional(),
}).strict();
export const visitorMessageInputSchema = z.object({
  body: z.string(),
  requestId: z.string().uuid(),
  attachments: z.array(attachmentUploadSchema).max(ATTACHMENTS_MAX_PER_MESSAGE).optional(),
}).strict();
export const visitorSeenInputSchema = z.object({
  upTo: z.string().uuid(),
}).strict();
export const attachmentGetInputSchema = z.object({
  id: z.string().uuid(),
}).strict();
// A chat channel: the name staff read and the address people are sent to. Both are checked again in the domain,
// which owns the slug's shape and the refusal sentence an operator sees.
export const inboxCreateInputSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().min(1).max(60),
}).strict();
export const inboxPathSchema = z.object({ id: z.string().uuid() }).strict();
export const inboxUpdateInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  retired: z.boolean().optional(),
}).strict();
/** The same change over MCP, where the inbox travels in the body rather than the path. */
export const inboxUpdateToolInputSchema = inboxUpdateInputSchema.extend({ id: z.string().uuid() });

export const staffPathSchema = z.object({ id: z.string().uuid() }).strict();

export const staffCreateInputSchema = z.object({
  email: z.string().trim().email().max(320),
  name: z.string().trim().min(1).max(200),
  password: z.string().min(12).max(256),
  role: z.enum(["admin", "member"]),
}).strict();
export const staffStatusInputSchema = z.object({ active: z.boolean() }).strict();
// Its own route and body: one route per thing changed, as the inbox grants are.
export const staffRoleInputSchema = z.object({ role: z.enum(["admin", "member"]) }).strict();
export const staffInboxGrantInputSchema = z.object({
  inboxId: z.string().uuid(),
  action: z.enum(["grant", "revoke"]),
}).strict();
// Granting or revoking one member's inbox access over MCP: the POST body with its path `id`, which is the staff
// account's.
export const staffInboxGrantToolInputSchema = staffInboxGrantInputSchema.extend({ id: z.string().uuid() });

export function searchParams(request: Request): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) values[key] = value;
  return values;
}
// The MCP forms of the rest of the workspace's screens (`lib/mcp/*-tools.ts`): each the HTTP body's own bounds, with
// every field described for the agent reading the tool list.
export const conversationIdToolInputSchema = z.object({
  id: z.string().uuid().describe("The conversation's ID, from list_conversations or get_conversation."),
}).strict();
export const inboxAssigneesToolInputSchema = z.object({
  inboxId: z.string().uuid().describe("The inbox's ID, from list_inboxes."),
}).strict();
export const attachmentDownloadToolInputSchema = z.object({
  id: z.string().uuid().describe("The attachment's ID, from a message's `attachments` in get_conversation."),
}).strict();
