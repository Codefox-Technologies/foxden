import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { emptyInputSchema } from "@/lib/http/schemas";
import { slackInboxSettingsToolInputSchema, slackInboxToolInputSchema, slackRevisionInputSchema } from "@/lib/http/slack";
import { disconnectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { checkSlackChannel, getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
// The four shared pieces (lib/mcp/shared.ts), one copy for every tool module.
import { readAnnotations, run as read, type ToolRegistrar } from "./shared";

// The Slack connector over MCP: the workspace's connection and checklist, what each inbox sends and where, and the
// writes a manager would otherwise make on the Channels page (what leaves for Slack, which channel, replying from the
// thread, Check, disconnecting).
//
// Every write goes through the service in `lib/slack/settings.ts`, so the administrator check, the revision check
// and the audit row happen once, in the place the HTTP route and the Channels page also go through. A permission
// check re-implemented in a tool is a permission check that drifts.
//
// Two things are deliberately absent, and a reader looking for them should find this instead:
//
//  - **No tool accepts a credential.** Not the bot token, not the signing secret, not an app-level token. A credential
//    passed as a tool argument travels through the agent's transcript and whatever logs sit between, which is how a
//    secret escapes for good. Connecting and replacing credentials stay on the Channels page.
//  - **No tool sends a message to a visitor.** Every Slack delivery goes to a staff channel, never to the person in
//    the chat.
//
// Disconnecting is here although no tool can put the credentials back: what a manager can do on a screen, they can do
// over MCP. It carries `destructiveHint` and insists on the `expectedRevision` just read, as the route does.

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
    description: "Get one inbox's Slack settings: whether conversations that need people open a thread in Slack, what leaves for Slack (full text, or metadata only), the channel and whether a post has been proved to reach it, the mention, and whether a reply typed in the thread reaches the visitor. Visible to staff with access to the inbox.",
    inputSchema: slackInboxToolInputSchema,
    annotations: readAnnotations,
  }, async ({ inboxId }) => read(() => getSlackInboxSettings(db, actor, inboxId)));

  server.registerTool("set_slack_inbox_settings", {
    description: "Change one inbox's Slack settings: delivery (off, or app for threads), what leaves for Slack, the channel, the mention, and whether a reply typed in a thread reaches the visitor. Supply the revision last read. Turning delivery off cancels what is queued. A new channel needs check_slack_channel before anything is posted there. Only people who can manage Culpeo, while active.",
    inputSchema: slackInboxSettingsToolInputSchema,
    // Destructive: turning delivery off cancels a queue, which a second call cannot put back.
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async (input) => read(() => setSlackInboxSettings(db, actor, input)));

  server.registerTool("check_slack_channel", {
    description: "Prove Culpeo can post in this inbox's Slack channel: join it if it is public, then post one line there saying what will appear. A channel that refuses is marked missing with a sentence saying what to do, and a post that gets through releases the updates held for it. A private channel needs /invite for the app first. Only people who can manage Culpeo, while active.",
    inputSchema: slackInboxToolInputSchema,
    // Joining and posting the same line twice is the same outcome, so idempotent; it reaches Slack, so openWorld.
    annotations: writeAnnotations({ idempotent: true, openWorld: true }),
  }, async ({ inboxId }) => read(async () => ({ inbox: await checkSlackChannel(db, directBackend(), actor, inboxId) })));

  server.registerTool("disconnect_slack", {
    description: "Disconnect the instance's Slack app: the stored bot token, signing secret and app-level token are deleted, every inbox stops sending to Slack, and anything waiting in the outbox is dropped. Supply the `expectedRevision` from `get_slack_connection`. There is no tool that reconnects (credentials are never tool arguments), so the way back is the Channels page and somebody who holds them. Only people who can manage Culpeo, while active.",
    inputSchema: slackRevisionInputSchema,
    // Destructive and not idempotent: the second call finds nothing connected and is refused, and the first
    // cannot be undone from here. Not openWorld — it deletes rows and tells Slack nothing.
    annotations: writeAnnotations({ destructive: true }),
  }, async ({ expectedRevision }) => read(() => disconnectSlack(db, actor, expectedRevision, "mcp")));
}
