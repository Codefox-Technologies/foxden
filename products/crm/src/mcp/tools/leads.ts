import type { CrmReadLayer, CrmWriteLayer } from "../server";
import { CUSTOM_FIELD_FILTER, DATE_RANGE_NOTE, PARTNER_KIND_KEY, customFieldsInput, dateRangeInput, jsonContent } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { contactSource, partnerStatus } from "@/db/schema";
import { LEAD_INVENTORY_STAGES } from "@/modules/leads/inventory";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Lead reads: the Leads bucket, its stages, meetings and history. */
export function registerLeadReads(server: McpServer, crm: CrmReadLayer, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "list_leads",
    {
      title: "List leads",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List CRM leads (the pre-pipeline inbound bucket), newest first, with " +
        "contact / company / owner joins, every stage unless status is given (the Leads page's " +
        "All leads leaves out the meeting-booked and meeting-held stages, which are worked on the " +
        "Opportunities board: list_deals includeDiscovery). Optional status, channel, lead source, owner, " +
        "partner and free-text filters. Returns { rows, total }: `total` is every lead the " +
        "filters match, so a workspace larger than one page is read by walking " +
        "`offset` up in steps of `limit` until offset >= total. Each row carries " +
        "`contactChannel`: \"personal\" (an email, mobile or direct line), \"switchboard\" " +
        "(only the company's HQ line; the person is not known yet) or \"none\"." +
        DATE_RANGE_NOTE,
      inputSchema: {
        status: z
          .string()
          .max(40)
          .optional()
          .describe(
            "Filter by a stage key from list_lead_stages. The stage with role parked holds leads to " +
              "come back to later, outside the working stages",
          ),
        source: z
          .enum(contactSource.enumValues)
          .optional()
          .describe(
            "Intake channel: how the lead reached the CRM, set by the system. Where it came from " +
              "(referral, a trade show, a data provider) is leadSource",
          ),
        leadSource: z
          .string()
          .max(120)
          .optional()
          .describe(
            "Lead source, matched however it was typed (\"Sales Navigator\" finds sales_navigator); " +
              "the configured options are list_settings' lead_sources. \"-\" lists the leads with none",
          ),
        region: z.string().optional().describe("Lead region as recorded; '-' finds missing regions"),
        stageReached: z
          .string()
          .max(60)
          .optional()
          .describe(
            "Leads that have ever reached this step, preserving history after later moves: a lead stage key " +
              "(list_lead_stages, a manager's own included), an opportunity stage's role (scoping, trial, proposal, " +
              "negotiation, won, lost; list_pipelines) or no_show. The older names scoping_audit, poc, " +
              "proposal_commercials, negotiation_decision, closed_won and closed_lost still work",
          ),
        inventoryStage: z.enum(LEAD_INVENTORY_STAGES).optional().describe("Overview bucket. No-show means the latest meeting is a confirmed no-show for a booked or nurtured lead, with no later rebooking"),
        realOnly: z.boolean().optional().describe("Exclude test leads and leads belonging to test companies, matching report totals"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        partnerId: z
          .string()
          .optional()
          .describe(`Only leads this partner introduced (prt_…)${hidden.has("list_partners") ? "" : ", from list_partners"}`),
        query: z.string().optional().describe("Free-text match on name / email / company"),
        fields: CUSTOM_FIELD_FILTER(),
        ...dateRangeInput("createdAt (the default), discoveryCompletedAt, qualifiedAt, disqualifiedAt"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Rows to skip: page with this rather than raising the cap"),
      },
    },
    // Lead rows carry the inbound message a stranger typed into a web form.
    async (args) => withUntrustedNote(jsonContent(await crm.listLeads({ ...args, limit: args.limit ?? 50 }))),
  );

  server.registerTool(
    "get_lead",
    {
      title: "Get lead",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one lead by id, with contact, company, owner, and qualified-deal " +
        "detail, plus `contactChannel` (\"personal\" | \"switchboard\" | \"none\", as in " +
        "list_leads). A disqualified lead's `lead.droppedAfterStep` is the furthest step the " +
        "lead had reached when it dropped out (a step of the milestone log; null " +
        "for none or before it was kept). `stageTimes` is its time in each stage, as " +
        "get_deal gives it (its opportunity's stages follow once converted; null before " +
        "the lead reached the meeting-booked or meeting-held stage). At a stage that converts (list_lead_stages), `convertChoices` says what " +
        "qualify_lead can join: `opportunities` (the open ones at its company or person, with stage and " +
        "people), `suggestedDealId` (the only one, or the only one carrying somebody from its meeting) and " +
        "`meetingMates` (other open leads at the company who sat its discovery meeting); null at any other " +
        "stage. Returns null if no lead has that id.",
      inputSchema: { id: z.string().describe("Lead id (lead_…), from list_leads or search_records") },
    },
    async ({ id }) => withUntrustedNote(jsonContent(await crm.getLead(id))),
  );

  server.registerTool(
    "lead_stage_history",
    {
      title: "Lead stage history",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every stage this lead has been at, newest first, from the audit trail; " +
        "including the terminal converted/disqualified moves. Each entry carries its " +
        "audit `id` and names who moved it (`actorName`, null for an automatic move) " +
        "and what caused it (`source`: 'calendar' when a matched meeting did, 'arctic' " +
        "when a recorded meeting did, null when a person did), plus the event or " +
        "meeting id in `detail`. A person's move back also carries, in `detail`, " +
        "`earlierMoveMistake` (true, false, or null when nobody answered) and `undoes`, " +
        "the `id`s of the forward moves it took back, and `undoesMovesBack`, the `id`s of " +
        "the earlier moves back whose proofs it took back (voided only when " +
        "`earlierMoveMistake` is true). Use it to answer why a lead is at " +
        "the stage it is at.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads or search_records"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
      },
    },
    async (input) => jsonContent(await crm.leadStageHistory(input)),
  );

  server.registerTool(
    "list_milestones",
    {
      title: "List milestones",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the milestone log behind a company, a lead or an opportunity (send exactly one id): " +
        "each proof that the company reached a step of the sales cycle, which is how a count " +
        "never goes down when the company moves on. Steps: outreach_attempted, contacted, " +
        "discovery_booked, discovery_sat, opportunity, negotiation, won, lost, and each pipeline's own " +
        "(list_milestone_steps). Each row: id, " +
        "companyKey (the company id, or a lead id while that lead has no company), cycle (a " +
        "company that came back after being dropped, nurtured or lost starts the next one), " +
        "leadId, dealId, step, happenedAt (when it really happened), proof (call, meeting, " +
        "email, nda_paper, stage_move, manual, or filled_in for an earlier step a later one " +
        "implies), proofRef (the call, meeting or agreement id, or the stage move's audit id from " +
        "lead_stage_history), causedById (for a filled-in row), ownerId, and voided with " +
        "voidedAt, voidedBy and voidReason. A voided row does not count. Oldest first within " +
        "each cycle.",
      inputSchema: {
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        leadId: z.string().optional().describe("Lead id (lead_…), from list_leads or search_records"),
        dealId: z.string().optional().describe("Opportunity id (dl_…), from list_deals or search_records"),
      },
    },
    async (input) => jsonContent(await crm.listMilestones(input)),
  );

  server.registerTool(
    "list_lead_meetings",
    {
      title: "List lead meetings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List a lead's discovery meetings, newest first (the Meetings box on the lead page). " +
        "Each: id (mtg_…), scheduledAt (its start), bookedAt (when it was agreed), outcome " +
        "(upcoming, sat, no_show, rescheduled, cancelled, not_recorded), shownOutcome (an " +
        "upcoming meeting meeting_not_recorded_hours past its start reads not_recorded), suggestedOutcome " +
        "(what Fennec's evidence suggests, waiting for a person), movedBy (prospect or us, " +
        "for a reschedule), nextStep after a miss (rebook, nurture, drop_out), rebookTaskId, " +
        "rescheduledToId (the meeting that replaced it), decidedBy, decidedAt, googleEventId, " +
        "recallMeetingId, and nextStepDefault: the next step to offer first if it is recorded " +
        "as a miss (nurture once it would be the lead's second miss), and secondMiss. rebookOverdue is true " +
        "when a Rebook has gone rebook_overdue_days (list_settings) with no new meeting. nextSteps: the next steps on offer after a miss " +
        "(nurture only while the parked stage is active, list_lead_stages).",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads or search_records"),
      },
    },
    async (input) => jsonContent(await crm.listLeadMeetings(input)),
  );

  server.registerTool(
    "automatic_stage_moves",
    {
      title: "Automatic stage moves",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every lead stage move Fennec made on its own, newest first, each with its " +
        "`source`: a matched meeting ('calendar') or a meeting recording ('arctic'), or an " +
        "outreach move ('cloudtalk-call', 'cape-call', 'manual-call', 'email-sent', 'logged-email', " +
        "'gmail-sync', 'gmail-import', 'outlook-sync', 'outlook-import', 'linkedin', 'contacted-check'). Each says whether a " +
        "person put it back within 48 hours (`reversedAt`, `reversedTo`, `reversedBy`). " +
        "Read the reversals one source at a time: near zero for 'calendar' and 'arctic' " +
        "means the email matching is picking the right lead, and is the number to watch in " +
        "the first week after switching the calendar feature on. `limit` counts every " +
        "source, so raise it, or shorten `days`, when calls crowd out the meetings. " +
        "`reversedOnly` narrows to just the moves a person undid.",
      inputSchema: {
        days: z.number().int().min(1).max(365).optional().describe("How far back (default 7)"),
        reversedOnly: z.boolean().optional().describe("Only moves a person undid"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 200"),
      },
    },
    async (input) => jsonContent(await crm.automaticStageMoves(input)),
  );

  server.registerTool(
    "list_document_views",
    {
      title: "List document views",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every time a signer first opened a Corsac document that Fennec matched to " +
        "a contact, newest first: who, which document (`corsacDocumentId`, " +
        "`paperKind` (its kind's key, list_paper_kinds) when it is an agreement Fennec drew), when (`viewedAt`, " +
        "Corsac's own clock), and the deal it landed on with its owner. `push` says " +
        "what happened to the pop-up once one is decided. Corsac sends one view per " +
        "person per document, ever: a second open does not appear. `dealId` narrows " +
        "to one opportunity.",
      inputSchema: {
        days: z.number().int().min(1).max(365).optional().describe("How far back (default: document_view_windows' days, 30)"),
        dealId: z.string().optional().describe("Only views on this deal (dl_…), from list_deals"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 100"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (input) => jsonContent(await crm.listDocumentViews(input)),
  );

  server.registerTool(
    "document_view_outcomes",
    {
      title: "Document view outcomes",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Measure whether ringing a signer while they have a document open gets it " +
        "signed: the evidence for or against the document-view pop-up. Over the " +
        "last `days` of document views: how many there were, how many popped up on " +
        "the owner's phone (`pushed`), how many were followed by an outbound call to " +
        "the person within `callWithinMinutes` (matched by contact and by any of their three " +
        "numbers), and (the number that says whether ringing works) signed " +
        "within `signWithinHours`, split `called` vs `notCalled`. `decided` counts only views " +
        "whose sign window has run out (or that signed inside it). The windows and the default " +
        "`days` are set_setting document_view_windows (30 minutes, 24 hours and 30 days unless the team " +
        "changed them; the field names keep those defaults' words). Also the median " +
        "days from Send to signature for Fennec's own agreements, by kind, and the newest " +
        "200 views with their `calledAt`/`signedAt` (the counts cover every view in " +
        "the window; `truncated` says if even that hit its ceiling).",
      inputSchema: {
        days: z.number().int().min(1).max(365).optional().describe("How far back (default: document_view_windows' days, 30)"),
      },
    },
    async (input) => jsonContent(await crm.documentViewOutcomes(input)),
  );

  server.registerTool(
    "list_stage_proposals",
    {
      title: "List stage proposals",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the stages a rule proposed for a person to decide: today, 'the closing agreement " +
        "(its kind's own name) came back signed; mark it won?'. Newest first: the deal, the proposed stage, the " +
        "evidence it rests on (Corsac document id and title, when it was signed, the " +
        "client's signers by name) and `status`; open (undecided), confirmed (the " +
        "move was made, from the proposal or by hand), dismissed, or overtaken (the " +
        "deal closed some other way). One per deal per stage, ever: a dismissed " +
        "proposal is never made again. Decide one with resolve_stage_proposal.",
      inputSchema: {
        dealId: z.string().optional().describe("Only this deal (dl_…), from list_deals"),
        status: z
          .enum(["open", "confirmed", "dismissed", "overtaken"])
          .optional()
          .describe("open = undecided; omit for every status"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (input) => jsonContent(await crm.listStageProposals(input)),
  );

  server.registerTool(
    "signature_to_kickoff",
    {
      title: "Signature to kickoff",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Measure the days from a signed closing agreement to the delivery kickoff, over deals won in the " +
        "last `days` (default 90): signature → confirmation (from Corsac's completion time " +
        "to the win: our clicking) and confirmation → kickoff (from the win to the kickoff " +
        "task being done: delivery's scheduling), each as a median over the deals it could " +
        "be measured for. A deal won before its closing agreement came back counts 0 days for the first " +
        "half. Also how many kickoffs are waiting, how many wins have no kickoff task, and up " +
        "to 200 deals with their dates (`truncated` if there were more; the counts cover all). " +
        "from/to (business dates, as Reports picks them) count the deals won from midnight on `from` " +
        "to the midnight after `to` instead.",
      inputSchema: {
        days: z.number().int().min(1).max(365).optional().describe("How far back (default 90)"),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("First day, YYYY-MM-DD on the business clock; wins over days"),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Last day, YYYY-MM-DD, inclusive; omit to run to now"),
      },
    },
    async (input) => jsonContent(await crm.signatureToKickoff(input)),
  );
}

/** Lead writes. */
export function registerLeadWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "create_lead",
    {
      title: "Create lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Log a new inbound lead (phone-in / referral) in the leads bucket; the way to " +
        "record a new person (prefer it over create_contact). Rejects a duplicate person " +
        "(same email/mobile, or same person at a matching company) with the existing " +
        "contact's id, unless allowDuplicate is set. Needs a name and at least an email, " +
        "a mobile, or the company's switchboard (hqPhone). A verified company with only its " +
        "switchboard and a decider's title IS a lead: pass the title as name (e.g. \"Operations " +
        "Director\"), the company and hqPhone; list_leads / get_lead then show it as " +
        "contactChannel \"switchboard\" until update_contact, on the lead's contactId (get_lead " +
        "returns it), adds the person's email or mobile. A lead or contact field a manager made required " +
        "(list_fields `required`) must be sent, or nothing is created and the refusal names it.",
      inputSchema: {
        name: z.string().min(1).max(200).describe("The person's full name, or for a switchboard lead the decider's title"),
        email: z.string().email().max(200).optional().describe("Email address, also a dedup key"),
        phone: z.string().max(40).optional().describe("Mobile: the dedup / call-attribution key"),
        hqPhone: z.string().max(40).optional().describe("HQ / switchboard. Enough on its own for a switchboard lead; never a dedup key"),
        directPhone: z.string().max(40).optional().describe("Direct line (display only)"),
        jobTitle: z.string().max(120).optional().describe("Job title, e.g. Operations Director"),
        linkedinUrl: z.string().max(300).optional().describe("LinkedIn profile URL"),
        company: z
          .string()
          .max(200)
          .optional()
          .describe("Their company's name: matched to a company already in the CRM, or a new one is made"),
        message: z.string().max(5000).optional().describe("What they asked for, in their words; kept on the lead's timeline"),
        source: z
          .enum(["manual", "referral", "website", "outbound"])
          .optional()
          .describe(
            "Intake channel: how the lead reached the CRM (default manual). Not where it came " +
              "from: a referral or a trade show goes in leadSource",
          ),
        leadSource: z
          .string()
          .max(120)
          .optional()
          .describe(
            "Where the lead came from, e.g. referral: one of list_settings' lead_sources once the workspace " +
              "has saved that list (anything else is refused), written as the option or its label",
          ),
        vertical: z.string().max(120).optional().describe("Industry vertical"),
        companySize: z.string().max(60).optional().describe("Company size band, one of list_settings' company_sizes"),
        location: z.string().max(200).optional().describe("Country / region"),
        allowDuplicate: z
          .boolean()
          .optional()
          .describe("Create even if it matches an existing person (records an override)."),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.createLead(args)),
  );

  server.registerTool(
    "import_leads",
    {
      title: "Import leads from CSV",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Create many leads from a CSV's text, as the Import leads screen does: the header row is read the same way " +
        "(name or first and last, email, mobile, company, job title, lead source, vertical, company size, region, notes, " +
        "and any lead custom field by its name or key), each row a new lead you own, with no first-response task. " +
        "A person already here is reported in skippedDuplicates; onDuplicate fill_blanks also fills their empty fields " +
        "(and their newest lead's) from the row, never changing a value they have, and `filled` says how many. " +
        "A lead source off a saved list, or a value a custom field refuses, refuses the whole file before anything is written. " +
        "Returns created, merged, skipped, skippedDuplicates, refused and filled.",
      inputSchema: {
        csv: z.string().min(1).max(2_000_000).describe("The CSV text, header row first (comma or semicolon separated)"),
        onDuplicate: z.enum(["skip", "fill_blanks"]).optional().describe("When someone is already here: skip (the default) or fill_blanks"),
      },
    },
    async (args) => jsonContent(await write.importLeads(args)),
  );

  server.registerTool(
    "create_lead_from_meeting",
    {
      title: "Create lead from meeting",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Turn an Arctic meeting's external attendees into leads (one per attendee " +
        "not already in the CRM), then attach the meeting to their timeline. Use " +
        "for a meeting list_meetings returns as unmatched (linked: false). " +
        "Idempotent: attendees already in the CRM are skipped.",
      inputSchema: {
        meetingId: z.string().describe("Arctic meetingId (from list_meetings)"),
      },
    },
    async (args) => jsonContent(await write.createLeadFromMeeting(args)),
  );

  server.registerTool(
    "create_partner_lead",
    {
      title: "Create partnership lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Log a Potential Partnership Lead; an organisation that could partner with " +
        "us and bring business (kept out of the sales-lead funnel). Creates or merges " +
        "the contact by email + mobile. Needs a name and at least an email or mobile.",
      inputSchema: {
        name: z.string().min(1).max(200),
        email: z.string().email().max(200).optional(),
        phone: z.string().max(40).optional().describe("Mobile: the dedup key"),
        jobTitle: z.string().max(120).optional(),
        linkedinUrl: z.string().max(300).optional(),
        company: z.string().max(200).optional(),
        partnershipNature: z
          .string()
          .max(5000)
          .optional()
          .describe("How they could partner with us and bring business"),
        kind: PARTNER_KIND_KEY().optional().describe("The first kind on list_picklists partner_kind when left out; the Partner it becomes takes it"),
        location: z.string().max(120).optional().describe("Region (UK, EU, US, ZA…)"),
        message: z.string().max(5000).optional(),
        source: z.enum(["manual", "referral", "website", "outbound"]).optional(),
      },
    },
    async (args) => jsonContent(await write.createPartnerLead(args)),
  );

  server.registerTool(
    "convert_partner_lead",
    {
      title: "Convert partnership lead to Partner",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Convert a partnership lead into a Partner with its terms: nature of the " +
        "partnership, how they are paid (commissionKind: share, a commission percentage, or fixed, " +
        "commissionFixedAmount in commissionFixedCurrency per won deal), and whether a signed agreement is in " +
        "place. Idempotent: returns the existing Partner if already converted.",
      inputSchema: {
        partnerLeadId: z.string().describe("Partnership lead id (plead_…), from list_partner_leads"),
        name: z.string().min(1).max(200).describe("Partnership name"),
        kind: PARTNER_KIND_KEY().optional().describe("The Partner's kind; the lead's own when left out"),
        partnershipNature: z.string().max(5000).optional(),
        commissionPct: z.string().max(10).optional().describe('Commission %, 0–100 (e.g. "12.5")'),
        commissionKind: z.enum(["share", "fixed"]).optional().describe("share (a % agreed on each deal, the default) or fixed (an amount per won deal)"),
        commissionFixedAmount: z.string().max(30).optional().describe('The amount per won deal, as typed (e.g. "1 500"); needed with fixed'),
        commissionFixedCurrency: z.string().length(3).optional().describe("One of list_settings currencies; needed with fixed"),
        agreementSigned: z.boolean().optional(),
        agreementSignedAt: z.string().max(20).optional().describe("YYYY-MM-DD"),
        agreementUrl: z.string().max(500).optional(),
        agreementNotes: z.string().max(2000).optional(),
      },
    },
    async (args) => jsonContent(await write.convertPartnerLead(args)),
  );

  server.registerTool(
    "update_partner",
    {
      title: "Update partner",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Update a Partner's name or terms; status (pending/active/ended), how they are paid (commissionKind: share, " +
        "a commission % agreed on each deal, or fixed, commissionFixedAmount in commissionFixedCurrency per won deal, " +
        "with no share to agree and payouts recorded in that currency), commission %, the " +
        "signed-agreement record, nature, region, payment profile (start date, payment " +
        "reference, payment notes), notes or owner, and its own fields (customFields, keys from list_fields " +
        "partner). Only the fields you pass change.",
      inputSchema: {
        id: z.string().describe("Partner id (prt_…), from list_partners"),
        name: z.string().trim().min(1).max(200).optional(),
        status: z.enum(partnerStatus.enumValues).optional(),
        kind: PARTNER_KIND_KEY().optional(),
        partnershipNature: z.string().max(5000).optional(),
        commissionPct: z.string().max(10).optional().describe('0–100 (e.g. "12.5")'),
        commissionKind: z.enum(["share", "fixed"]).optional().describe("share (a % agreed on each deal) or fixed (an amount per won deal)"),
        commissionFixedAmount: z.string().max(30).optional().describe('The amount per won deal, as typed (e.g. "1 500"); needed with fixed'),
        commissionFixedCurrency: z.string().length(3).optional().describe("One of list_settings currencies; needed with fixed"),
        agreementSigned: z.boolean().optional(),
        agreementSignedAt: z.string().max(20).optional().describe("YYYY-MM-DD"),
        agreementUrl: z.string().max(500).optional(),
        agreementNotes: z.string().max(2000).optional(),
        location: z.string().max(200).optional(),
        startDate: z.string().max(20).optional().describe("When the partnership began, YYYY-MM-DD"),
        paymentReference: z.string().max(200).optional().describe("Bank reference or payee id"),
        paymentNotes: z.string().max(2000).optional(),
        notes: z.string().max(5000).optional(),
        ownerId: z.string().optional().describe('Who looks after it: a user id (usr_…) from list_users, or "" for nobody'),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updatePartner(args)),
  );

  server.registerTool(
    "create_partner",
    {
      title: "Create partner",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Create a Partner directly for an existing contact (the usual path is " +
        "convert_partner_lead). Captures the partnership name, nature, how they are paid (commissionKind: " +
        "share, a commission %, or fixed, commissionFixedAmount in commissionFixedCurrency per won deal), " +
        "and signed-agreement record.",
      inputSchema: {
        contactId: z.string().describe("Existing contact id (cnt_…), from list_contacts or search_records"),
        name: z.string().min(1).max(200).describe("Partnership name"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        kind: PARTNER_KIND_KEY().optional(),
        partnershipNature: z.string().max(5000).optional(),
        commissionPct: z.string().max(10).optional().describe('0–100 (e.g. "12.5")'),
        commissionKind: z.enum(["share", "fixed"]).optional().describe("share (a % agreed on each deal, the default) or fixed (an amount per won deal)"),
        commissionFixedAmount: z.string().max(30).optional().describe('The amount per won deal, as typed (e.g. "1 500"); needed with fixed'),
        commissionFixedCurrency: z.string().length(3).optional().describe("One of list_settings currencies; needed with fixed"),
        agreementSigned: z.boolean().optional(),
        agreementSignedAt: z.string().max(20).optional().describe("YYYY-MM-DD"),
        agreementUrl: z.string().max(500).optional(),
        agreementNotes: z.string().max(2000).optional(),
        location: z.string().max(200).optional(),
        startDate: z.string().max(20).optional().describe("When the partnership began, YYYY-MM-DD"),
        paymentReference: z.string().max(200).optional().describe("Bank reference or payee id"),
        paymentNotes: z.string().max(2000).optional(),
      },
    },
    async (args) => jsonContent(await write.createPartner(args)),
  );

  server.registerTool(
    "set_partner_attribution",
    {
      title: "Set partner attribution",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Record (or clear) which partner introduced a lead, contact, company or " +
        "deal. Pass partnerId: null to clear. Only active/pending partners can be " +
        "newly attributed, and a partner is never the introducer of their own " +
        "contact or company. Does not set a percentage; see confirm_partner_percentage.",
      inputSchema: {
        entity: z.enum(["lead", "contact", "company", "deal"]),
        entityId: z.string().describe("The lead/contact/company/deal id, from the matching list_* tool or search_records"),
        partnerId: z.string().nullable().describe("Partner id (prt_…) from list_partners, or null to clear"),
      },
    },
    async (args) => jsonContent(await write.setPartnerAttribution(args)),
  );

  server.registerTool(
    "confirm_partner_percentage",
    {
      title: "Confirm partner percentage",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Set and confirm the partner's agreed percentage on a deal: 0 to the instance's pool " +
        "(partner_commission_pool_pct in list_settings: the share is carved out of it), or 0–100 " +
        "where the pool is 0. Binding once confirmed. Rejected if no partner is attributed, if the " +
        "value is above that ceiling, or if you are neither a manager nor the deal's owner.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        partnerPct: z.string().max(10).describe(`0 to the instance's pool, or to 100 without one (e.g. "5" or "5.00")`),
        extraConfirm: z
          .boolean()
          .optional()
          .describe("Required to change an already-confirmed rate on a deal that has payouts"),
      },
    },
    async (args) => jsonContent(await write.confirmPartnerPercentage(args)),
  );

  server.registerTool(
    "record_partner_payout",
    {
      title: "Record partner payout",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Record a payment to a deal's partner. A NEGATIVE amount is a " +
        "clawback, netted off their next payment. Amount is minor units (cents) as " +
        "a string; the currency is copied from the deal. Only a manager or the deal " +
        "owner may record one.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…) from list_deals; its partner is credited"),
        amountCentimes: z.string().max(20).describe('Minor units, e.g. "50000"; negative = clawback'),
        paidOn: z.string().max(20).describe("Value date, YYYY-MM-DD"),
        reference: z.string().max(200).optional(),
        notes: z.string().max(2000).optional(),
      },
    },
    async (args) => jsonContent(await write.recordPartnerPayout(args)),
  );

  server.registerTool(
    "set_referral_revenue_start",
    {
      title: "Set referral revenue start",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Set (or clear with an empty string) the date revenue was first " +
        "collected from a deal's referred client. This starts the partner's " +
        "referral-commission period, which runs for referral_period_months (list_settings); " +
        "the end date is derived. A " +
        "partner must be attributed, and only a manager or the deal owner may set it.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        date: z.string().max(20).nullable().describe('First-revenue date, YYYY-MM-DD, or ""/null to clear'),
      },
    },
    async (args) => jsonContent(await write.setReferralRevenueStart(args)),
  );
}
