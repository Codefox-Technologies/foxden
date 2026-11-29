import type { McpToolDef, McpToolResult } from "@codefox/shared/mcp/server.ts";
import { structuredResult } from "@codefox/shared/mcp/tool-kit.ts";
import type { McpCtx } from "./auth";
import { pageUrl, type Tool } from "./answer";
import { OUTPUT_SCHEMAS } from "./output-schemas";

/**
 * Library's tool surface (build phase release 4, "one surface"): which tools a caller is shown, in what order, and the
 * rules every answer keeps on the way out. It is the registration and listing layer only; what a tool does stays in its
 * own module.
 *
 * - **The core set leads.** A fresh agent's tools/list starts with the core tools, in `CORE_TOOLS`' order
 *   (`describe_library` first, as the instructions say), then `graph`, then everything else in the order tools.ts
 *   registers it. describe_library names the core set too (`core_tools`), and the server's instructions are written
 *   around it.
 * - **The list follows the caller's rights.** A tool the caller can only be refused is not listed: an admin's tools to
 *   anyone but an admin (an agent never is one), and a person's notification tools to an agent. A hidden tool is
 *   still callable, and answers with its ordinary refusal, never `unknownToolMessage`, so a client that cached it
 *   before is told why.
 * - **Every page an answer names carries its address** (`url`, beside `page_id`, or beside `id` on a page's own row), so
 *   a client that cites (ChatGPT's company knowledge and deep research) can, and an agent can hand a person the link.
 * - **Every tool declares its `outputSchema`** (lib/mcp/output-schemas.ts).
 */

/** The tools a fresh agent is pointed at, in the order tools/list gives them. */
export const CORE_TOOLS = [
  "describe_library",
  "list_spaces",
  "list_pages",
  "search",
  "read_page",
  "read_pages",
  "edit_page",
  "save_page",
  "propose_edit",
  "related",
  "changes",
  "comment",
] as const;

/** Right after the core: the link graph's reads in one tool. */
export const NEXT_TOOLS = ["graph"] as const;

/** An admin's tools: each refuses anyone else, so only an admin is shown them. */
export const ADMIN_TOOLS: ReadonlySet<string> = new Set([
  "set_space_quota",
  "set_suite_links",
  "define_space_type",
  "set_space_type",
  "link_space_to_record",
  "set_hybrid_search",
  "export_configuration",
  "apply_configuration",
  "add_starter_templates",
  // Release 7: the brain's run log (set_brain is a space's managers' too, so it stays listed).
  "brain_runs",
  // 0102: choosing which agent reads the brain's daily report.
  "grant_brain_report",
  // H3: loading past calls from Arctic.
  "load_past_calls",
  // H9: asking the gardener to tend a space now.
  "tend_space",
  // 0098: the company's room types (list_room_types is anyone's read).
  "set_room_type",
  "delete_room_type",
  // Settings' manager pages.
  "delete_space_type",
  "fill_spaces_of_type",
  "order_space_types",
  "add_person",
  "add_agent",
  "set_person",
  "set_brand",
  "set_company_name",
  "describe_connections",
  "set_fennec_manager",
  "make_company_spaces",
  "set_notification_defaults",
  "send_test_email",
  "describe_updates",
  "apply_update",
]);

/**
 * A person's tools, each refusing an agent identity: it is told nothing (no inbox or mail), it never signs off
 * (record_sent), and it never reviews, so nothing waits for it (list_waiting).
 */
export const PERSON_TOOLS: ReadonlySet<string> = new Set([
  "watch",
  "set_notification_choices",
  "record_sent",
  "list_waiting",
  // A person's inbox, what colleagues shared with them, asking to edit, and turning down what waits.
  "list_notifications",
  "mark_notifications_read",
  "clear_notifications",
  "shared_with_me",
  "open_shared",
  "request_space_access",
  "decline_proposal",
  "decline_proposed_page",
  // An agent identity never sends, invites or makes a link by itself: these doors out of a room or a page are a person's.
  "share_page",
  "invite_to_room",
  "send_room_invitations",
  "new_invitee_link",
  "revoke_room_invitee",
  "new_room_link",
  "answer_room_question",
  "send_followup_answer",
  // A follow-up draft never reaches the reader without a person (lib/brain/followup/no-send.int.test.ts): an agent drafts and reads them only.
  "mark_followup_sent",
  "discard_followup",
  "publish_room_terms",
  "decide_room_approval",
  "send_room_document",
]);

