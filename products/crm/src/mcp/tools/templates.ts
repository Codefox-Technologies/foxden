import type { CrmWriteLayer } from "../server";
import { jsonContent } from "../tool-kit";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Template writes (all-user). */
export function registerTemplateWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "create_template",
    {
      title: "Create email template",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "Create an email template (HTML body). Slug is derived from the name if omitted.",
      inputSchema: {
        brandId: z.string().describe("Brand id (brd_…), from list_pipelines or list_brands"),
        name: z.string().min(1).max(200),
        slug: z.string().max(200).optional(),
        subject: z.string().min(1).max(300),
        bodyHtml: z.string().max(100_000),
        isActive: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.createTemplate(args)),
  );

  server.registerTool(
    "update_template",
    {
      title: "Update email template",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "Patch an email template by id. Only the fields you pass change.",
      inputSchema: {
        id: z.string().describe("Template id (tpl_…), from list_templates"),
        name: z.string().max(200).optional(),
        subject: z.string().max(300).optional(),
        bodyHtml: z.string().max(100_000).optional(),
        isActive: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.updateTemplate(args)),
  );

  server.registerTool(
    "delete_template",
    {
      title: "Delete email template",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "Delete an email template by id. Sent-mail history is unaffected.",
      inputSchema: { id: z.string().describe("Template id (tpl_…), from list_templates") },
    },
    async (args) => jsonContent(await write.deleteTemplate(args)),
  );
}
