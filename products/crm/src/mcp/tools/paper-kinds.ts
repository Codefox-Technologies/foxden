import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/**
 * Each pipeline's paper kinds over MCP (DEAL-01, DEAL-11; the configuration plan
 * ): the documents its deals send, which the paper panel's "Edit
 * list…" changes. The read is every key's; the write is an admin's, registered
 * only for an admin's key and refused by the binding too. Bound in
 * `runtime.ts`; faked in the tests.
 */
export interface PaperKindsLayer {
  listPaperKinds(input: { pipelineId?: string }): Promise<unknown>;
  setPaperKind(input: {
    pipelineId: string;
    key: string;
    add?: boolean;
    label?: string;
    after?: string | null;
    archived?: boolean;
    closesDeal?: boolean;
    templateId?: string | null;
  }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

export function registerPaperKindTools(server: McpServer, layer: PaperKindsLayer, isAdmin: boolean): void {
  server.registerTool(
    "list_paper_kinds",
    {
      title: "List each pipeline's agreement kinds",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the kinds of document each pipeline's deals send (or one pipeline's, with pipelineId), as the deal " +
        "page's agreements card offers them, archived ones last. Each kind: key (what the deal agreement tools " +
        "and the prepare_paper rule action take; it never changes), label (this instance's word), position (null once " +
        "archived), active, closesDeal (the closing agreement: a signed one stamps the deal and runs the rules on the sow_signed trigger, which can propose " +
        "the win) and templateId (its own Corsac template, else null: the brand's row of paper_templates decides). A " +
        "document of a kind writes the milestone steps <kind>_sent and <kind>_signed where its pipeline lists them " +
        "(list_milestone_steps). quote is the quote shell Fennec opens itself, never a kind.",
      inputSchema: {
        pipelineId: z.string().optional().describe("Pipeline id (pip_…), from list_pipelines; every pipeline when left out"),
      },
    },
    async (args) => json(await layer.listPaperKinds(args)),
  );

  if (!isAdmin) return;

  server.registerTool(
    "set_paper_kind",
    {
      title: "Change a pipeline's agreement kind",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change one agreement kind of a pipeline (managers only), as Edit list… on a deal's agreements card does, or add one " +
        "(add true; the key is made from what is sent, so \"Master services agreement\" becomes " +
        "master_services_agreement, and after says where it lands): rename it (label), move it (after: the key it goes " +
        "after, or null for first), archive it (archived true: no longer offered, kept on every deal that has one) or " +
        "restore it (archived false), say whether a signed one closes the deal (closesDeal), and name its own Corsac " +
        "template (templateId, doc_…; null for the brand's, from paper_templates). Its key never changes. Returns the " +
        "pipeline's kinds as list_paper_kinds shows them.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        key: z.string().min(1).max(60).describe("The kind's key, from list_paper_kinds (or the new kind's name, with add)"),
        add: z.boolean().optional().describe("Put a new kind on the list"),
        label: z.string().min(1).max(60).optional().describe("This instance's word for it"),
        after: z.string().max(40).nullable().optional().describe("Move it just after this key; null moves it first"),
        archived: z.boolean().optional().describe("true archives it, false restores it"),
        closesDeal: z.boolean().optional().describe("Whether a signed one closes the deal"),
        templateId: z
          .string()
          .max(100)
          .nullable()
          .optional()
          .describe("Its own Corsac template id (doc_…), from Corsac or the brand's row of paper_templates (list_settings); null for the brand's"),
      },
    },
    async (args) => json(await layer.setPaperKind(args)),
  );
}