/**
 * A manager's reads that a manager may also give an agent (0102: the brain's daily report): shown to a manager and to
 * every agent, since which agent was chosen is asked at the call, and never to a person who is not a manager.
 */
export const MANAGER_OR_AGENT_TOOLS: ReadonlySet<string> = new Set(["brain_report"]);

/** Whether tools/list shows this caller the tool: none it could only be refused. */
export function listedFor(def: McpToolDef, ctx: McpCtx): boolean {
  if (ADMIN_TOOLS.has(def.name) && ctx.user.role !== "admin") return false;
  if (MANAGER_OR_AGENT_TOOLS.has(def.name) && ctx.user.role !== "admin" && ctx.user.kind !== "agent") return false;
  if (PERSON_TOOLS.has(def.name) && ctx.user.kind === "agent") return false;
  return true;
}

const FIRST: readonly string[] = [...CORE_TOOLS, ...NEXT_TOOLS];

/** The surface's order: the core, then graph, then the rest as registered. */
function inSurfaceOrder(tools: Tool[]): Tool[] {
  const key = (t: Tool, i: number): [number, number] => (FIRST.includes(t.def.name) ? [0, FIRST.indexOf(t.def.name)] : [1, i]);
  return tools
    .map((t, i) => ({ t, k: key(t, i) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1])
    .map(({ t }) => t);
}

/** Every object in `value` that names a page by `page_id`, or is a page's own row (`id`), with that page's address beside it. */
function withPageUrls(value: unknown): { value: unknown; added: boolean } {
  let added = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== "object" || v === null) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x);
    const id = typeof out.page_id === "string" ? out.page_id : typeof out.id === "string" ? out.id : null;
    if (id?.startsWith("pge_") && !("url" in out)) {
      out.url = pageUrl(id);
      added = true;
    }
    return out;
  };
  const walked = walk(value);
  return { value: walked, added };
}

/** A result's `structuredContent` replaced, its JSON text block with it (any other block, such as an untrusted note, kept). */
function replaced(result: McpToolResult, payload: Record<string, unknown>): McpToolResult {
  const first = result.content[0];
  if (!first || first.text !== JSON.stringify(result.structuredContent)) return result;
  const fresh = structuredResult(payload, { isError: result.isError });
  return { ...result, content: [fresh.content[0]!, ...result.content.slice(1)], structuredContent: payload };
}

/** The core tools this caller is listed, in order (describe_library's `core_tools`). */
const coreFor = (tools: Tool[], ctx: McpCtx) => tools.filter((t) => (CORE_TOOLS as readonly string[]).includes(t.def.name) && listedFor(t.def, ctx)).map((t) => t.def.name);

/**
 * The toolset as the surface serves it: in its order, each with its output schema, every page an answer names with
 * its address, and describe_library's answer naming the core set. A tool with no output schema does not start.
 */
export function withSurface(tools: Tool[]): Tool[] {
  const ordered = inSurfaceOrder(tools);
  const served: Tool[] = ordered.map((tool) => {
    const schema = OUTPUT_SCHEMAS[tool.def.name];
    if (!schema) throw new Error(`${tool.def.name} has no output schema: add it to lib/mcp/output-schemas.ts.`);
    const def = { ...tool.def, outputSchema: schema };
    return {
      def,
      handler: async (ctx, args) => {
        let result = await tool.handler(ctx, args);
        if (result.isError || !result.structuredContent) return result;
        let payload = result.structuredContent;
        if (tool.def.name === "describe_library") payload = { ...payload, core_tools: coreFor(served, ctx) };
        const urls = withPageUrls(payload);
        if (urls.added || payload !== result.structuredContent) result = replaced(result, urls.value as Record<string, unknown>);
        return result;
      },
    };
  });
  return served;
}
