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
// The MCP forms of the conversation writes: the HTTP body's fields, plus the `id` that travels in the path over
// HTTP. Plain objects rather than the refined schema above, because the MCP SDK renders a tool's input schema to
// JSON Schema and a `.refine()` wrapper does not survive that; `updateConversation` refuses an empty change itself
// (`invalid_update`), so nothing is lost but the error's shape.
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
  inboxId: z.string().uuid().optional().describe("Only tags on conversations in this inbox, from get_workspace. Omit for every inbox you can see."),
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
/**
 * Managing a channel afterwards. No `slug`: the address is the uniqueness constraint on a channel and the half
 * already printed on somebody's card, so it is not editable from anywhere. `retired` true closes the address to
 * new conversations and false reopens it; both fields are optional, and a body carrying neither is refused by
 * the domain rather than silently doing nothing.
 */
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
// Enabling or disabling one account over MCP: the PATCH body with its path `id`.
export const staffStatusToolInputSchema = staffStatusInputSchema.extend({ id: z.string().uuid() });
// The one role field, shared by `PATCH /api/staff/:id/role` and `set_staff_role`, so neither door can accept a
// role the other refuses. Deliberately not merged into `staffStatusInputSchema`: a body carrying both would be
// two writes with one audit row, and one route per thing changed is what the inbox-grants route already does.
export const staffRoleInputSchema = z.object({ role: z.enum(["admin", "member"]) }).strict();
export const staffRoleToolInputSchema = staffRoleInputSchema.extend({ id: z.string().uuid() });
export const staffInboxGrantInputSchema = z.object({
  inboxId: z.string().uuid(),
  action: z.enum(["grant", "revoke"]),
}).strict();
// Granting or revoking one member's inbox access over MCP: the POST body with its path `id`, which is the staff
// account's, as it is for `set_staff_status`.
export const staffInboxGrantToolInputSchema = staffInboxGrantInputSchema.extend({ id: z.string().uuid() });

export function searchParams(request: Request): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) values[key] = value;
  return values;
}
// The bell's mark-read and clear (`/api/notifications`): these rows, or all of them when `ids` is absent.
export const notificationIdsInputSchema = z.object({ ids: z.array(z.string().uuid()).max(500).optional() }).strict();
// The bell's settings (`/api/notifications/preferences`): the shape here, then `readPreferencesChange` holds each topic
// and choice to what this person can choose. Culpeo has no digest, so `digest` is accepted by the shape and refused there.
export const notificationPreferencesInputSchema = z.object({
  choices: z.record(z.enum(["now", "digest", "off"])).optional(),
  inbox: z.record(z.boolean()).optional(),
  digest: z.string().max(64).optional(),
}).strict();

// The MCP forms of the rest of the workspace's screens (`lib/mcp/*-tools.ts`): each the HTTP body's own bounds, with
// every field described for the agent reading the tool list.
export const notificationIdsToolInputSchema = z.object({
  ids: notificationIdsInputSchema.shape.ids.describe("Notification IDs from list_notifications, up to 500. Omit to act on every one of your notifications."),
}).strict();
export const notificationPreferencesToolInputSchema = z.object({
  choices: notificationPreferencesInputSchema.shape.choices.describe("Per topic ID (from get_notification_preferences), whether it is emailed at once ('now') or not ('off'). Culpeo sends no digest, so 'digest' is refused."),
  inbox: notificationPreferencesInputSchema.shape.inbox.describe("Per topic ID, whether it reaches your notification feed (true) or not (false); only topics that offer the switch."),
  digest: notificationPreferencesInputSchema.shape.digest.describe("Not offered by Culpeo; any value is refused. Present only because the suite's settings shape carries it."),
}).strict();
export const conversationIdToolInputSchema = z.object({
  id: z.string().uuid().describe("The conversation's ID, from list_conversations or get_conversation."),
}).strict();
export const inboxAssigneesToolInputSchema = z.object({
  inboxId: z.string().uuid().describe("The inbox's ID, from get_workspace or list_inboxes."),
}).strict();
export const attachmentDownloadToolInputSchema = z.object({
  id: z.string().uuid().describe("The attachment's ID, from a message's `attachments` in get_conversation."),
}).strict();
export const updateApplyToolInputSchema = z.object({
  tag: z.string().max(200).describe("The release to move to: get_updates' newest release tag, exactly as it answered it."),
}).strict();
