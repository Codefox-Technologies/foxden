import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { setAiPolicy } from "@/lib/ai/policy";
import { listStaff, setInboxAccess } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { exportDataRecorded } from "@/lib/domain/export";
import { listChannels } from "@/lib/domain/channels";
import { createInboxChannel, updateInboxChannel } from "@/lib/domain/inboxes";
import { setEmbedSettings } from "@/lib/embed/settings";
import { aiPolicyToolInputSchema } from "@/lib/http/assistance";
import { embedSettingsToolInputSchema } from "@/lib/http/embed";
import { emptyInputSchema, inboxCreateInputSchema, inboxUpdateToolInputSchema, staffInboxGrantToolInputSchema } from "@/lib/http/schemas";
import { failure, readAnnotations, run as read, writeAnnotations, type ToolRegistrar } from "./shared";

// What an administrator sets up, over MCP: the assistance policy for an inbox, the website widget, the channels
// themselves, which inboxes a colleague may see, and the export as a file. Accounts, roles and updates are Admin's
// tools: this server is reached only through Admin's gateway, and there Admin holds both.
//
// Every tool calls the same service the browser route calls, so the administrator check, the inbox grant, the
// revision check, the last-administrator invariant and the audit row happen once.
//
// Two things are deliberately absent, and a reader looking for them should find this instead:
//
//  - **No tool accepts or returns a credential.** `provisionUser` takes a password. A credential passed as a tool
//    argument travels through the calling agent's transcript and whatever logs sit between, which is how a secret
//    escapes for good; this project has already lost one that way.
//  - **No erasing a visitor.** `eraseVisitor` (lib/domain/erase.ts) cannot be undone, and an agent here reads text
//    a visitor wrote; one injected line must never be able to delete somebody's history. It stays a manager's
//    button in the conversation's context panel, behind a confirmation.
//
// `export_data` hands the export over as a file, not as tool text: the gateway keeps an embedded file as one of the
// person's files and answers with its handle, so the tens of megabytes never reach the model's context.

