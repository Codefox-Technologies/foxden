import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { canAccessInbox, notFound, requireLiveActor } from "@/lib/domain/access";
import { emptyInputSchema } from "@/lib/http/schemas";
import {
  whatsAppConversationInputSchema, whatsAppDeliveryActionInputSchema, whatsAppInboxInputSchema,
  whatsAppRevisionInputSchema,
} from "@/lib/http/whatsapp";
import { disconnectWhatsApp, getWhatsAppConnection, setWhatsAppInbox } from "@/lib/whatsapp/connection";
import { actOnWhatsAppDelivery, listWhatsAppDeliveries } from "@/lib/whatsapp/outbox";
import { whatsAppWindow, whatsAppWindowWords } from "@/lib/whatsapp/window";
// The four shared pieces, now hoisted into one module (lib/mcp/shared.ts) rather than copied per connector.
import { readAnnotations, run as read, type ToolRegistrar } from "./shared";

// The WhatsApp connector over MCP: the number's state, whether Meta will
// accept a reply to one conversation, what the outbox has been doing — and the operational writes an administrator
// would otherwise make by hand (where the number routes, retrying or discarding a delivery).
//
// Every write goes through the service in `lib/whatsapp/connection.ts` or `lib/whatsapp/outbox.ts`, so the role
// check, the concurrency check and the audit row happen once, in the place the HTTP route and a script also go
// through. A permission check re-implemented in a tool is a permission check that drifts.
//
// Three things are deliberately absent, and a reader looking for them should find this instead:
//
//  - **No tool accepts a credential.** Connecting a number, and replacing its access token, app secret or verify
//    token, stay Settings-screen actions. A credential passed as a tool argument travels through the agent's
//    transcript and whatever logs sit between, which is how a secret escapes for good; nothing about an agent
//    pasting it is worth that.
//  - **Disconnect is back, and so is Slack's.** It existed earlier, when Slack's module had the
//    better argument: disconnecting deletes the access token, the app secret and the verify token, and the tool
//    that could put them back cannot exist (above). On 30 October Corwin overruled both on the broader rule —
//    what an administrator can do on a screen, an administrator can do over MCP — so the two modules agree
//    again, this time in the other direction. The asymmetry is unchanged and the brakes are the route's:
//    `destructiveHint`, and the `expectedRevision` just read.
//  - **No tool sends a message to a customer.** The MCP server's promise that these tools do not send a
//    message is not this ticket's to break. `retry_whatsapp_delivery` is the near miss: it can cause a reply a
//    person already wrote and the queue already holds to go out again, but it cannot author one, and it adds no
//    words to a customer's phone that a staff member did not type.

/**
 * A write's annotations, stated rather than defaulted.
 *
 * `destructive` is for a write that cannot be taken back for the thing it acted on: discarding means that reply
 * is never sent. `openWorld` is for a write whose point is to reach
 * Meta — the retry only moves a row, but the row exists so that the worker will call Meta about it, and a client
 * deciding whether to confirm should be told that rather than reassured.
 */
