import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { emptyInputSchema } from "@/lib/http/schemas";
import { whatsAppInboxInputSchema, whatsAppRevisionInputSchema } from "@/lib/http/whatsapp";
import { disconnectWhatsApp, getWhatsAppConnection, setWhatsAppInbox } from "@/lib/whatsapp/connection";
// The four shared pieces, now hoisted into one module (lib/mcp/shared.ts) rather than copied per connector.
import { readAnnotations, run as read, type ToolRegistrar } from "./shared";

// The WhatsApp connector over MCP: the number's state, where it routes, and disconnecting it. Every write goes through
// `lib/whatsapp/connection.ts`, so the role check, the concurrency check and the audit row happen once.
//
// No tool accepts a credential (connecting a number stays on the Channels page: a credential passed as a tool argument
// travels through the agent's transcript and whatever logs sit between), and none sends a message to a customer.

/** A write's annotations, stated rather than defaulted. `destructive` is for a write that cannot be taken back. */
const writeAnnotations = (options: { destructive?: boolean; idempotent?: boolean } = {}) => ({
  readOnlyHint: false,
  destructiveHint: options.destructive ?? false,
  idempotentHint: options.idempotent ?? false,
  openWorldHint: false,
});

export function registerWhatsAppTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("get_whatsapp_connection", {
    description: "Get the instance's WhatsApp Cloud API connection: its state, the connected number and verified name, the inbox it routes to, whether Meta's webhook handshake has happened, and when an event last arrived or a message last went out. Credentials are reported as set or not, never returned.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => getWhatsAppConnection(db, actor)));

  server.registerTool("set_whatsapp_inbox", {
    description: "Route the connected WhatsApp number to a different inbox. Supply the connection revision last read. Conversations already in the old inbox stay there; the next message from a customer opens one in the new inbox. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppInboxInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ expectedRevision, inboxId }) => read(() => setWhatsAppInbox(db, actor, { expectedRevision, inboxId })));

  server.registerTool("disconnect_whatsapp", {
    description: "Disconnect the instance's WhatsApp number: the stored access token, app secret and verify token are deleted, the number stops routing to its inbox, and anything waiting in the outbox is dropped. Supply the `expectedRevision` from `get_whatsapp_connection`. There is no tool that reconnects (credentials are never tool arguments), so the way back is the Channels page and somebody who holds the four Meta values. Only people who can manage Culpeo, while active.",
    inputSchema: whatsAppRevisionInputSchema,
    // Destructive and not idempotent, for the same reasons as Slack's: it cannot be undone from here, and the
    // second call no longer matches the revision the first consumed. Not openWorld — Meta is told nothing.
    annotations: writeAnnotations({ destructive: true }),
  }, async (input) => read(() => disconnectWhatsApp(db, actor, input)));
}
