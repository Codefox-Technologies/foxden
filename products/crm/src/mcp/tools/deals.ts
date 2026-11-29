import type { CrmReadLayer, CrmWriteLayer } from "../server";
import { CUSTOM_FIELD_FILTER, DATE_RANGE_NOTE, customFieldsInput, dateRangeInput, jsonContent } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { contactSource } from "@/db/schema";
import { BULK_LIMIT } from "@/modules/bulk/service";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Opportunity reads. */
export function registerDealReads(server: McpServer, crm: CrmReadLayer, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "list_deals",
    {
      title: "List deals",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List pipeline deals (board view) with stage, owner, value and latest " +
        "activity, the most recent stage entries first. Filter by pipeline, owner, " +
        "source, status, stage, referring partner, or the referral working queue " +
        "(partner-introduced deals whose percentage isn't confirmed yet). Without a " +
        "status, deals closed longer ago than the team's closed_on_board_days (30 by default) are left out unless includeClosed. " +
        "Returns { rows, total }: walk `offset` up in steps of `limit` until " +
        "offset >= total. The board's first two columns are leads, not deals: the leads at " +
        "the meeting-booked and meeting-held stages (list_lead_stages), which the " +
        "Leads page no longer lists. includeDiscovery adds them as `discoveryLeads` beside rows " +
        "(never in rows or total, and with no value): {id (lead_…), status, contactId, contactName, " +
        "companyId, companyName, ownerId, ownerName, stageEnteredAt, meetingAt (booked: the next " +
        "meeting to come; sat: the meeting it sat), awaitingOutcomeAt (booked: a past meeting with " +
        "no outcome yet), testRecord}, for the pipeline's brand, narrowed by ownerId, source and " +
        "query. qualify_lead converts a lead into a deal." +
        DATE_RANGE_NOTE,
      inputSchema: {
        pipelineSlug: z.string().optional().describe("Pipeline slug, from list_pipelines"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        source: z.enum(contactSource.enumValues).optional().describe("The deal contact's source"),
        query: z.string().optional().describe("Free text over title, contact and company names"),
        status: z.enum(["open", "won", "lost"]).optional(),
        stageSlug: z.string().optional().describe("Stage slug, from list_pipelines"),
        includeClosed: z.boolean().optional().describe("Include deals closed longer ago than closed_on_board_days"),
        partnerId: z
          .string()
          .optional()
          .describe(`Only deals credited to this partner (prt_…)${hidden.has("list_partners") ? "" : ", from list_partners"}`),
        unconfirmedReferral: z
          .boolean()
          .optional()
          .describe("Only partner-introduced deals with an unconfirmed percentage"),
        fields: CUSTOM_FIELD_FILTER(),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip: page with this rather than raising the cap"),
        includeDiscovery: z
          .boolean()
          .optional()
          .describe("Also return discoveryLeads: the leads at the meeting-booked and meeting-held stages, the board's first two columns"),
        ...dateRangeInput("expectedClose (the default), agreedStartAt, createdAt, stageEnteredAt, wonAt, lostAt"),
      },
    },
    async (args) => jsonContent(await crm.listDeals({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "get_deal",
    {
      title: "Get deal",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one deal with full detail (contact, company, stage, pipeline, owner), plus " +
        "`additionalContacts`: everyone else who was put on this opportunity, with the lead " +
        "each of them came from, and `originLead` {id, source, leadSource, createdAt}: the lead " +
        "the deal was converted from, null when there is none. Where the deal came from is " +
        "`originLead.leadSource`, not the contact's own `leadSource`. `stageTimes` is its " +
        "time in each stage: `steps` [{key, label, days, current}] for every step of the " +
        "sales cycle it reached, in order (the lead's meeting-booked and meeting-held steps, keyed discovery_booked and discovery_sat, " +
        "then each stage by id), every visit added up, `current` on the one it is in, which " +
        "counts up to now; `totalDays` from `start` (discovery_booked, discovery_sat, or " +
        "opened when no discovery is behind it) to the close (`endedAt`, `outcome`) or now. " +
        "Moves undone within a minute or marked a mistake are left out; days are calendar " +
        "days. Its notes, calls and meetings are not here: read them with `timeline` " +
        "(dealId). Null if not found.",
      inputSchema: { id: z.string().describe("Deal id (dl_…), from list_deals or search_records") },
    },
    async ({ id }) => jsonContent(await crm.getDeal(id)),
  );

  server.registerTool(
    "get_company",
    {
      title: "Get company",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one company with its profile (account owner, primary contact, " +
        "decision-maker) and the leads + contacts associated with it. Null if not found.",
      inputSchema: { id: z.string().describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async ({ id }) => jsonContent(await crm.getCompany(id)),
  );

  server.registerTool(
    "get_company_brand_kit",
    {
      title: "Get a company's brand kit",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get the company's scraped visual identity; logo (URL + small inline data: copy), " +
        "favicon, color palette + primary, fonts, site name/description; as one JSON " +
        "document, for co-branding meetings and collateral. Look up by company id OR by " +
        'website domain (e.g. "acme.com": the form a meeting recorder has from attendee ' +
        "emails). Null if no company matches; a matched company with brandKit null has " +
        "simply not been scraped yet (call refresh_company_brand_kit).",
      inputSchema: {
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies"),
        domain: z.string().optional().describe('Website domain, e.g. "acme.com"'),
      },
    },
    async (args) => withUntrustedNote(jsonContent(await crm.getCompanyBrandKit(args))),
  );
}

/** Opportunity writes. */
export function registerDealWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "create_deal",
    {
      title: "Create deal",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Create a pipeline deal for a contact. Defaults to the pipeline's first " +
        "stage when stageId is omitted. Returns the new deal id.",
      inputSchema: {
        title: z.string().min(1).max(300),
        pipelineId: z.string().describe("Pipeline id (pip_…), from list_pipelines"),
        contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        stageId: z.string().optional().describe("Stage id (stg_…), from list_pipelines"),
        value: z.string().max(30).optional().describe('Amount like "12 500.50"'),
        currency: z.string().max(3).optional().describe("Currency code; omit for the workspace default (Settings -> Currencies)"),
        ownerId: z.string().optional().describe("User id (usr_…), from list_users"),
        expectedClose: z.string().optional().describe("YYYY-MM-DD"),
        location: z.string().max(120).optional().describe("Country / region"),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.createDeal(args)),
  );

  server.registerTool(
    "move_deal_stage",
    {
      title: "Move deal stage",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Move a deal to another stage through the pipeline state machine. Returns " +
        "{ ok:false, error } if the transition isn't allowed. Pass lostReason when " +
        "moving to a lost stage. On a move back (to an earlier stage, or out of won or " +
        "lost), say whether the move that took the deal further was a mistake " +
        "(earlierMoveWasMistake); left out, the move is recorded as unanswered. A move to a won stage on an " +
        "instance with Pulse needs the agreed start date: pass agreedStartAt with the move, or it is refused.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        toStageId: z.string().describe("Target stage id (stg_…) in the deal's own pipeline, from list_pipelines"),
        lostReason: z
          .string()
          .max(500)
          .optional()
          .describe("Why it was lost: an option of the lost_reason list (list_picklists), by key or label, is stored as its key; other words are kept as written"),
        earlierMoveWasMistake: z
          .boolean()
          .optional()
          .describe(
            "Only on a move back: true when the deal never really got further (a mistaken move), " +
              "false when it did and has slipped back. Ignored on a move forward",
          ),
        agreedStartAt: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only on a move to a won stage: the agreed start (ISO date-time), saved with the win. Ignored on any other move"),
      },
    },
    async (args) => jsonContent(await write.moveDealStage(args)),
  );

  server.registerTool(
    "assign_deals",
    {
      title: "Assign deals",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Assign up to ${BULK_LIMIT} deals to one owner at once, or pass ownerId=null to leave them with nobody: the ` +
        "table's Assign to… on a selection. Each deal changes owner as update_deal's ownerId would, on its own, so " +
        "one that is refused (a won deal needs an owner) is left as it was and the rest still change. Returns how " +
        "many were assigned and refused, with each refusal's reason once.",
      inputSchema: {
        dealIds: z.array(z.string()).min(1).max(BULK_LIMIT).describe("Deal ids (dl_…), from list_deals"),
        ownerId: z.string().nullable().describe("Owning user id (usr_…) from list_users, or null for nobody"),
      },
    },
    async (args) => jsonContent(await write.assignDeals(args)),
  );

  server.registerTool(
    "move_deals_stage",
    {
      title: "Move deals stage",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        `Move up to ${BULK_LIMIT} deals of one pipeline to one of its stages at once: the table's Move to stage… ` +
        "on a selection. Each deal moves as move_deal_stage would, on its own, through the pipeline state machine, " +
        "the won rules and the stage's required fields; one that is refused is left where it was and the rest still " +
        "move. Deals of another pipeline than the stage's refuse the whole call, and nothing moves. Pass lostReason " +
        "when moving to a lost stage; a move back is recorded as unanswered. Returns how many moved and were " +
        "refused, with each refusal's reason once.",
      inputSchema: {
        dealIds: z.array(z.string()).min(1).max(BULK_LIMIT).describe("Deal ids (dl_…), from list_deals"),
        toStageId: z.string().describe("Target stage id (stg_…), from list_pipelines; every deal must be in its pipeline"),
        lostReason: z
          .string()
          .max(500)
          .optional()
          .describe("Why they were lost: an option of the lost_reason list (list_picklists), by key or label, is stored as its key; other words are kept as written"),
      },
    },
    async (args) => jsonContent(await write.moveDealsStage(args)),
  );
}