const writeAnnotations = (options: { destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {}) => ({
  readOnlyHint: false,
  destructiveHint: options.destructive ?? false,
  idempotentHint: options.idempotent ?? false,
  openWorldHint: options.openWorld ?? false,
});

type ConversationRow = { inbox_id: string; window_opened_at: Date | string | null; recipient: string | null };

/**
 * Whether Meta would accept a reply to this conversation, and the sentence the inbox shows when it would not.
 *
 * Visible to anyone who can see the conversation, not administrators only: this is the same fact the composer
 * already states to whoever is typing, and an agent drafting a reply needs it before it writes one.
 *
 * The one database read left in this module. `lib/whatsapp/window.ts` is deliberately pure — the 24-hour rule is a
 * table of cases, not something learned from a query — and this join has no second caller to justify a home of its
 * own; everything else here is a call to a service.
 */
async function conversationWindow(db: Database, actor: StaffUser, conversationId: string) {
  const live = await requireLiveActor(db, actor);
  const rows = await db.execute(sql`
    select c.inbox_id, c.whatsapp_window_opened_at as window_opened_at, ci.external_id as recipient
    from conversations c
    left join channel_identities ci
      on ci.contact_id = c.contact_id and ci.inbox_id = c.inbox_id and ci.channel = 'whatsapp'
    where c.id = ${conversationId}
    limit 1`);
  const row = rows[0] as ConversationRow | undefined;
  if (!row || !(await canAccessInbox(db, live, row.inbox_id))) throw notFound();

  const window = whatsAppWindow(row.window_opened_at);
  return {
    conversationId,
    /** False for a conversation that did not arrive over WhatsApp: nothing here applies to it. */
    whatsapp: row.recipient !== null,
    openedAt: row.window_opened_at ? new Date(row.window_opened_at).toISOString() : null,
    open: window.open,
    reason: window.open ? null : window.reason,
    closesInMs: window.open ? window.closesInMs : null,
    expiredForMs: window.open ? null : window.expiredForMs,
    /** What a staff member is told; null while the window is open. There is no template to fall back on. */
    words: whatsAppWindowWords(window),
  };
}

export function registerWhatsAppTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("get_whatsapp_connection", {
    description: "Get the instance's WhatsApp Cloud API connection: its state, the connected number and verified name, the inbox it routes to, whether Meta's webhook handshake has happened, and when an event last arrived or a message last went out. Credentials are reported as set or not, never returned.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => getWhatsAppConnection(db, actor)));


  server.registerTool("get_whatsapp_window", {
    description: "Get one visible conversation's WhatsApp customer-service window: whether a reply can be sent at all, when the window opened and when it closes, and the sentence staff are shown when it has passed.",
    inputSchema: whatsAppConversationInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => read(() => conversationWindow(db, actor, id)));

  // Wrapped in an object: `structuredContent` is a JSON object, and a bare array is not one.
  server.registerTool("list_whatsapp_deliveries", {
    description: "List the 50 most recent outbound WhatsApp deliveries, newest first, each with its state, attempt count, Meta delivery report, error code and next attempt.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(async () => ({ deliveries: await listWhatsAppDeliveries(db, actor) })));

  server.registerTool("set_whatsapp_inbox", {
    description: "Route the connected WhatsApp number to a different inbox. Supply the connection revision last read. Conversations already in the old inbox stay there; the next message from a customer opens one in the new inbox. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppInboxInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ expectedRevision, inboxId }) => read(() => setWhatsAppInbox(db, actor, { expectedRevision, inboxId })));

  server.registerTool("retry_whatsapp_delivery", {
    description: "Put one failed, held or dead WhatsApp delivery back in the queue to be attempted now. Supply the state it was last read in. The worker checks the 24-hour window again when it gets there, so a retry of a reply whose window has closed is cancelled rather than sent. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppDeliveryActionInputSchema,
    annotations: writeAnnotations({ openWorld: true }),
  }, async ({ id, expectedState }) => read(() => actOnWhatsAppDelivery(db, actor, { id, expectedState, action: "retry" })));

  server.registerTool("discard_whatsapp_delivery", {
    description: "Discard one waiting, failed, held or dead WhatsApp delivery so it is never sent. Supply the state it was last read in. The message stays in the conversation; only its delivery is cancelled. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppDeliveryActionInputSchema,
    annotations: writeAnnotations({ destructive: true }),
  }, async ({ id, expectedState }) => read(() => actOnWhatsAppDelivery(db, actor, { id, expectedState, action: "discard" })));
  server.registerTool("disconnect_whatsapp", {
    description: "Disconnect the instance's WhatsApp number: the stored access token, app secret and verify token are deleted, the number stops routing to its inbox, and anything waiting in the outbox is dropped. Supply the `expectedRevision` from `get_whatsapp_connection`. There is no tool that reconnects (credentials are never tool arguments), so the way back is the Settings screen and somebody who holds the four Meta values. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppRevisionInputSchema,
    // Destructive and not idempotent, for the same reasons as Slack's: it cannot be undone from here, and the
    // second call no longer matches the revision the first consumed. Not openWorld — Meta is told nothing.
    annotations: writeAnnotations({ destructive: true }),
  }, async (input) => read(() => disconnectWhatsApp(db, actor, input)));

}
