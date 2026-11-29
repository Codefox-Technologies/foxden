import type { CrmReadLayer } from "../server";
import { CUSTOM_FIELD_FILTER, jsonContent } from "../tool-kit";
import { partnerStatus } from "@/db/schema";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Partner reads (converted partnership leads). */
export function registerPartnerReads(server: McpServer, crm: CrmReadLayer): void {
  server.registerTool(
    "list_partners",
    {
      title: "List partners",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List Partners: converted partnership leads, with their agreement + " +
        "commission terms, contact and company. Newest first. Optional status / " +
        "owner / free-text filters, and their own fields (fields). Returns { rows, total, figures }: walk `offset` up in steps " +
        "of `limit` until offset >= total. A test partner (its partnership lead or its company is a test " +
        "record) is listed with testRecord: true and counted in total, but left out of figures " +
        "({ partners, active }, every status under the other filters): the partner totals the Partners page heads with.",
      inputSchema: {
        status: z.enum(partnerStatus.enumValues).optional().describe("pending | active | ended"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        query: z.string().optional().describe("Free-text match on partner / contact / company"),
        fields: CUSTOM_FIELD_FILTER(),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip: page with this rather than raising the cap"),
      },
    },
    async (args) => jsonContent(await crm.listPartners({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "get_partner",
    {
      title: "Get partner",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one Partner by id, with the partnership terms (nature, commission %, " +
        "signed agreement: incl. whether a signed-agreement file is attached via " +
        "hasAgreementFile + its filename), contact and company. Returns null if none has that id.",
      inputSchema: { id: z.string().describe("Partner id (prt_…), from list_partners") },
    },
    async ({ id }) => jsonContent(await crm.getPartner(id)),
  );

  server.registerTool(
    "list_partner_payouts",
    {
      title: "List partner payouts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the partner payout ledger, newest first. Filter by partner, deal or a " +
        "paid-on date range. A negative amount is a clawback. Amounts are minor " +
        "units (cents) as strings; totals are per-currency and never summed across. " +
        "A payout on a test record (set_test_record) is left out, as from " +
        "get_partner_summary's net paid and the partner portal, unless dealId names " +
        "its deal: one deal's own ledger lists every payout on it, each marked testRecord.",
      inputSchema: {
        partnerId: z.string().optional().describe("Partner id (prt_…), from list_partners"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals"),
        from: z.string().max(20).optional().describe("Paid on or after, YYYY-MM-DD"),
        to: z.string().max(20).optional().describe("Paid on or before, YYYY-MM-DD"),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (args) => jsonContent(await crm.listPartnerPayouts(args)),
  );

  server.registerTool(
    "get_partner_summary",
    {
      title: "Get partner summary",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Summarise a partner's headline numbers: net paid by currency (payouts minus " +
        "clawbacks, a payout on a test record left out), how many leads/contacts/companies/deals they introduced, " +
        "their confirmed per-deal percentages, `commission`: how they are paid (kind share with the standing pct, or kind " +
        "fixed with amountCentimes and currency per won deal, whose deals have no share to agree), and `figures`: the open pipeline and " +
        "won value from their deals per currency (minor units, never summed across " +
        "currencies) and how many of their deals still wait for an agreed share.",
      inputSchema: { partnerId: z.string().describe("Partner id (prt_…), from list_partners") },
    },
    async ({ partnerId }) => jsonContent(await crm.getPartnerSummary(partnerId)),
  );
}
