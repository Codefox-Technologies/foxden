import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { emptyInputSchema } from "@/lib/http/schemas";
import { slackDeliveryToolInputSchema, slackInboxSettingsToolInputSchema, slackInboxToolInputSchema, slackManifestQuerySchema, slackRevisionInputSchema } from "@/lib/http/slack";
import { disconnectSlack, getSlackConnection, listSlackMembers, listSlackUserGroups, slackManifestFor } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { actOnSlackDelivery, checkSlackChannel, getSlackInboxSettings, listSlackDeliveries, setSlackInboxSettings } from "@/lib/slack/settings";
// The four shared pieces (lib/mcp/shared.ts), one copy for every tool module.
import { readAnnotations, run as read, type ToolRegistrar } from "./shared";

// The Slack connector over MCP: the workspace's connection and checklist, what
// each inbox sends and where, what the outbox has been doing — and the operational writes an administrator would
// otherwise make on the Settings screen (what leaves for Slack, which channel, replying from the thread, Check,
// retrying or discarding an update).
//
// Every write goes through the service in `lib/slack/settings.ts`, so the administrator check, the revision check
// and the audit row happen once, in the place the HTTP route and the Settings page also go through. A permission
// check re-implemented in a tool is a permission check that drifts.
//
// Three things are deliberately absent, and a reader looking for them should find this instead:
//
//  - **No tool accepts a credential.** Not the bot token, not the signing secret, not an app-level token — and not
//    an inbox's incoming webhook URL, which is also one: whoever holds it can post in that channel. A credential
//    passed as a tool argument travels through the agent's transcript and whatever logs sit between, which is how
//    a secret escapes for good. Connecting, replacing credentials and pasting a webhook URL stay Settings actions.
//    `slackInboxSettingsToolInputSchema` is where the webhook URL is left out, so the omission is in the schema
//    rather than in a reviewer's memory.
//  - **No tool sends a message to a visitor.** The MCP server's promise that these tools do not send a
//    message is not this ticket's to break. `retry_slack_delivery` is the near miss: it can cause a post a
//    person's own action already queued to go out again, but it cannot author one, and nothing it does puts words
//    in front of a visitor — every Slack delivery goes to a staff channel, never to the person in the chat.
//  - **Disconnect is here, and it is the asymmetric one.** It was absent earlier on the argument
//    that wiping the credentials with no tool able to put them back is not a pair worth having. Corwin overruled
//    that on the broader rule: what an administrator can do on a screen, an administrator can do over MCP. The
//    asymmetry is real and unchanged — the way back is the Settings screen — so the tool carries
//    `destructiveHint` and insists on the `expectedRevision` just read, which is the same pair of brakes the
//    route has. A client that asks a person before a destructive call is what the annotation is for.

/**
 * A write's annotations, stated rather than defaulted. Mirrors the WhatsApp module's helper rather than sharing it,
 * because what the two connectors' writes reach and destroy is not the same.
 *
 * `destructive` is for a write that cannot be taken back for the thing it acted on; `openWorld` for one whose
 * point is to reach Slack — and a client deciding whether to confirm should be told that rather than reassured.
 */
