import type { CrmWriteLayer } from "../server";
import { jsonContent, needed } from "../tool-kit";
import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";

/** All-user. */
export function registerTemplateWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "save_template",
    {
      title: "Create or change an email template",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Create an email template (leave id out; brandId, name, subject and bodyHtml are needed) or change one by id: only " +
        "what you send changes. A new one's slug is derived from the name if omitted; the slug and brand never change afterwards.",
      inputSchema: {
        id: z.string().optional().describe("Template id (tpl_…), from list_templates; leave out to create one"),
        brandId: z.string().optional().describe("A new template's brand id (brd_…), from list_pipelines or list_brands"),
        name: z.string().min(1).max(200).optional(),
        slug: z.string().max(200).optional(),
        subject: z.string().min(1).max(300).optional(),
        bodyHtml: z.string().max(100_000).optional().describe("The HTML body"),
        isActive: z.boolean().optional(),
      },
    },
    async (args) => {
      const { id, brandId, slug, ...rest } = args;
      if (id) return jsonContent(await write.updateTemplate({ id, ...rest }));
      return jsonContent(
        await write.createTemplate({
          ...rest,
          slug,
          brandId: needed(brandId, "brandId"),
          name: needed(rest.name, "name"),
          subject: needed(rest.subject, "subject"),
          bodyHtml: needed(rest.bodyHtml, "bodyHtml"),
        }),
      );
    },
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
