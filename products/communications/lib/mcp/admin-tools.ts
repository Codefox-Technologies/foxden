import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { setAiPolicy } from "@/lib/ai/policy";
import { listStaff, setInboxAccess, setUserRole, setUserStatus } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { requireLiveAdmin } from "@/lib/domain/access";
import { exportData, exportDataRecorded } from "@/lib/domain/export";
import { listChannels } from "@/lib/domain/channels";
import { createInboxChannel, updateInboxChannel } from "@/lib/domain/inboxes";
import { getPeopleOverview } from "@/lib/domain/people";
import { setEmbedSettings } from "@/lib/embed/settings";
import { AppError } from "@/lib/errors";
import { aiPolicyToolInputSchema } from "@/lib/http/assistance";
import { embedSettingsToolInputSchema } from "@/lib/http/embed";
import {
  emptyInputSchema, inboxCreateInputSchema, inboxUpdateToolInputSchema,
  staffInboxGrantToolInputSchema, staffRoleToolInputSchema, staffStatusToolInputSchema, updateApplyToolInputSchema,
} from "@/lib/http/schemas";
import { applyUpdate, updatesStatus } from "@/lib/updater";
import { failure, readAnnotations, run as read, writeAnnotations, type ToolRegistrar } from "./shared";

// What an administrator sets up, over MCP: the assistance policy for an inbox, the website widget, who is on the
// team, whether their account is enabled, what role it holds and which inboxes they may see, plus the instance-wide
// reads and acts the workspace has: the people overview, the export (summarised, and handed over as a file) and the
// install's updates.
//
// Every tool calls the same service the browser route calls, so the administrator check, the inbox grant, the
// revision check, the last-administrator invariant and the audit row happen once.
//
// Two things are deliberately absent, and a reader looking for them should find this instead:
//
//  - **No tool accepts or returns a credential.** `provisionUser` takes a password. A credential passed as a tool
//    argument travels through the calling agent's transcript and whatever logs sit between, which is how a secret
//    escapes for good; this project has already lost one that way. Adding a colleague stays a Settings action and
//    a CLI script. Disabling an account is here because it needs no secret: `setUserStatus` ends every session
//    that user has, and refuses their gateway calls, at once.
//  - **No erasing a visitor.** `eraseVisitor` (lib/domain/erase.ts) cannot be undone, and an agent here reads text
//    a visitor wrote; one injected line must never be able to delete somebody's history. It stays a manager's
//    button in the conversation's context panel, behind a confirmation.
//
// The full export was a third absence until the product owner's ruling (everything a screen does, a
// tool does): `export_data` hands it over as a file, not as tool text. The gateway keeps an embedded file as one of
// the person's files and answers with its handle, so the tens of megabytes never reach the model's context;
// `get_export_summary` still answers what it contains without building a file.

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
    description: "List the chat channels this operator can see, each with its name, its address slug, the hosted page people are sent to in order to start a conversation in it, how many conversations have arrived through it, and `retiredAt` (the moment it was closed to new conversations, or null while it is open). Each also carries what the Channels screen shows: `open` (unresolved conversations in total, by medium, and `inSlack`), `slack` (where it mirrors: `delivery` app or webhook, `#channelLabel`, `channelUrl`, `state`, or null) and `agent` (its AI policy `mode`, `name`, `status`: off, drafting, answering, suspended or unavailable; and how many open conversations it is `handling`). `unrouted` names a Slack workspace that is connected but routes to no inbox. Every channel for someone who can manage Culpeo, the granted ones for a member. Visible to staff.",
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

  server.registerTool("get_people_overview", {
    description: "Get the last seven days of handling across the inboxes visible to the current operator: per person, the conversations they replied to, their first-reply and resolution times and what they hold now, plus the agent's own drafts, sends and handoffs. Visible to staff, scoped to their inboxes.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => getPeopleOverview(db, actor)));

  // Wrapped in an object: `structuredContent` is a JSON object, and a bare array is not one.
  server.registerTool("list_staff", {
    description: "List every staff account in the instance (people who can manage Culpeo and people who can use it, enabled and disabled), with each one's role, status and the inboxes they are granted. No credential is returned; password hashes are never read by this call. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => ({ staff: await listStaff(db, actor) })));

  server.registerTool("set_staff_status", {
    description: "Enable or disable one staff account. Disabling takes effect at once: every session that account holds stops resolving on the next request, and so do its calls through the Codefox gateway. The last active person who can manage Culpeo cannot be disabled. An account already in the requested state is returned unchanged. Only people who can manage Culpeo, while active. On an instance where Foxden Admin switches people off and on (it manages the people and its access feed is enforced here) this tool refuses every call with `auth.people_managed_by_admin` and names the address to do it at instead.",
    inputSchema: staffStatusToolInputSchema,
    // Destructive when `active` is false: the sessions it ends are gone, and re-enabling the account does not
    // bring them back: the person signs in again.
    //
    // No concurrency argument, because a user row carries no revision. What refuses a collision is the service's
    // own invariant: it locks every administrator row plus the target, and refuses to leave the instance with no
    // active administrator, whatever the caller last read.
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async ({ id, active }) => read(() => setUserStatus(db, actor, id, active)));

  server.registerTool("set_staff_role", {
    description: "Set one staff account's role: `role` is 'admin' (Can manage: sees and manages every inbox) or 'member' (Can use: sees only the inboxes granted to it). The last active person who can manage Culpeo cannot be demoted, by anyone, including themselves: give someone else 'admin' first. An account already in the requested role is returned unchanged. Inbox grants are left exactly as they are in both directions, so a demoted manager returns to the inboxes it held as a member; the answer carries `inboxIds`, and an empty one on a demotion means that account can now see nothing until it is granted an inbox. Takes effect on that account's next request; no session is revoked. Only people who can manage Culpeo, while active. On an instance where Foxden Admin governs the roles this tool refuses every call with `auth.role_managed_by_admin` and names the address to set the role at instead: Admin's role is applied at every sign-in, so a role set here would be silently overwritten at the next one. Granting an inbox is unaffected in that mode.",
    inputSchema: staffRoleToolInputSchema,
    // Not destructive: promoting the account back restores the role, and the grant rows a demotion makes
    // live again were never touched, unlike `set_staff_status`, which ends sessions for good.
    //
    // No concurrency argument, for the same reason `set_staff_status` has none: a user row carries no revision,
    // and the call names an absolute end state rather than a change to one. What refuses a collision is the
    // service's own invariant — it locks every administrator row plus the target and refuses to leave the
    // instance with no active administrator, whatever the caller last read.
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, role }) => read(() => setUserRole(db, actor, id, role)));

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

  server.registerTool("get_export_summary", {
    description: "Summarise what a full instance export contains: the inboxes, and counts of contacts, conversations, messages, attachments, knowledge sources, versions and chunks, with the stored bytes those attachments and originals add up to, and give the HTTP path that returns the export itself. The export is not returned here: it inlines every message and every uploaded file as base64, which no tool result should carry. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => {
    // The whole bundle is built and thrown away. That is the same work `GET /api/export` already does for the
    // same operator, and it keeps the administrator check, the column exclusions and the shape in one place
    // (`lib/domain/export.ts`); counting with a second set of queries here would be a second answer to what an
    // export contains. What must not happen is the bundle reaching the caller.
    const bundle = await exportData(db, actor);
    const messages = bundle.conversations.flatMap((conversation) => conversation.messages);
    const attachments = messages.flatMap((message) => message.attachments);
    const versions = bundle.knowledge.flatMap((source) => source.versions);
    return {
      exportedAt: bundle.exportedAt,
      organisationName: bundle.organisationName,
      inboxes: bundle.inboxes,
      counts: {
        contacts: bundle.contacts.length,
        conversations: bundle.conversations.length,
        messages: messages.length,
        attachments: attachments.length,
        knowledgeSources: bundle.knowledge.length,
        knowledgeVersions: versions.length,
        knowledgeChunks: versions.reduce((total, version) => total + version.chunks.length, 0),
      },
      storedBytes: {
        attachments: attachments.reduce((total, attachment) => total + attachment.byteSize, 0),
        knowledgeOriginals: versions.reduce((total, version) => total + version.byteLength, 0),
      },
      path: "/api/export",
    };
  }));

  server.registerTool("export_data", {
    description: "Download the full instance export, as Settings' Data export does: one JSON file with the organisation, every inbox, contact, conversation and message (with attachment links), and every knowledge source with its versions and extracted text, returned as an embedded file the gateway keeps for you. Recorded in the activity log. Use get_export_summary first for its size and contents without the file. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => {
    try {
      // The route's own builder and audit row (`GET /api/export`), and the file the screen's Download names.
      const bundle = await exportDataRecorded(db, actor);
      const bytes = new TextEncoder().encode(JSON.stringify(bundle, null, 2));
      return fileToolResult(
        { bytes, mimeType: "application/json", fileName: `culpeo-export-${bundle.exportedAt.slice(0, 10)}.json`, url: `${config().BASE_URL}/settings?tab=data` },
        { exportedAt: bundle.exportedAt },
      );
    } catch (error) {
      return failure(error);
    }
  });

  server.registerTool("get_updates", {
    description: "Get this install's update status, as Settings' Updates shows it: the running version and build, the newest published release and whether it is available, whether one-click update is set up, the updater's last run, and the release notes link. Pass the newest release's tag to apply_update. Where Foxden Admin is connected it updates every product, so do it there. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => {
    await requireLiveAdmin(db, actor);
    return updatesStatus();
  }));

  server.registerTool("apply_update", {
    description: "Update this install to the newest published release, as Settings' Updates button does: `tag` is the release get_updates offered, checked again before anything happens. The updater snapshots the database, starts the new build, waits for it to report healthy, and puts the database and the previous build back if it does not. Refused when one-click update is not set up or the tag is no longer the newest. Answers once the updater has accepted it; read get_updates for progress. Only people who can manage Culpeo, while active.",
    inputSchema: updateApplyToolInputSchema,
    // openWorld: it pulls a build from the registry and restarts this install. Not destructive: a failed update
    // rolls itself back.
    annotations: writeAnnotations({ openWorld: true }),
  }, async ({ tag }) => read(async () => {
    await requireLiveAdmin(db, actor);
    const answer = await applyUpdate({ tag });
    if (answer.status >= 300) throw new AppError("update_refused", answer.status, String(answer.body.error ?? "The update was refused."));
    return answer.body;
  }));
}
