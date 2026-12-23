import { ToolInputError } from "../errors";
import type { CrmReadLayer, CrmWriteLayer } from "../server";
import { CUSTOM_FIELD_FILTER, DATE_RANGE_NOTE, customFieldsInput, dateRangeInput, jsonContent } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { contactSource } from "@/db/schema";
import { CONTACT_PEOPLE } from "@/modules/contacts/repository";
import { updatableEmail } from "@/modules/contacts/validation";
import { COMPANY_SIZE_BUCKETS, DEPARTMENTS, MAIN_INDUSTRIES, SENIORITY_LEVELS } from "@/modules/integrations/lusha/prospect-filters";
import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";

export function registerContactReads(server: McpServer, crm: CrmReadLayer): void {
  server.registerTool(
    "list_contacts",
    {
      title: "List contacts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List contacts, newest first, with company name, open-deal count and ownerId " +
        "(whoever owns the relationship: their open opportunity's owner, else their open lead's; " +
        "list_users names it). " +
        "Pass companyId to get a company's contacts; hasOpenDeals to filter to active ones; " +
        "archivedOnly for the archived ones; people: \"opportunity\" for only the people on an opportunity, " +
        "as the Contacts list opens." +
        DATE_RANGE_NOTE,
      inputSchema: {
        query: z.string().optional().describe("Free-text match on name / email / phone"),
        source: z.enum(contactSource.enumValues).optional().describe("How the contact reached us"),
        language: z.string().max(40).optional().describe("Preferred language: a key of list_picklists' language list (ar, fr, en, or one a manager added)"),
        companyId: z.string().optional().describe("Only this company's contacts (cmp_…), from list_companies"),
        hasOpenDeals: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        archivedOnly: z.boolean().optional().describe("Only archived contacts"),
        people: z.enum(CONTACT_PEOPLE).optional().describe("Who: opportunity (only people on an opportunity, the Contacts list's default) or everyone (the default here, leads too)"),
        fields: CUSTOM_FIELD_FILTER(),
        ...dateRangeInput("createdAt (the default), emailUnsubscribedAt"),
        limit: z.number().int().min(1).max(100).optional().describe("Default 50"),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (args) => jsonContent(await crm.listContacts(args)),
  );

  server.registerTool(
    "search_records",
    {
      title: "Search everything",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Search people (leads and contacts), opportunities, companies, partners and " +
        "open tasks in one query; what the app's ⌘K palette searches. Every word must match some field " +
        "(\"sara acme\" finds Sara at Acme), typos are forgiven, and a bare phone number " +
        "matches however it was spaced. Use it when you have a name or fragment but not the " +
        "record type; use the list_* tools to filter or page.",
      inputSchema: {
        query: z.string().min(2).max(100).describe("Names, email, company, deal title, or a phone number"),
        limit: z.number().int().min(1).max(20).optional().describe("Per record type. Default 6"),
      },
    },
    async (args) => jsonContent(await crm.searchRecords(args)),
  );

  server.registerTool(
    "get_contact",
    {
      title: "Get contact",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch one contact with its company. Returns null if not found. refusedForClients names the clients in Cape they " +
        "asked not to be called for: Cape refuses calls for those, and anybody else may still call them.",
      inputSchema: { id: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async ({ id }) => jsonContent(await crm.getContact(id)),
  );

  server.registerTool(
    "find_contact_by_phone",
    {
      title: "Find contact by phone",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Look up who owns a phone number (normalized to E.164 first): the contact whose " +
        "mobile it is, else whose direct line, HQ line or company number it is (on a shared line, " +
        "the most plausible person). Returns that contact with matchedVia " +
        "(mobile | direct | hq | company) and standing: the record to open for them (their open " +
        "opportunity, else their lead, else the contact) with its kind, id, label, stage and owner. " +
        "Null when nobody has the number: the primitive for attributing a call.",
      inputSchema: { phone: z.string().describe("Phone number in any format") },
    },
    async ({ phone }) => jsonContent(await crm.findContactByPhone(phone)),
  );

  server.registerTool(
    "prospect_search",
    {
      title: "Search Lusha prospects",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Search Lusha's B2B database by ICP filters (job titles, seniority codes, " +
        "departments, contact locations, company industries/sizes/domains/locations). `locations` is where the " +
        "person is and `companyLocations` where the company is: for companies in a country give both, or a foreign " +
        "company's person there is found too. Returns up to 40 " +
        "candidates a page (name, title, company; no email or phone), each with a contactId and flags. " +
        "hasPhones and hasEmails say Lusha holds one. hasMobilePhone and hasWorkEmail are true only when " +
        "you searched with onlyWithMobile or onlyWithWorkEmail, false when there is no phone or email at all, and " +
        "absent when Lusha does not say which kind it holds: absent is not a no. " +
        "A value Lusha does not know matches nobody, without an error. Discovery charges a " +
        "small per-page search fee (1 credit per 25 people); revealing is the separate prospect_import step. " +
        "Pass the chosen contactIds to prospect_import to reveal + import.",
      inputSchema: {
        jobTitles: z
          .array(z.string())
          .optional()
          .describe("Finds titles containing every word of one of these; give each wording you want (CTO, Chief Technology Officer)"),
        seniority: z
          .array(z.number())
          .optional()
          .describe(`Lusha seniority codes: ${SENIORITY_LEVELS.map((s) => `${s.id} ${s.label}`).join(", ")}`),
        departments: z.array(z.string()).optional().describe(`Any of: ${DEPARTMENTS.join("; ")}`),
        locations: z.array(z.string()).optional().describe("Country names the person is in; not where the company is"),
        industries: z.array(z.string()).optional().describe(`Company main industries, any of: ${MAIN_INDUSTRIES.join("; ")}`),
        companySizes: z
          .array(z.object({ min: z.number(), max: z.number() }))
          .optional()
          .describe(
            `Headcount ranges, exactly as Lusha has them: ${COMPANY_SIZE_BUCKETS.map((b) => b.value).join(", ")}; e.g. [{min:51,max:200}]`,
          ),
        companyDomains: z.array(z.string()).optional(),
        companyLocations: z.array(z.string()).optional().describe("Country names the company is in"),
        maxPerCompany: z.number().int().min(1).max(20).optional().describe("At most this many people from one company; default no limit"),
        onlyWithMobile: z.boolean().optional().describe("Only people Lusha holds a mobile for; default false"),
        onlyWithWorkEmail: z.boolean().optional().describe("Only people Lusha holds a work email for; with onlyWithMobile, both"),
        page: z.number().int().min(0).max(1000).optional(),
      },
    },
    async (args) => jsonContent(await crm.prospectSearch(args)),
  );

  server.registerTool(
    "lusha_credit_usage",
    {
      title: "Lusha credit balance",
      // Asks Lusha, not our database.
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Report the Lusha account's credit balance: { total, used, remaining }. Read-only, " +
        "no credit cost. Check it before a big prospecting or enrichment run. When Lusha gives no balance the " +
        "answer is { ok: false, reason, detail }: not_configured, auth, rate_limited (about 5 calls a minute), or " +
        "error with the HTTP status and Lusha's own words in detail.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.lushaCreditUsage()),
  );

  server.registerTool(
    "lookup_by_linkedin",
    {
      title: "Find a contact by LinkedIn URL",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Look up a contact by their (canonical) LinkedIn profile URL; the dedup primitive " +
        "for capture: is this person already in the CRM? Returns the contact or null.",
      inputSchema: {
        url: z.string().describe("A linkedin.com/in/… profile URL"),
      },
    },
    async ({ url }) => withUntrustedNote(jsonContent(await crm.lookupByLinkedin(url))),
  );

  server.registerTool(
    "deals_for_contact",
    {
      title: "Deals for contact",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List a contact's deals, newest first. Includes the ones they were added to as an " +
        "extra person: `role` is \"primary\" when the deal is filed under them and " +
        "\"attached\" when they sit on someone else's.",
      inputSchema: {
        contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records"),
        limit: z.number().int().min(1).max(200).optional().describe("Max deals (default 50)"),
        offset: z.number().int().min(0).optional().describe("Deals to skip, for the next page"),
      },
    },
    async ({ contactId, limit, offset }) =>
      jsonContent(await crm.dealsForContact(contactId, { limit: limit ?? 50, offset })),
  );

  server.registerTool(
    "missed_callers",
    {
      title: "Missed callers",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List who has rung us and not been rung back; one row per CALLER, not per " +
        "call, so two spellings of one number are one person and the attempt " +
        "count is the signal. Most attempts first. An unanswered inbound call " +
        "from an unrecognised number writes no timeline activity (an activity " +
        "needs a contact), so this is the ONLY way to read those: every other " +
        "tool here reads activities and cannot see them. Returns callId (the " +
        "most recent attempt, which holds the recording), externalNumber, " +
        "lastCallAt, attempts, contactId/contactName when the number is known, " +
        "the open call-back taskId, and whether the number is blocklisted.",
      inputSchema: {
        periodDays: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe("Look-back window in days (default 30)"),
        limit: z.number().int().min(1).max(200).optional().describe("Max callers (default 100)"),
        offset: z.number().int().min(0).optional().describe("Callers to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listMissedCallers(args)),
  );

  server.registerTool(
    "list_deal_paper",
    {
      title: "List deal agreements: NDAs and others, sent and signed",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List which deals' NDAs and agreements were sent for signature and which came back signed: the agreements (each kind a deal's " +
        "pipeline lists, list_paper_kinds) and quote shells Fennec prepared for deals when they reached a " +
        "stage, newest first, from Fennec's own record; status (preparing, " +
        "draft, sent, completed, failed, discarded…), the Corsac document id and link, " +
        "the facts prefilled, the purpose/scope line with the verbatim quotes it was " +
        "drawn from and its version, and when it was prepared, sent and signed. " +
        "Nothing here has been sent unless a person sent it, with Send in Fennec or from inside Corsac; " +
        "Fennec records the second when Corsac's webhook says anything about the document, or at the 03:30 sync, " +
        "at Corsac's own times. Also returns " +
        "measures over the rows returned: counts by status, drafts older than " +
        "paper_stale_days (list_settings, 14 by default) never sent, how many sent subject lines were edited first, and the " +
        "median days from the stage to Send and to signature.",
      inputSchema: {
        dealId: z.string().optional().describe("One deal (dl_…), from list_deals; omit for every deal"),
        kind: z.string().max(40).optional().describe("An agreement kind's key from list_paper_kinds, or quote"),
        status: z
          .array(z.enum(["preparing", "draft", "sent", "completed", "declined", "voided", "expired", "discarded", "failed"]))
          .optional()
          .describe("Only these states"),
        limit: z.number().int().min(1).max(500).optional().describe("Max rows (default 200)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listDealPaper(args)),
  );

  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List follow-up tasks: the read path for create_task / complete_task. " +
        "Filter by status (open/done), contact, deal, owner, a due-date range, or " +
        "`overdue` for open tasks past their due time, or kind (call/email). " +
        "Returns id, title, body, kind, dueAt (ISO 8601 or null), status, contactId, " +
        "dealId, ownerId. A rebook the calendar raises for a declined or cancelled discovery " +
        "invite that has no meeting in the Meetings box is an `email` task titled " +
        "\"Rebook: …\"; choosing Rebook after a no-show or cancellation in the Meetings box " +
        "raises one titled \"Rebook the meeting\".",
      inputSchema: {
        followupsOnly:z.boolean().optional().describe("Customer follow-ups, excluding generic first-response and delivery reminders, as on the calendar"),
        status: z.enum(["open", "done"]).optional().describe("Filter by open or done"),
        kind: z.enum(["call", "email"]).optional().describe("What the task asks for"),
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        overdue: z.boolean().optional().describe("Only open tasks past their due time"),
        dueBefore: z
          .string()
          .optional()
          .describe("Tasks due at or before this. A bare date is the whole business day; no offset = business clock"),
        dueAfter: z
          .string()
          .optional()
          .describe("Tasks due at or after this. A bare date is the whole business day; no offset = business clock"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, ordered by due date"),
      },
    },
    async (args) => jsonContent(await crm.listTasks({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "get_task",
    {
      title: "Get task",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read one task as its page shows it: the task (title, body, kind, slaKind, dueAt, completedAt, " +
        "dismissedAt, escalatedAt, remindersSent), its state (open, overdue, done or dismissed), owner " +
        "and creator, the record it is for (record.type deal, lead, contact, company or partner, with id " +
        "and name), the call, logged activity or discovery meeting it came from, and its history oldest " +
        "first (created, updated with each field's from and to, completed, reopened, dismissed, restored, " +
        "escalated, rebook_sent, each with who did it when known). Null when there is no such task.",
      inputSchema: { taskId: z.string().describe("Task id (tsk_…), from list_tasks") },
    },
    async ({ taskId }) => withUntrustedNote(jsonContent(await crm.getTask(taskId))),
  );
}

export function registerContactWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "create_contact",
    {
      title: "Create contact",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Create a bare contact with no lead. Prefer create_lead for a new person: people " +
        "start as leads, and a contact without one appears in no lead queue. Rejects a " +
        "duplicate (same email/mobile, or same person at a matching company) with the " +
        "existing contact's id, unless allowDuplicate is set. Mobile (`phone`) is the " +
        "identity key; HQ/Direct are display-only.",
      inputSchema: {
        firstName: z.string().min(1).max(120).describe("Given name"),
        lastName: z.string().max(120).optional().describe("Family name"),
        email: z.string().email().max(200).optional().describe("Email address, also a dedup key"),
        phone: z.string().max(40).optional().describe("Mobile: the dedup key"),
        hqPhone: z.string().max(40).optional().describe("HQ / switchboard number (display only)"),
        directPhone: z.string().max(40).optional().describe("Direct line (display only)"),
        jobTitle: z.string().max(120).optional().describe("Job title, e.g. Operations Director"),
        linkedinUrl: z.string().max(300).optional().describe("LinkedIn profile URL"),
        companyName: z
          .string()
          .max(200)
          .optional()
          .describe("Their company's name: matched to a company already in the CRM, or a new one is made"),
        notes: z.string().max(10_000).optional().describe("Free-text notes on the contact"),
        allowDuplicate: z
          .boolean()
          .optional()
          .describe("Create even if it matches an existing person (records an override)."),
      },
    },
    async (args) => jsonContent(await write.createContact(args)),
  );

  server.registerTool(
    "update_contact",
    {
      title: "Update contact",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Patch a contact by id. Only the fields you pass are changed. `email` " +
        "must be a real address (or \"\" to clear it); same rule as create.",
      inputSchema: {
        id: z.string().describe("Contact id (cnt_…), from list_contacts or search_records"),
        firstName: z.string().max(120).optional().describe("Given name"),
        lastName: z.string().max(120).optional().describe("Family name"),
        // The schema itself, not a copy: an address that fails `normalizeEmail` drops the contact out of dedup and
        // the Gmail sync set.
        email: updatableEmail.optional().describe('Email address, or "" to clear it'),
        phone: z.string().max(40).optional().describe("Mobile, the dedup key"),
        hqPhone: z.string().max(40).optional().describe("HQ / switchboard number (display only)"),
        directPhone: z.string().max(40).optional().describe("Direct line (display only)"),
        jobTitle: z.string().max(120).optional().describe("Job title"),
        linkedinUrl: z.string().max(300).optional().describe("LinkedIn profile URL"),
        companyName: z
          .string()
          .max(200)
          .optional()
          .describe('Their company\'s name: matched to a company already in the CRM, or a new one is made; "" unlinks it'),
        location: z.string().max(200).optional().describe("Country / region"),
        preferredLanguage: z.string().max(40).optional().describe("A key of list_picklists' language list; the person's own stays even once archived"),
        notes: z.string().max(10_000).optional().describe("Free-text notes on the contact"),
        doNotCall: z
          .boolean()
          .optional()
          .describe("Hard Do-Not-Call flag: true marks the contact never-call (any dialer must refuse); false allows calls again, also on a mobile or direct line Cape reported as refused, for everybody or for one client. A flag a data provider (Lusha) raised is cleared only by somebody who can manage Fennec."),
        allowSwitchboard: z
          .literal(true)
          .optional()
          .describe("Allow calls again to this contact's switchboard (hqPhone), which Cape reported as refused, for everyone who shares it."),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updateContact(args)),
  );

  server.registerTool(
    "enrich_contact",
    {
      title: "Enrich contact from Lusha",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Fill a contact's blank fields (mobile/direct/HQ phone, email, job title, " +
        "LinkedIn, company, location) from Lusha's B2B database. Only empty fields " +
        "are written; never overwrites human-entered data. SPENDS LUSHA CREDITS " +
        "(~7 per matched contact: email 1 + phone 5 + company 1; a Data Waterfall match " +
        "8 a phone, 2 an email), so call it deliberately. Returns the fields filled, the " +
        "credits charged, a Do-Not-Call flag when Lusha marks the mobile, and `sources`: " +
        "where each phone and email came from (`via` lusha or waterfall, and the provider).",
      inputSchema: { contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.enrichContact(args)),
  );

  server.registerTool(
    "bulk_enrich_contacts",
    {
      title: "Bulk-enrich contacts from Lusha",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Queue a Lusha enrichment for each given contact. Non-blocking: the jobs run in the " +
        "background, staggered to respect the rate limit, filling blanks over the next minutes. " +
        "Idempotent per contact per day. SPENDS LUSHA CREDITS as they run (~7 per matched " +
        "contact). Returns how many were queued.",
      inputSchema: {
        contactIds: z.array(z.string()).min(1).describe("Contact ids (cnt_…) to enrich, from list_contacts"),
      },
    },
    async (args) => jsonContent(await write.bulkEnrichContacts(args)),
  );

  server.registerTool(
    "prospect_import",
    {
      title: "Import Lusha prospects as leads",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Reveal the chosen candidates from a prospect_search and import each as a " +
        "fresh, you-owned outbound lead (fill-blanks; raises Do-Not-Call when Lusha " +
        "flags the mobile). SPENDS LUSHA CREDITS per revealed contact (~7: 1 for each email and " +
        "5 for each phone found). Lusha's own data only, without Data Waterfall; lusha_person_lookup has it. " +
        "Pass the contactIds to reveal, at most 100. `customFields` gives every lead it creates the same values for the leads' own fields (a " +
        "campaign, a segment); a value that does not fit is refused before anything is revealed or charged. " +
        "`onlyIfReady` writes nothing for a person who is not ready under the workspace's prospect_ready_when " +
        "(list_settings: a mobile not flagged Do-Not-Call, a work email, either, or both): the reveal is still paid, and that person comes back in `results` " +
        "with `created: false`, the reason, the phone types found and whether an email exists. " +
        "A person who already has a lead here, at any stage, is not imported again: their row comes back " +
        "`created: false`, reason `already_a_lead`, with their `leadId`, and that lead is left as it is. " +
        "The reveal is still paid, so check search_records for a candidate you may already hold before revealing. " +
        "Reason `no_data` with a `detail` is Lusha's own refusal: NOT_FOUND, COMPLIANCE_RESTRICTED, or ENRICH_FAILED (worth another try). " +
        "Returns the created leads, how many were skipped/errored/held, one `results` row per revealed " +
        "candidate, and the credits charged.",
      inputSchema: {
        requestId: z.string().optional().describe("Not needed any more: contactIds are enough. Accepted and ignored"),
        contactIds: z.array(z.string()).min(1).describe("Candidate contactIds from a prospect_search to reveal + import"),
        customFields: customFieldsInput(),
        onlyIfReady: z
          .boolean()
          .optional()
          .describe("Create a lead only for a person who is ready under prospect_ready_when; default false"),
      },
    },
    async (args) => jsonContent(await write.importProspects(args)),
  );

  server.registerTool(
    "lusha_person_lookup",
    {
      title: "Look up one person in Lusha",
      // A write tool: it spends credits, and with importIfReady it creates a lead.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Reveal one named person from Lusha (by LinkedIn URL, email, or full name with the company name " +
        "or domain) and return what came back WITHOUT writing anything to the CRM: phones (number, type, " +
        "Do-Not-Call) and emails, each with `via` lusha or waterfall and its provider, a `readiness` verdict " +
        "under the workspace's prospect_ready_when (ready, or no_mobile / no_email / dnc_flagged / no_mobile_or_email), and the credits charged. SPENDS LUSHA CREDITS on a " +
        "match (~6: phone 5 + email 1; a Data Waterfall match 8 a phone, 2 an email). For a named decider " +
        "you found yourself who is not in prospect_search. `importIfReady` also creates the contact and a " +
        "you-owned outbound lead in the same call, only when the person is ready; otherwise nothing is written.",
      inputSchema: {
        name: z.string().max(200).optional().describe("Full name, when first and last are not given apart"),
        firstName: z.string().max(100).optional(),
        lastName: z.string().max(100).optional(),
        companyName: z.string().max(200).optional(),
        companyDomain: z.string().max(200).optional().describe("The company's domain or website"),
        jobTitle: z.string().max(120).optional().describe("Used for the lead when Lusha returns no title"),
        linkedinUrl: z.string().max(300).optional(),
        email: z.string().max(320).optional(),
        importIfReady: z
          .boolean()
          .optional()
          .describe("Create the contact and lead when the person is ready under prospect_ready_when; default false"),
      },
    },
    async (args) => jsonContent(await write.lushaPersonLookup(args)),
  );

  server.registerTool(
    "capture_from_linkedin",
    {
      title: "Capture a LinkedIn profile as a lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Create a fresh, you-owned outbound lead from a LinkedIn profile URL (+ optional " +
        "name) and, where contact enrichment is configured, enrich it by that URL (fills " +
        "email/phone/title/company/location and raises Do-Not-Call). That SPENDS ENRICHMENT " +
        "CREDITS (~7 on a match). A miss still leaves a named lead carrying the URL. Returns " +
        "the new lead id and what was filled. Already known " +
        "(matched on the LinkedIn URL)? No duplicate and no credit; blank fields are filled from " +
        "the scrape instead, and `conflicted` names any email/phone NOT saved because another " +
        "contact already holds it.",
      inputSchema: {
        photoUrl: z.string().max(4096).optional().describe("Profile photo URL from the captured LinkedIn page or matched provider result; cached locally if the contact has no photo"),
        photoSource: z.enum(["linkedin", "apollo"]).optional(),
        url: z.string().url().describe("A linkedin.com/in/… profile URL"),
        name: z.string().optional().describe("Display name if known (else derived on enrich)"),
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        jobTitle: z.string().optional().describe("Scraped job title (pre-fills the lead)"),
        company: z.string().optional().describe("Scraped current company"),
        location: z.string().optional().describe("Scraped location / region"),
        headline: z.string().optional(),
        about: z.string().optional().describe("Scraped About summary → the contact's notes"),
        email: z.string().optional().describe("Scraped email (from the Contact info panel)"),
        phone: z.string().optional().describe("Scraped phone (from the Contact info panel)"),
        website: z.string().optional().describe("Scraped personal website → the contact's notes"),
        directPhone: z.string().optional().describe("Typed direct-dial phone (from a data provider)"),
        hqPhone: z.string().optional().describe("Typed HQ/switchboard phone (from a data provider)"),
        doNotCall: z.boolean().optional().describe("Raise the hard Do-Not-Call flag on the person (set-only)"),
        providers: z
          .array(z.string())
          .optional()
          .describe(
            'Provider ids already consulted client-side (e.g. ["lusha","apollo"]): ' +
              'including "lusha" skips the server-side enrich so nothing is charged twice',
          ),
      },
    },
    async (args) => jsonContent(await write.captureFromLinkedin(args)),
  );

  server.registerTool(
    "capture_company_from_linkedin",
    {
      title: "Capture a LinkedIn company page as a Company",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Create (or fill in) a CRM Company from a linkedin.com/company/… page and, where contact " +
        "enrichment is configured, enrich it by its website domain. Dedups on the canonical " +
        "LinkedIn URL, then on the " +
        "normalized company name: an already-known account is filled in (blanks only), never " +
        "duplicated, and no credits are spent. A new company SPENDS ENRICHMENT CREDITS (~1-2 on a " +
        "match). Returns the company id and what was filled.",
      inputSchema: {
        url: z.string().url().describe("A linkedin.com/company/… page URL"),
        name: z.string().optional().describe("Company name as shown on the page (required to create)"),
        industry: z.string().optional().describe("Scraped industry → the company's vertical"),
        location: z.string().optional().describe("Scraped HQ location"),
        size: z.string().optional().describe('LinkedIn size label, e.g. "501-1K employees": mapped to our size band'),
        website: z.string().optional().describe("Scraped website (also the enrichment key)"),
        tagline: z.string().optional(),
        about: z.string().optional().describe("Scraped overview → the company's notes"),
        providers: z
          .array(z.string())
          .optional()
          .describe(
            'Provider ids already consulted client-side; including "lusha" skips the ' +
              "server-side enrich so nothing is charged twice",
          ),
      },
    },
    async (args) => jsonContent(await write.captureCompanyFromLinkedin(args)),
  );

  server.registerTool(
    "enrich_company",
    {
      title: "Enrich company from Lusha",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Fill a company's blank fields (website, phone, LinkedIn, industry, size, location) from " +
        "Lusha by its website domain or name. Only empty fields are written; never overwrites " +
        "human-entered data. SPENDS LUSHA CREDITS (~1-2 per match). Returns the fields filled + credits.",
      inputSchema: { companyId: z.string().describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async (args) => jsonContent(await write.enrichCompany(args)),
  );

  server.registerTool(
    "refresh_company_brand_kit",
    {
      title: "Refresh a company's brand kit",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Re-scrape the company's website into its brand kit (logo, palette, fonts; see " +
        "get_company_brand_kit). Free: our own HTTP fetch, no vendor credits. A company with no " +
        "website is first given its people's work email domain when company_website_from_email " +
        "is on (list_settings) and that domain answers; the result then carries websiteFromPeople. " +
        "kit.logo.mark is the checked square logo the CRM shows (null: nothing usable, so initials); " +
        "kit.logo.hotlink is a logo service's display-only link, set only when this instance added " +
        "that service's key. Returns the fresh kit. Set includeContactPhotos to queue missing contact portraits from public team pages, retaining sources and preserving existing photos. Returns contactPhotos.queued; the background worker performs the photo lookup.",
      inputSchema: { includeContactPhotos: z.boolean().optional().describe("Also look for missing contact portraits on the company website"), companyId: z.string().describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async (args) => jsonContent(await write.refreshCompanyBrandKit(args)),
  );

  server.registerTool(
    "get_support_conversations",
    {
      title: "Get support conversations in Culpeo",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the open and recent support conversations one contact, or one company's people, have in Culpeo, the " +
        "suite's support app, found by the email addresses Fennec holds for them: each conversation's subject, status " +
        "(open, waiting or resolved), inbox, who has it (assignee, or agent true while Culpeo's agent is answering), " +
        "last activity and link, open ones first, at most 10, with `open` counting every one not resolved and `more` " +
        "those left out. Only what you may open in Culpeo yourself, and never a message. `state` is off (Culpeo is not " +
        "linked), silent (it did not answer) or answered. `emailVerified` false means the address is the visitor's own word. The same card is on the " +
        "contact's and the company's page. Give contactId or companyId, one of the two.",
      inputSchema: {
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
      },
    },
    async (args) => withUntrustedNote(jsonContent(await write.getSupportConversations(args))),
  );

  server.registerTool(
    "get_marketing",
    {
      title: "Get a person's, deal's or company's marketing in Swift",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read one contact, deal or company as Swift, the marketing app, holds it now. Send exactly one id. A contact: whether " +
        "marketing mail may go to them (doNotMail), their topics, segments, last emails, journeys and outreach, and in `add` the live " +
        "sequences they can be added to (the ids add_contact_to_sequence takes) or why you can add nobody. A deal or company: " +
        "`source`, the touch that brought it (null when none was seen), `touches`, the latest of its people with touchCount in all, " +
        "and `outreach`, its people's sequences and whether each is still going (`live`). Every line has its link in Swift. `state` is " +
        "off (Swift is not linked), silent (it did not answer) or answered; `known` false means Swift has not read it. No amount of money is here.",
      inputSchema: {
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
      },
    },
    async ({ contactId, dealId, companyId }) => {
      if (contactId && (dealId || companyId)) throw new ToolInputError("Send one id: contactId, dealId or companyId.");
      return jsonContent(contactId ? await write.getContactMarketing({ contactId }) : await write.getRecordMarketing({ dealId, companyId }));
    },
  );

  server.registerTool(
    "stop_outreach",
    {
      title: "Stop a person's, deal's or company's outreach in Swift",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Turn off, at once, every outreach sequence in Swift for one contact, for everyone on one deal, or for the people of one " +
        "company that get_marketing shows as still going. Send exactly one id. Nothing more is sent to them from a sequence; the " +
        "marketing topics they subscribed to are not changed.",
      inputSchema: {
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
      },
    },
    async ({ contactId, dealId, companyId }) => {
      if (contactId && (dealId || companyId)) throw new ToolInputError("Send one id: contactId, dealId or companyId.");
      return jsonContent(contactId ? await write.stopContactOutreach({ contactId }) : await write.stopRecordOutreach({ dealId, companyId }));
    },
  );

  server.registerTool(
    "add_contact_to_sequence",
    {
      title: "Add a contact to a Swift sequence",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Ask Swift to add one contact to one of its live outreach sequences, which email them. While Swift's hold is " +
        "on, `outcome` is waiting: nothing is sent until a person lets them in at `url`. Refused, in words, for " +
        "someone Swift's rules leave out. Take sequenceId from get_marketing.",
      inputSchema: {
        contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records"),
        sequenceId: z.string().max(120).describe("Swift's sequence id, from get_marketing's add.sequences"),
        reason: z.string().max(500).optional().describe("Why now, in plain words. Needed for someone written to cold; their first email may use it"),
        requestId: z.string().min(1).max(100).optional().describe("Any id from you for this request; a repeat with the same one adds nobody twice"),
      },
    },
    async (args) => jsonContent(await write.addContactToSequence(args)),
  );

  server.registerTool(
    "get_client_shelf",
    {
      title: "Get what Vulpes holds for a client or a deal",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read what Vulpes Library holds for one company, or for one deal and its company, as you may read it there: the " +
        "client's space (its link, whether you may edit it, how many pages it has and the 8 last changed) and, for a " +
        "deal, its rooms with their state (draft, published or closed), how many people were invited, and link. `state` " +
        "is off (Vulpes is not connected, or Fennec signs people in by password alone), silent (it did not answer), " +
        "none (you have no place there) or found. The Documents and Rooms cards show the same.",
      inputSchema: {
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals; its company is read too"),
      },
    },
    async (args) => withUntrustedNote(jsonContent(await write.getClientShelf(args))),
  );

  server.registerTool(
    "get_booking_link",
    {
      title: "Get your booking link for a customer",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get your own Arctic booking links to offer the customer on a lead, contact or opportunity, as Offer a meeting " +
        "on the page does. Each link is made for that customer: they pick a time and type nothing, and the meeting is on " +
        "the record's timeline from then on, moved or cancelled as it is. `state` is ready (send one of links), none (you " +
        "have no link: make one at arcticUrl), calendar (your calendar is not connected for booking: arcticUrl), server " +
        "(nobody can book on this server) or silent (Arctic did not answer). Null when Arctic is not connected or the " +
        "record does not exist. Sends nothing.",
      inputSchema: {
        kind: z.enum(["lead", "deal", "contact"]).describe("What the id names"),
        id: z.string().min(1).max(120).describe("Lead, opportunity or contact id"),
      },
    },
    async (args) => jsonContent(await write.getBookingLink(args)),
  );

  server.registerTool(
    "get_company_work",
    {
      title: "Get a company's open work in Sechura",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the open work Sechura, the suite's work boards, holds for one company's client account, as you may " +
        "read it there: each open record's title, board, stage, who has it, due date (YYYY-MM-DD) and link, soonest " +
        "due first, with `more` counting those past the first 20. `state` is off (Sechura is not linked, or Fennec " +
        "signs people in by password alone), silent (it did not answer), none (the company is no client there, or " +
        "you have no place there) or linked. With `dealId`, also " +
        "`madeFromDeal`: the project Sechura made when that deal was won, or null; its `hidden` counts records you " +
        "may not open there. The same card is on the company's page and its deals' pages.",
      inputSchema: {
        companyId: z.string().describe("Company id (cmp_…), from list_companies or search_records"),
        dealId: z.string().optional().describe("One of its deals (deal_…): also answer what was made from it"),
      },
    },
    async (args) => withUntrustedNote(jsonContent(await write.getCompanyWork(args))),
  );

}