export function registerAdminTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("set_ai_policy", {
    description: "Set one inbox's assistance policy: `mode` ('off', 'draft' so staff can ask for drafts, or 'auto' so the agent answers visitors unreviewed), the agent's name and handoff message, the auto daily limit and per-conversation guard, and the conversation-policy switches and lines. Supply the `expectedRevision` last read. Draft and auto are refused (`ai_unavailable`, with the reason) while no model is available: Culpeo not connected to Foxden Admin, or Admin saying it has no model for Culpeo or has switched its AI off; `get_ai_policy` reads that as `aiBlocked`. Auto mode additionally needs `acknowledged: true` and a passing live evaluation on record for the configured provider, and is refused without either. Only people who can manage Culpeo, while active, with access to the inbox.",
    inputSchema: aiPolicyToolInputSchema,
    // Not openWorld: this call reaches nothing but this instance's database. What it can arm — a model replying
    // to visitors — reaches the world through `request_ai_run` and the worker, which say so themselves.
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, ...input }) => read(() => setAiPolicy(db, actor, { inboxId: id, ...input })));

  server.registerTool("set_embed_settings", {
    description: "Change one inbox's website widget: the origins allowed to embed it, the title, the visitor-facing copy, whether the email field is optional, required or hidden, the accent colour, which side the launcher sits on, and the copy map. Supply the `expectedRevision` last read. The copy map is replaced whole, so a key left out of it goes back to its default. A changed origin list takes effect on the next request. Only people who can manage Culpeo, while active, with access to the inbox.",
    inputSchema: embedSettingsToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, ...input }) => read(() => setEmbedSettings(db, actor, { inboxId: id, ...input })));

  server.registerTool("list_inboxes", {
    description: "List the chat channels this operator can see, each with its name, its address slug, the hosted page people are sent to in order to start a conversation in it, how many conversations have arrived through it, and `retiredAt` (the moment it was closed to new conversations, or null while it is open). Each also carries what the Channels screen shows: `open` (unresolved conversations in total, by medium, and `inSlack`), `slack` (the Slack channel it opens threads in: `channelLabel`, `channelUrl`, `state`, or null) and `agent` (its AI policy `mode`, `name`, `status`: off, drafting, answering, suspended or unavailable; and how many open conversations it is `handling`). `unrouted` names a Slack workspace that is connected but routes to no inbox. Every channel for someone who can manage Culpeo, the granted ones for a member. Visible to staff.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => listChannels(db, actor)));

  server.registerTool("create_inbox", {
    description: "Create a chat channel: a `name` staff read and a `slug`, which is the address people are sent to at /chat/<slug>: lowercase letters, digits and single hyphens between them. Answers with the channel and its full hosted address. The slug is part of a link a person reads, so it is chosen rather than generated, and an address already in use is refused naming what holds it. Nothing else is asked for: a new channel is answered by hand until its widget, assistance policy and Slack delivery are configured, which are separate calls. Only people who can manage Culpeo, while active.",
    inputSchema: inboxCreateInputSchema,
    // Not openWorld: it writes one row here. What it creates is reachable from the internet, but creating it
    // sends nothing anywhere — the first visitor does that.
    annotations: writeAnnotations(),
  }, async (input) => read(() => createInboxChannel(db, actor, input)));

  server.registerTool("update_inbox", {
    description: "Manage a chat channel that already exists: a new `name` staff read, `retired: true` to close its address so it takes no new conversations, `retired: false` to put it back in service, or both at once. Nothing is lost by retiring: the conversations the channel already holds stay in the list, staff keep answering them, reply links keep working, and reopening restores the address exactly. The address itself cannot be changed here or anywhere: it is the uniqueness constraint on a channel and the half of the link a person has already been given, so a channel that needs a different address is a new channel and the old one is retired. There is no delete tool, deliberately: every conversation, message and contact identity that arrived through a channel references the inbox and would cascade with it. Only people who can manage Culpeo, while active.",
    inputSchema: inboxUpdateToolInputSchema,
    // Not destructive: `retired: false` restores the channel exactly, and the conversations behind it are never
    // touched. Idempotent: both fields name an absolute end state, and a repeat lands on the same one — the
    // retirement timestamp is kept rather than restarted, so "since when" survives a second call.
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, ...input }) => read(() => updateInboxChannel(db, actor, { id, ...input })));

  // Wrapped in an object: `structuredContent` is a JSON object, and a bare array is not one.
  server.registerTool("list_staff", {
    description: "List every staff account in the instance (people who can manage Culpeo and people who can use it, enabled and disabled), with each one's role, status and the inboxes they are granted. No credential is returned; password hashes are never read by this call. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => ({ staff: await listStaff(db, actor) })));

  server.registerTool("set_staff_inbox_access", {
    description: "Grant or revoke one member's access to one inbox: `id` is the staff account, `inboxId` the inbox, `action` either 'grant' or 'revoke'. A grant the account already has, or a revoke of access it does not have, answers `unchanged`. Only an active member can be granted an inbox (someone who can manage Culpeo already reads every one of them), and an unknown account, an account that is not an active member, and an unknown inbox are all refused the same way. Revoking takes effect on that member's next request, in the workspace and through the gateway alike. Only people who can manage Culpeo, while active.",
    inputSchema: staffInboxGrantToolInputSchema,
    // No concurrency argument, and none to have: a grant row carries no revision, and both actions name an
    // absolute end state rather than a change to one — a caller that asks for `grant` gets access granted
    // whatever it last read, which is the outcome it asked for either way.
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, inboxId, action }) => read(async () => ({
    result: await setInboxAccess(db, actor, { userId: id, inboxId, action }),
  })));

  server.registerTool("export_data", {
    description: "Download the full instance export, as Settings' Export data does: one JSON file with the organisation, every inbox, contact, conversation and message (with attachment links), and every knowledge source with its versions and extracted text, returned as an embedded file the gateway keeps for you. Recorded in the activity log. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => {
    try {
      // The route's own builder and audit row (`GET /api/export`), and the file the screen's Download names.
      const bundle = await exportDataRecorded(db, actor);
      const bytes = new TextEncoder().encode(JSON.stringify(bundle, null, 2));
      return fileToolResult(
        { bytes, mimeType: "application/json", fileName: `culpeo-export-${bundle.exportedAt.slice(0, 10)}.json`, url: `${config().BASE_URL}/settings/staff` },
        { exportedAt: bundle.exportedAt },
      );
    } catch (error) {
      return failure(error);
    }
  });
}
