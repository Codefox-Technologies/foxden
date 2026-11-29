import { returnToAgent } from "@/lib/ai/agent";
import { dismissAiRun, requestAiRun } from "@/lib/ai/service";
import type { StaffUser } from "@/lib/auth/types";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { addConversationTag, getStaffAttachment, listAssignees, removeConversationTag, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { addLeadInFennec, fennecViewFor } from "@/lib/fennec";
import { aiRunGetInputSchema, aiRunRequestToolInputSchema } from "@/lib/http/assistance";
import { consumeLimit } from "@/lib/http/limits";
import {
  attachmentDownloadToolInputSchema, attachmentGetInputSchema, conversationIdToolInputSchema, conversationMessageToolInputSchema, conversationTagToolInputSchema,
  conversationUpdateToolInputSchema, conversationVersionToolInputSchema, inboxAssigneesToolInputSchema,
} from "@/lib/http/schemas";
import { getObjectStream } from "@/lib/storage";
import { failure, readAnnotations, run as read, runOutside, writeAnnotations, type ToolRegistrar } from "./shared";

// What an operator does to a conversation, over MCP: answer it, note something on it, change its status or
// assignee, tag it, hand it back to the agent, ask the agent for a draft or a summary, drop one, read who it can be
// handed to, look the visitor up in Fennec and add them there as a lead, and open an image it carries.
//
// Every tool calls the same service the browser route calls — `sendStaffMessage`, `updateConversation`,
// `returnToAgent`, `requestAiRun`, `dismissAiRun` — so the inbox grant, the version check, the ownership rule
// ("take over this conversation before replying"), the idempotency comparison and the audit row happen once, in
// the place the workspace also goes through. A member's key therefore reaches exactly the inboxes a member's
// screen does.
//
// `takeOver` and `handoff` (`lib/ai/agent.ts`) have no tools of their own on purpose: both take a live
// transaction and a policy row rather than an actor, and neither checks access, because neither is a door —
// taking a conversation over is what replying, noting or updating already does inside those transactions, and
// handing one off is a decision the agent's dispatch makes about its own run.
//
// The writes answer with the conversation or the run they touched, so they carry the visitor's words as a read does.

export function registerConversationTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("send_message", {
    description: "Send a reply to the visitor (kind 'outgoing') or add a private internal note (kind 'note') on one visible conversation, optionally sending a ready assistance draft by its `aiRunId` and images as `attachments`. Supply the conversation version last read and a `requestId` you generated: the same `requestId` with the same text sends once, and with different text is refused. A reply takes the conversation over from the agent, assigns it to you if nobody holds it, and, where the inbox posts to Slack, is posted to its staff channel too. A note never reaches the visitor. Staff with access to the inbox; a reply needs the conversation unassigned or assigned to you.",
    inputSchema: conversationMessageToolInputSchema,
    // Idempotent on its `requestId`, which is why the argument is required rather than generated here: a caller
    // that cannot see whether its first call landed must be able to repeat it without sending twice. Generating
    // one per call would make every retry a second message.
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ id, ...input }) => runOutside(async () => {
    // The same bucket and bounds the HTTP route consumes (`app/api/conversations/[id]/messages/route.ts`), under
    // the same key, so a key and a browser session share one operator's budget instead of having one each.
    await consumeLimit(db, `staff-message:${actor.id}`, 30, 60);
    return sendStaffMessage(db, actor, id, input);
  }));

  server.registerTool("update_conversation", {
    description: "Change one visible conversation's status ('open', 'waiting', 'resolved') or its assignee (a user ID, or null to unassign), or both. Supply the version last read. The assignee must be an active person who can manage Culpeo, or a person who can use it and was granted this inbox. Updating takes the conversation over from the agent, and where the inbox posts to Slack it queues a thread update. Staff with access to the inbox.",
    inputSchema: conversationUpdateToolInputSchema,
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ id, ...input }) => runOutside(() => updateConversation(db, actor, id, input)));

  // No `expectedVersion`: a tag changes nothing a reply or a draft was written against, so it neither needs the
  // version nor bumps it. Repeating either call is harmless, which is what the idempotent hint says.
  server.registerTool("add_conversation_tag", {
    description: "Put a tag (a short label such as 'billing' or 'refund') on one visible conversation. The tag is stored trimmed and lower-cased, up to 32 characters; a tag the conversation already carries is left as it is, and a conversation carries at most 10. Answers with the conversation, its `tags` included. Recorded in the audit log. Staff with access to the inbox.",
    inputSchema: conversationTagToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, tag }) => runOutside(() => addConversationTag(db, actor, id, { tag })));

  server.registerTool("remove_conversation_tag", {
    description: "Take a tag off one visible conversation. A tag it does not carry is nothing to remove. Answers with the conversation, its `tags` included. Recorded in the audit log. Staff with access to the inbox.",
    inputSchema: conversationTagToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, tag }) => runOutside(() => removeConversationTag(db, actor, id, { tag })));

  server.registerTool("return_conversation_to_agent", {
    description: "Hand one visible conversation back to the agent, so the agent answers the visitor's next message instead of a person. Supply the version last read. The inbox must be in auto mode; a conversation the agent already holds is left alone. Any pending staff reply draft is retired with the return, and the still-waiting line may be sent once more on the next wait. Staff with access to the inbox.",
    inputSchema: conversationVersionToolInputSchema,
    // openWorld: what this arms is a model answering a visitor unreviewed. The call itself only moves state, but a
    // client deciding whether to confirm should be told where the next reply comes from.
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ id, expectedVersion }) => runOutside(() => returnToAgent(db, actor, id, expectedVersion)));

  server.registerTool("request_ai_run", {
    description: "Ask the agent for a reply draft or an internal summary of one visible conversation. Supply the version last read and a `requestId` you generated; the same `requestId` returns the same run. The inbox must not have assistance off, a provider must be configured, a reply needs the conversation unassigned or assigned to you and not held by the agent, and only one run of each kind can be in flight. The draft is written by a model and returned by `get_ai_run` when it is ready; nothing reaches the visitor until it is sent. Staff with access to the inbox.",
    inputSchema: aiRunRequestToolInputSchema,
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ id, ...input }) => runOutside(() => requestAiRun(db, actor, id, input)));

  server.registerTool("dismiss_ai_run", {
    description: "Dismiss one of your own assistance runs, so its draft can never be sent and the conversation's slot is free for another. A run that was already sent or dismissed is left as it is. Only the operator who requested the run may dismiss it.",
    inputSchema: aiRunGetInputSchema,
    // No concurrency argument, because a run carries no version: what refuses a collision is the run's own state —
    // the service locks the row, dismisses only a run that is neither sent nor already dismissed, and refuses
    // anybody but its requester. A caller cannot dismiss a draft that has since gone out.
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async ({ id }) => runOutside(() => dismissAiRun(db, actor, id)));

  server.registerTool("list_assignees", {
    description: "List who a conversation in one inbox can be handed to, as the thread's owner picker shows them: each person's ID, name and email. Pass an ID as update_conversation's `assigneeId`; that call applies the same rule (an active person who can manage Culpeo, or one who can use it and was granted the inbox). Staff with access to the inbox.",
    inputSchema: inboxAssigneesToolInputSchema,
    annotations: readAnnotations,
  }, async ({ inboxId }) => read(async () => ({ assignees: await listAssignees(db, actor, inboxId) })));

  // What Fennec holds is written by other people (names, companies), so it carries the untrusted note too.
  server.registerTool("get_fennec_person", {
    description: "Look the visitor of one visible conversation up in Fennec, the CRM, by the email they gave, as the conversation's side panel does: `state` 'off' (Culpeo is not paired with Fennec, or the visitor left no email), 'unreachable' (Fennec did not answer), or 'known' with up to five `matches` (each a Fennec contact, company and link) and `unverified` true when the email is the visitor's own word from a web chat. Staff with access to the inbox.",
    inputSchema: conversationIdToolInputSchema,
    annotations: { ...readAnnotations, openWorldHint: true },
  }, async ({ id }) => runOutside(() => fennecViewFor(db, actor, id)));

  server.registerTool("add_fennec_lead", {
    description: "Add the visitor of one visible conversation to Fennec, the CRM, as an inbound lead, as the side panel's Add as a lead does: their name and email, their first message as the note, and a link back to this conversation; the lead goes to the Fennec user with your email when there is one. A second call for the same conversation answers the same lead (`created` false). Refused when Culpeo is not paired with Fennec or the visitor left no email. Recorded in the audit log. Staff with access to the inbox.",
    inputSchema: conversationIdToolInputSchema,
    // openWorld: it writes a lead in another product. Idempotent: Fennec answers the same lead to a repeat.
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ id }) => read(() => addLeadInFennec(db, actor, id)));

  server.registerTool("get_attachment", {
    description: "Confirm one attachment on a visible conversation's message can be read, and get its media type and the HTTP path its bytes are served from. The bytes themselves are never returned: an upload inlined into a tool result costs the caller its context and tells it nothing a fetch would not.",
    inputSchema: attachmentGetInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => read(async () => {
    // The storage key stays here. It is this instance's internal object layout, of no use to a caller that cannot
    // reach the bucket, and the service's access check is what this tool is really answering.
    const { contentType } = await getStaffAttachment(db, actor, id);
    return { id, contentType, path: `/api/attachments/${id}` };
  }));

  server.registerTool("download_attachment", {
    description: "Get one image attached to a message on a visible conversation, as the thread shows it: the file itself (PNG, JPEG, GIF or WebP) as an embedded resource, with its media type and size. Use get_attachment instead to check it can be read without fetching the bytes. Staff with access to the inbox.",
    inputSchema: attachmentDownloadToolInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => {
    try {
      // The same access check and the same stored object the thread's image request reads (`app/api/attachments/[id]`).
      const { storageKey, contentType } = await getStaffAttachment(db, actor, id);
      const bytes = new Uint8Array(await new Response(getObjectStream(storageKey)).arrayBuffer());
      const extension = contentType.split("/")[1] ?? "bin";
      return fileToolResult(
        { bytes, mimeType: contentType, fileName: `attachment-${id}.${extension}`, url: `${config().BASE_URL}/api/attachments/${id}` },
        { id },
      );
    } catch (error) {
      return failure(error);
    }
  });
}
