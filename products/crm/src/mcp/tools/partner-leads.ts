import type { CrmReadLayer } from "../server";
import { CUSTOM_FIELD_FILTER, PARTNER_KIND_KEY, jsonContent } from "../tool-kit";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Partnership-lead reads. */
export function registerPartnerLeadReads(server: McpServer, crm: CrmReadLayer): void {
  server.registerTool(
    "list_partner_leads",
    {
      title: "List partnership leads",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List Potential Partnership Leads (organisations that could partner with " +
        "us and bring business): a bucket separate from sales leads. Newest first, " +
        "with contact / company / owner joins, each row's kind, last touch (lastTouchAt: their last " +
        "call, meeting or email), next step (nextTask, the earliest open task with their person, or " +
        "null), needsNextStep (open and nothing scheduled), the Partner it became (convertedPartner) " +
        "and testRecord. Filters: status (a status, or to_work for every working one), kind, region, " +
        "owner, needsNextStep, free text and their own fields (fields). Returns { rows, total, counts }: counts is what the " +
        "list's tabs show (byStatus, all, toWork, needsNextStep, test records included) and its " +
        "figures (total, converted and decided, test records left out), under every filter but the " +
        "stage. Walk `offset` up in steps of `limit` until offset >= total.",
      inputSchema: {
        status: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe("A status key from list_picklists partner_lead_status, or to_work for every working one (all but converted and disqualified)"),
        kind: PARTNER_KIND_KEY().optional(),
        region: z.string().optional().describe("Exact region, as on the lead (South Africa, UK…)"),
        needsNextStep: z.boolean().optional().describe("Only open leads with no open task"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        query: z.string().optional().describe("Free-text match on name / email / phone / company"),
        fields: CUSTOM_FIELD_FILTER(),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip: page with this rather than raising the cap"),
      },
    },
    async (args) => jsonContent(await crm.listPartnerLeads({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "get_partner_lead",
    {
      title: "Get partnership lead",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one partnership lead by id, with contact, company and owner detail, its kind, last " +
        "touch, next step, the Partner it became, and moves: every stage it reached with when and " +
        "who (the page's stage journey). Returns null if no partnership lead has that id.",
      inputSchema: {
        id: z.string().describe("Partnership lead id (plead_…), from list_partner_leads"),
      },
    },
    async ({ id }) => jsonContent(await crm.getPartnerLead(id)),
  );
}
