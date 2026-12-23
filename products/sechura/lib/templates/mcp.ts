import { z } from "zod/v4";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { listTemplatesOp } from "./api";

const ListTemplatesInput = z.object({
  category: z.string().optional().describe("Only this category: sales, projects, marketing, people, operations or management."),
});

/** Installing a template is a person's, in the app: no tool. */
export const TEMPLATE_TOOLS: WorkToolset = [
  tool({
    name: "list_templates", title: "List templates", scope: "read",
    description: "The templates people can start a board from in the app's gallery: the shipped library, the business packages and this workspace's own. " +
      "For each: its key, name, one-line summary, category, what's inside (boards with their views, automations, dashboards), how many sample records, " +
      "and whether it is in use (its board's key). Installing one is a manager's, in the app (/templates?t=<key>): suggest it, don't try to install it.",
  }, ListTemplatesInput, async (actor, input) => listTemplatesOp(actor, (input as { category?: unknown } | null)?.category)),
];
