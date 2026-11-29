import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { features } from "@/config/env";
import { buildAuditContext } from "@/mcp/audit";
import { buildWriteLayer, crm } from "@/mcp/runtime";
import { buildServer } from "@/mcp/server";
import { enabledIntegrations } from "@/modules/settings/integrations";

/**
 * The CRM Copilot's hands: Fennec's own MCP server, in-process, as the person
 * using it.
 *
 * The copilot has no CRM access of its own. Every read and every confirmed
 * write is a `tools/call` on the same server an MCP key reaches, built for the
 * signed-in person, so admin-only tools are absent for a member, a switched-off
 * module's and an unconfigured integration's tools are absent for everyone,
 * a destructive tool still wants `confirm`, a refusal comes back in its own
 * words and a crash is scrubbed. Each call also lands on the MCP audit rail as
 * that person under the key "copilot" (`mcp/audit.ts`).
 *
 * On top of what the server already decides, the copilot narrows the list:
 */

/**
 * Read tools the copilot leaves out, each for a reason a chat cannot use:
 * - preview_paper_subject: one LLM gateway call per use, a second spend inside a chat turn;
 * - describe_paper_template: reaches Corsac's API to set paper up, an admin's setup tool;
 * - list_synced_emails: the mailbox ledger, with one Gmail call per row when checked;
 * - list_my_mcp_keys: the person's API keys, which a chat has no business reading out;
 * - list_jobs, get_job: the background job queue, an operator's screen;
 * - the files (export_records, download_quote_pdf, get_call_recording, download_signed_document,
 *   download_proposal_file, download_partner_agreement): bytes a chat cannot read, and two reach Cape or Corsac;
 * - the mailbox reads (list_mailbox_messages, list_mailbox_events, get_mailbox_signals): a provider call each;
 * - connect_mailbox: a consent page is the person's to open, not the copilot's to hand round;
 * - get_update_status, list_webhook_deliveries: the server's screens, an operator's;
 * - list_copilot_threads, get_copilot_thread: the copilot's own chats, which it already has.
 */
export const EXCLUDED_READS: ReadonlySet<string> = new Set([
  "preview_paper_subject",
  "describe_paper_template",
  "list_synced_emails",
  "list_my_mcp_keys",
  "list_jobs",
  "get_job",
  "export_records",
  "download_quote_pdf",
  "get_call_recording",
  "download_signed_document",
  "download_proposal_file",
  "download_partner_agreement",
  "list_mailbox_messages",
  "list_mailbox_events",
  "get_mailbox_signals",
  "connect_mailbox",
  "get_update_status",
  "list_webhook_deliveries",
  "list_copilot_threads",
  "get_copilot_thread",
]);

/**
 * The only changes the copilot may propose: everyday, non-destructive writes a
 * person would make on the page anyway. Each runs only once its person
 * confirms it. A name the server does not list on this instance
 * (`send_agent_feedback` while the outbound agents' Slack channel is not
 * connected, say) is simply not offered.
 */
export const COPILOT_WRITES: readonly string[] = [
  "add_note",
  "create_task",
  "complete_task",
  "create_lead",
  "update_lead",
  "advance_lead_status",
  "log_outreach",
  "update_contact",
  "update_deal",
  "move_deal_stage",
  "set_meeting_outcome",
  "send_agent_feedback",
];

/** A JSON Schema object as `tools/list` hands it over. */
export type ToolSchema = Tool["inputSchema"];

export interface CopilotTool {
  name: string;
  description: string;
  inputSchema: ToolSchema;
  /** True for a change the person confirms; false for a read the copilot runs itself. */
  write: boolean;
}

/** What one call answered: the tool's text, and whether it was an error or a refusal. */
export interface ToolAnswer {
  ok: boolean;
  text: string;
}

/**
 * The tools a copilot may use, out of what the server listed for this person:
 * every read except `EXCLUDED_READS`, and the writes in `COPILOT_WRITES`. A
 * tool marked destructive is never offered, whatever list it is on.
 */
export function copilotCatalogue(listed: readonly Tool[]): CopilotTool[] {
  const tools: CopilotTool[] = [];
  for (const tool of listed) {
    if (tool.annotations?.destructiveHint === true) continue;
    const read = tool.annotations?.readOnlyHint === true;
    const write = !read && COPILOT_WRITES.includes(tool.name);
    if (read ? EXCLUDED_READS.has(tool.name) : !write) continue;
    tools.push({ name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema, write });
  }
  return tools;
}

/** The MCP result's first text block, and its error flag. */
function answerOf(result: Record<string, unknown>): ToolAnswer {
  const blocks = Array.isArray(result.content) ? (result.content as Array<{ type?: string; text?: string }>) : [];
  const text = blocks.find((b) => b.type === "text" && typeof b.text === "string")?.text ?? "";
  return { ok: result.isError !== true, text };
}

export interface CopilotTools {
  catalogue: CopilotTool[];
  call(name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
  close(): Promise<void>;
}

/**
 * Connect to the server as `caller`. One connection per turn (or per confirm):
 * building the server is a few milliseconds of registrations, and a fresh one
 * reads the modules, integrations and role as they are now.
 */
export async function connectCopilotTools(caller: { userId: string; role: string }): Promise<CopilotTools> {
  const server = buildServer(
    crm,
    buildWriteLayer(caller),
    caller,
    buildAuditContext({ ...caller, keyId: "copilot" }),
    features.enabledModules(),
    enabledIntegrations(),
  );
  const client = new Client({ name: "fennec-copilot", version: "1.0.0" });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
  const { tools } = await client.listTools();
  const catalogue = copilotCatalogue(tools);
  const allowed = new Set(catalogue.map((t) => t.name));
  return {
    catalogue,
    async call(name, args) {
      // The agent checks the list before it calls; this is the second lock.
      if (!allowed.has(name)) return { ok: false, text: `${name} is not a tool the copilot can use here.` };
      try {
        return answerOf(await client.callTool({ name, arguments: args }));
      } catch (err) {
        // An argument the tool's schema refused arrives as a protocol error,
        // whose message says which argument and why: that is what the model
        // needs to try again.
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, text: /validation/i.test(message) ? message.slice(0, 600) : `${name} could not be run.` };
      }
    },
    close: () => client.close(),
  };
}