const writeAnnotations = (options: { destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {}) => ({
  readOnlyHint: false,
  destructiveHint: options.destructive ?? false,
  idempotentHint: options.idempotent ?? false,
  openWorldHint: options.openWorld ?? false,
});

export function registerSlackTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("get_slack_connection", {
    description: "Get the instance's Slack app connection: its state, the connected workspace and bot, how Slack reaches Culpeo (its Request URLs or Socket Mode), the setup checklist, how many thread updates are waiting or held, and the degraded conditions. Credentials are reported as set or not, never returned. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => getSlackConnection(db, actor)));


  server.registerTool("get_slack_inbox_settings", {
    description: "Get one inbox's Slack settings: whether it sends nothing, opens a thread per conversation or posts notices through an incoming webhook, what leaves for Slack (full text, the agent's summary, or metadata only), the channel and whether a post has been proved to reach it, when a thread opens, the mention, and whether a reply typed in the thread reaches the visitor. The webhook URL is never returned. Visible to staff with access to the inbox.",
    inputSchema: slackInboxToolInputSchema,
    annotations: readAnnotations,
  }, async ({ inboxId }) => read(() => getSlackInboxSettings(db, actor, inboxId)));

  // Wrapped in an object: `structuredContent` is a JSON object, and a bare array is not one.
  server.registerTool("list_slack_deliveries", {
    description: "List the Slack thread updates and notices that have not gone out (waiting, sending, retrying, held for a fix, or dead), oldest first, each with its inbox, conversation, kind, attempt count, last error code and next attempt. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => ({ deliveries: await listSlackDeliveries(db, actor) })));

  // Both mention lists. The picker on the Settings screen had them and MCP did not, which made a group or person
  // mention the one setting an agent could write (`set_slack_inbox_settings`) without being able to read the valid values
  // for it. A write whose arguments can only be guessed is a write that fails silently — exactly the failure the
  // 28 October walk found when a group ID named nothing.
  server.registerTool("get_slack_manifest", {
    description: "The app manifest this instance generates for Slack, and the link that creates an app from it: `variant` is 'app' (threads over HTTPS), 'socket' (Socket Mode, which needs no reachable address) or 'notifications' (an incoming webhook only). The 'app' variant is refused on an http:// origin, because Slack will not call one. Only people who can manage Culpeo, while active.",
    inputSchema: slackManifestQuerySchema,
    annotations: readAnnotations,
  }, async (input) => read(() => slackManifestFor(db, actor, input)));

  server.registerTool("list_slack_usergroups", {
    description: "List the connected workspace's user groups, each with its ID, name and handle, for setting an inbox's mention to a group. `missingScope` is true when the app was installed without the optional usergroups:read scope, and an empty list means the workspace has none; Slack accepts a mention of a group that does not exist and notifies nobody, so a group ID that is not in this list will fail silently. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => listSlackUserGroups(db, directBackend(), actor)));

  server.registerTool("list_slack_users", {
    description: "List the people in the connected workspace, each with their member ID, name and handle, for setting an inbox's mention to one person. Bots and deactivated accounts are left out: neither can answer a conversation. One page of up to 200, so a larger workspace is not paged into a list nobody reads. Only people who can manage Culpeo, while active.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => listSlackMembers(db, directBackend(), actor)));

  server.registerTool("set_slack_inbox_settings", {
    description: "Change one inbox's Slack settings: delivery (off, app threads or webhook notices), what leaves for Slack, the channel and its label, when a thread opens, the mention, and whether a reply typed in a thread reaches the visitor. Supply the revision last read. Turning delivery off, or switching between threads and notices, cancels what is queued for the target it leaves and deletes a stored webhook URL, which can only be pasted again in Settings. A new channel needs slack.channel.check before anything is posted there. Only people who can manage Culpeo, while active.",
    inputSchema: slackInboxSettingsToolInputSchema,
    // Destructive, and the description says exactly how: this is the one write here that can drop a credential (a
    // stored webhook URL) and cancel a queue, neither of which a second call can put back.
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async (input) => read(() => setSlackInboxSettings(db, actor, input)));

  server.registerTool("check_slack_channel", {
    description: "Prove Culpeo can post in this inbox's Slack channel: join it if it is public, then post one line there saying what will appear. A channel that refuses is marked missing with a sentence saying what to do, and a post that gets through releases the updates held for it. A private channel needs /invite for the app first. Only people who can manage Culpeo, while active.",
    inputSchema: slackInboxToolInputSchema,
    // Joining and posting the same line twice is the same outcome, so idempotent; it reaches Slack, so openWorld.
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ inboxId }) => read(async () => ({ inbox: await checkSlackChannel(db, directBackend(), actor, inboxId) })));

  /**
   * The two delivery writes carry no `expectedRevision`, because a delivery has no revision: the service refuses
   * any row that is not in an actionable state with `slack_delivery_changed`, which is the same protection — a
   * caller acting on what it read cannot touch a row that has moved on since.
   */
  server.registerTool("retry_slack_delivery", {
    description: "Put one retrying, held or dead Slack update back at the front of its turn, to be attempted now. Useful after fixing what held it (a new token, a channel the app was invited back into). Refused if the update has since changed state. Only people who can manage Culpeo, while active.",
    inputSchema: slackDeliveryToolInputSchema,
    annotations: writeAnnotations({ openWorld: true }),
  }, async ({ id }) => read(async () => ({ deliveries: await actOnSlackDelivery(db, actor, id, "retry") })));

  server.registerTool("discard_slack_delivery", {
    description: "Discard one waiting, retrying, held or dead Slack update so it is never posted. The conversation and its messages are untouched in Culpeo; only this post is cancelled, and it cannot be brought back. Refused if the update has since changed state. Only people who can manage Culpeo, while active.",
    inputSchema: slackDeliveryToolInputSchema,
    annotations: writeAnnotations({ destructive: true }),
  }, async ({ id }) => read(async () => ({ deliveries: await actOnSlackDelivery(db, actor, id, "discard") })));
  server.registerTool("disconnect_slack", {
    description: "Disconnect the instance's Slack app: the stored bot token, signing secret and app-level token are deleted, every inbox stops sending to Slack, and anything waiting in the outbox is dropped. Supply the `expectedRevision` from `get_slack_connection`. There is no tool that reconnects (credentials are never tool arguments), so the way back is the Settings screen and somebody who holds them. Only people who can manage Culpeo, while active.",
    inputSchema: slackRevisionInputSchema,
    // Destructive and not idempotent: the second call finds nothing connected and is refused, and the first
    // cannot be undone from here. Not openWorld — it deletes rows and tells Slack nothing.
    annotations: writeAnnotations({ destructive: true }),
  }, async ({ expectedRevision }) => read(() => disconnectSlack(db, actor, expectedRevision, "mcp")));
}
