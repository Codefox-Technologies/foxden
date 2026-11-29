import type { CrmWriteLayer } from "../server";
import { CALL_OUTCOME_KEY, customFieldsInput, jsonContent } from "../tool-kit";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Go-live entity edits and location (all-user, attributed to the caller). */
export function registerEntityEditWrites(server: McpServer, write: CrmWriteLayer, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "update_company",
    {
      title: "Update company",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Patch a company by id; name, website, phone, notes, LinkedIn, vertical, size band, " +
        "region or account owner. Only the fields you pass change; the size band is checked " +
        "against the same list as the company page.",
      inputSchema: {
        id: z.string().describe("Company id (cmp_…), from list_companies or search_records"),
        name: z.string().max(200).optional().describe("The company's name"),
        website: z.string().max(500).optional().describe("Its website, e.g. https://example.com"),
        phone: z.string().max(40).optional().describe("Its main phone number"),
        notes: z.string().max(10_000).optional().describe("Free-text notes on the company"),
        linkedinUrl: z.string().max(300).optional().describe("Its LinkedIn company page URL"),
        vertical: z.string().max(120).optional().describe("Industry vertical"),
        companySize: z.string().max(40).optional().describe("Company size band, one of list_settings' company_sizes"),
        location: z.string().max(120).optional().describe("Country / region"),
        accountOwnerId: z.string().max(64).optional().describe("Account owner's user id (usr_…), from list_users"),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updateCompany(args)),
  );

  server.registerTool(
    "create_company",
    {
      title: "Create company",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Create a company, as the Companies page's New button does, or return the existing " +
        "one when a company with a matching name is already in the CRM (names are compared " +
        "normalized, so \"Acme Ltd.\" finds \"ACME\"), so it never makes a duplicate. With a " +
        "website, the brand kit is scraped in the background unless this workspace's " +
        "brand_kit_auto_scrape setting is off (list_settings); refresh_company_brand_kit reads it " +
        "on demand either way. The other fields fill a found company's blanks only; a field a manager made " +
        "required (list_fields `required`) must be held or sent, or nothing is created and the refusal names it. " +
        "Change the rest with update_company.",
      inputSchema: {
        name: z.string().trim().min(1).max(200).describe("The company's name"),
        website: z.string().trim().max(500).optional().describe("Its website, e.g. https://acme.com"),
        phone: z.string().max(40).optional().describe("Its main phone number"),
        linkedinUrl: z.string().max(300).optional().describe("Its LinkedIn company page URL"),
        vertical: z.string().max(120).optional().describe("Industry vertical"),
        companySize: z.string().max(40).optional().describe("Company size band, one of list_settings' company_sizes"),
        location: z.string().max(120).optional().describe("Country / region"),
        accountOwnerId: z.string().max(64).optional().describe("Account owner's user id (usr_…), from list_users"),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.createCompany(args)),
  );

  // A person's fields, on update_lead only to be refused (runtime.ts): the SDK
  // drops a parameter a tool does not take, so a person's email sent beside a
  // location was thrown away under {ok:true}. One schema each, since a shared
  // instance can be written out as a $ref to the first.
  const refusedPersonField = () =>
    z
      .string()
      .optional()
      .describe("Refused, and nothing is saved: a person's details are update_contact's, on the lead's contactId");
  server.registerTool(
    "update_lead",
    {
      title: "Update lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Patch a lead's editable fields by id; its location / region, the " +
        "lead-qualification fields (lead source, vertical, company size) and its own fields (customFields). Only fields " +
        "you pass change. A person's name, email and phone numbers are update_contact's, " +
        "on the lead's contactId (get_lead returns it): sent here, the call is refused and nothing is saved.",
      inputSchema: {
        id: z.string().describe("Lead id (lead_…), from list_leads"),
        location: z.string().max(200).optional().describe("Country / region"),
        leadSource: z
          .string()
          .max(120)
          .optional()
          .describe(
            "Lead source, e.g. referral: one of list_settings' lead_sources once the workspace has saved " +
              "that list (anything else is refused; the lead's current one is always accepted)",
          ),
        vertical: z.string().max(120).optional().describe("Industry vertical"),
        companySize: z.string().max(60).optional().describe("Company size band"),
        name: refusedPersonField(),
        email: refusedPersonField(),
        phone: refusedPersonField(),
        hqPhone: refusedPersonField(),
        directPhone: refusedPersonField(),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updateLead(args)),
  );

  server.registerTool(
    "update_deal",
    {
      title: "Update deal",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Patch an Opportunity (deal) by id; title, value, currency, owner, expected " +
        "close, location, company, and agreed start. Only fields you pass change. " +
        "Set company and owner before the Pulse handoff stage. A win needs an owner and " +
        "a company, plus agreedStartAt (required when the Pulse handoff is configured), " +
        "and a won deal cannot have a required one cleared.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        title: z.string().max(300).optional(),
        value: z.string().max(30).optional().describe('Amount like "12 500.50"'),
        currency: z.string().max(3).optional().describe("Currency code; omit for the workspace default (Settings -> Currencies)"),
        ownerId: z.string().nullable().optional().describe("User id (usr_…), from list_users"),
        expectedClose: z.string().nullable().optional().describe("YYYY-MM-DD or null"),
        location: z.string().max(120).nullable().optional().describe("Country / region"),
        companyId: z.string().nullable().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        agreedStartAt: z.string().datetime().nullable().optional().describe("ISO timestamp or null"),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updateDeal(args)),
  );

  server.registerTool(
    "add_deal_contact",
    {
      title: "Add a person to an opportunity",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Put another person on an existing opportunity instead of converting them " +
        "into a second one. Name EITHER leadId or contactId. A lead is converted " +
        "onto this deal: it leaves the open-leads queue, its history moves to the " +
        "deal, its referring partner is credited on the deal (or the deal is " +
        "flagged when it already credits a different one), and the pipeline still " +
        "counts one opportunity. Idempotent: adding someone already on the deal " +
        "returns added=false.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        leadId: z.string().optional().describe("The lead to attach (lead_…), from list_leads. Exclusive with contactId."),
        contactId: z
          .string()
          .optional()
          .describe("A contact with no lead of their own (cnt_…), from list_contacts. Exclusive with leadId."),
      },
    },
    async (args) => jsonContent(await write.addDealContact(args)),
  );

  server.registerTool(
    "remove_deal_contact",
    {
      title: "Take a person off an opportunity",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Detach a person added with add_deal_contact, and put their lead back to the " +
        "status it had before it was attached. Never touches the opportunity's main " +
        "contact.",
      inputSchema: { dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"), contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.removeDealContact(args)),
  );

  server.registerTool(
    "create_site",
    {
      title: "Add a site to a company",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Add a place a company operates from; a branch, depot or office. The name is " +
        "unique per company, so re-running this with a name that already exists is " +
        "refused rather than making a second branch by the same name.",
      inputSchema: {
        companyId: z.string().describe("Company id (cmp_…), from list_companies or search_records"),
        name: z.string().describe('What the site is called, e.g. "Cape Town"'),
        address: z.string().optional().describe("Street address"),
        location: z.string().optional().describe("Free-text region, same vocabulary as elsewhere"),
      },
    },
    async (args) => jsonContent(await write.createSite(args)),
  );

  server.registerTool(
    "update_site",
    {
      title: "Update a site",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a site's name, address or region. Omitted fields are left alone. The " +
        "company a site belongs to cannot be changed; delete it and add it to the other.",
      inputSchema: {
        siteId: z.string().describe("Site id (ste_…), from list_sites"),
        name: z.string().optional(),
        address: z.string().optional(),
        location: z.string().optional(),
      },
    },
    async (args) => jsonContent(await write.updateSite(args)),
  );

  server.registerTool(
    "delete_site",
    {
      title: "Delete a site",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove a site. Everyone attached to it stays a contact; only the membership " +
        "goes. Returns deleted=false if the site was already gone.",
      inputSchema: { siteId: z.string().describe("Site id (ste_…), from list_sites") },
    },
    async (args) => jsonContent(await write.deleteSite(args)),
  );

  server.registerTool(
    "add_site_contact",
    {
      title: "Put a person at a site",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Attach a contact to one of their company's sites. A contact can be on several " +
        "sites. The contact must already belong to that company; someone filed under a " +
        "different one is refused rather than silently re-homed. Idempotent: attaching " +
        "twice returns added=false.",
      inputSchema: { siteId: z.string().describe("Site id (ste_…), from list_sites"), contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.addSiteContact(args)),
  );

  server.registerTool(
    "remove_site_contact",
    {
      title: "Take a person off a site",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Detach a contact from a site. The contact and their other sites are untouched.",
      inputSchema: { siteId: z.string().describe("Site id (ste_…), from list_sites"), contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.removeSiteContact(args)),
  );

  server.registerTool(
    "create_quote",
    {
      title: "Start a quote on an opportunity",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Open a new quote. It takes the next number as the team's quote_numbering says: " +
        "per opportunity (quote 1, then quote 2) or across the instance, with its prefix; " +
        "the earlier ones stay. Give a priceListId and the quote takes that list's " +
        "currency and can pull lines and bundles from it; without one every line has to " +
        "be typed, and the quote takes the opportunity's currency. The tax rate is " +
        "stamped from the `quote_tax_pct` setting unless you give one.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        priceListId: z
          .string()
          .optional()
          .describe(
            `Price list to build from (pls_…)${
              hidden.has("list_price_lists")
                ? ". The product catalogue is switched off on this instance, so there is none to give"
                : ", from list_price_lists"
            }`,
          ),
        name: z.string().optional().describe('Defaults to "Quote N"'),
        quoteDate: z.string().optional().describe("The quote's date, YYYY-MM-DD"),
        status: z
          .string()
          .optional()
          .describe("draft | sent | accepted | rejected (draft when omitted; only a draft can be deleted)"),
        notes: z.string().optional(),
        discountPct: z.string().optional().describe('Overall discount, e.g. "5" or "12.5"'),
        taxPct: z
          .string()
          .optional()
          .describe('Tax rate for this quote, e.g. "15". Defaults to the instance setting'),
      },
    },
    async (args) => jsonContent(await write.createQuote(args)),
  );

  server.registerTool(
    "add_quote_line",
    {
      title: "Add a line to a quote",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Add a line, from the catalogue or typed free. With a productId the description, " +
        "unit and price are copied off the quote's price list as it stands now; a copy, " +
        "so a later price rise cannot reach back into a quote already sent. Without one, " +
        "give a description and a unitPrice. A catalogue product the quote's list has no " +
        "price for is refused unless you type a unitPrice on the line. A line is taxed at " +
        "the quote's rate unless it carries its own taxPct.",
      inputSchema: {
        quoteId: z.string().describe("Quote id (qte_…), from list_quotes"),
        productId: z
          .string()
          .optional()
          .describe(
            `Product id (prd_…)${
              hidden.has("list_products")
                ? ". The product catalogue is switched off on this instance: type the line instead"
                : ", from list_products"
            }`,
          ),
        description: z.string().optional().describe("Required for a free-typed line"),
        unit: z.string().optional(),
        quantity: z.string().optional().describe('Defaults to "1"; fractional allowed'),
        unitPrice: z.string().optional().describe('Amount, e.g. "1250.00"'),
        discountPct: z.string().optional().describe("This line's own discount"),
        taxPct: z.string().optional().describe('This line\'s own tax rate, e.g. "5". Omitted or "": the quote\'s rate'),
      },
    },
    async (args) => jsonContent(await write.addQuoteLine(args)),
  );

  server.registerTool(
    "add_bundle_to_quote",
    {
      title: "Expand a bundle onto a quote",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Copy every product in a bundle onto the quote as ordinary lines, priced against " +
        "the quote's price list. Returns how many lines were added and how many of them " +
        "the list had no price for; those land at zero and stay visible rather than " +
        "being skipped. Refused if the quote was not built from a price list.",
      inputSchema: { quoteId: z.string().describe("Quote id (qte_…), from list_quotes"), bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles") },
    },
    async (args) => jsonContent(await write.addBundleToQuote(args)),
  );

  server.registerTool(
    "update_quote",
    {
      title: "Update a quote",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a quote's name, date, status, notes, overall discount or tax rate. " +
        "Omitted fields are left alone. Changing the discount recomputes what the quote " +
        "comes to. A quote's currency and price list cannot be changed; start another " +
        "quote.",
      inputSchema: {
        quoteId: z.string().describe("Quote id (qte_…), from list_quotes"),
        name: z.string().optional(),
        quoteDate: z.string().optional().describe('The quote\'s date, YYYY-MM-DD, or "" to clear it'),
        status: z.string().optional().describe("draft | sent | accepted | rejected"),
        notes: z.string().optional(),
        discountPct: z.string().optional().describe('Overall discount, e.g. "5" or "12.5"'),
        taxPct: z.string().optional().describe('Tax rate for this quote, e.g. "15"'),
      },
    },
    async (args) => jsonContent(await write.updateQuote(args)),
  );

  server.registerTool(
    "update_quote_line",
    {
      title: "Update a quote line",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change one line's description, unit, quantity, price, its own discount or its own " +
        "tax rate (taxPct \"\" puts it back on the quote's rate). Omitted fields are left " +
        "alone, and the quote's total is recomputed.",
      inputSchema: {
        lineId: z.string().describe("Quote line id (qln_…), from get_quote"),
        description: z.string().optional(),
        unit: z.string().optional(),
        quantity: z.string().optional(),
        unitPrice: z.string().optional(),
        discountPct: z.string().optional(),
        taxPct: z.string().optional().describe('This line\'s own tax rate, e.g. "5", or "" for the quote\'s rate'),
      },
    },
    async (args) => jsonContent(await write.updateQuoteLine(args)),
  );

  server.registerTool(
    "remove_quote_line",
    {
      title: "Remove a quote line",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Take one line off a quote and recompute the total. Returns removed=false if the " +
        "line was already gone.",
      inputSchema: { lineId: z.string().describe("Quote line id (qln_…), from get_quote") },
    },
    async (args) => jsonContent(await write.removeQuoteLine(args)),
  );

  server.registerTool(
    "delete_quote",
    {
      title: "Remove a quote from an opportunity",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Take a quote off an opportunity for good, with its lines. Only a quote still in " +
        "draft can go: quote numbers are a per-opportunity high-water mark, so removing " +
        "one that has been sent would hand its number to the next quote, and it is " +
        "already counted in Proposals Sent. Set status=rejected on those instead. Also " +
        "removes an uploaded proposal document (one with no quoteNo), whatever its " +
        "status: that is the only correction those have. Returns removed=false if the " +
        "id was already gone.",
      inputSchema: { quoteId: z.string().describe("A built quote, or an uploaded proposal document (qte_…), from list_quotes") },
    },
    async (args) => jsonContent(await write.deleteQuote(args)),
  );

  server.registerTool(
    "update_call",
    {
      title: "Update call",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Edit a logged call's outcome and/or notes by id. Recomputes 'connected' " +
        "from the outcome and mirrors notes onto the timeline. A corrected outcome can " +
        "move the person's lead forward, as the call would have when logged " +
        "(to the attempted stage, or the reached one for a connected call), and is the person's word " +
        "whatever the talk time: an outcome that is not a conversation moves the lead back from the reached " +
        "stage when this call's pickup moved it there and nothing else is a conversation. Any user may edit " +
        "any call (shared team call log).",
      inputSchema: {
        callId: z.string().describe("Call id (call_…), from list_recent_calls, missed_callers or a timeline row's callId"),
        outcome: z
          .union([CALL_OUTCOME_KEY(), z.literal("")])
          .optional()
          .describe('New call outcome; "" leaves it as it is'),
        notes: z.string().max(20_000).nullable().optional(),
      },
    },
    async (args) => jsonContent(await write.updateCall(args)),
  );

  server.registerTool(
    "delete_call",
    {
      title: "Delete call",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete a logged call and its mirrored timeline entry by id. Any user may " +
        "delete any call (shared team call log). Report counts for other calls are " +
        "unaffected. Returns { ok }: false if no call had that id.",
      inputSchema: { callId: z.string().describe("Call id (call_…), from list_recent_calls, missed_callers or a timeline row's callId") },
    },
    async (args) => jsonContent(await write.deleteCall(args)),
  );

  server.registerTool(
    "update_activity",
    {
      title: "Update timeline entry",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Edit the body of a note / meeting / call timeline entry by id. System " +
        "events are immutable. Any user may edit any entry (shared timeline).",
      inputSchema: {
        activityId: z.string().describe("Timeline entry id (act_…), from timeline"),
        body: z.string().min(1).max(20_000),
      },
    },
    async (args) => jsonContent(await write.updateActivity(args)),
  );

  server.registerTool(
    "delete_activity",
    {
      title: "Delete timeline entry",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete a note / meeting / call timeline entry by id. System events are " +
        "immutable. Any user may delete any entry (shared timeline).",
      inputSchema: { activityId: z.string().describe("Timeline entry id (act_…), from timeline") },
    },
    async (args) => jsonContent(await write.deleteActivity(args)),
  );

  server.registerTool(
    "delete_meeting",
    {
      title: "Delete meeting",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete an Arctic meeting's timeline entries by its meeting id (all matched " +
        "contacts). The raw ingest row behind list_meetings is preserved as an " +
        "immutable audit record. Any user may delete any meeting. Returns the count " +
        "of timeline entries removed.",
      inputSchema: { meetingId: z.string().describe("Arctic meeting id, from list_meetings") },
    },
    async (args) => jsonContent(await write.deleteMeeting(args)),
  );

  server.registerTool(
    "recompute_deal_prediction",
    {
      title: "Recompute deal prediction",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Queue a fresh model prediction for an opportunity. Async: " +
        "the worker generates and appends it; read the result via get_deal_prediction. " +
        "A no-op if no model is configured (describe_instance: llm_gateway) or the deal isn't open, or while the " +
        "insights module is off (DISABLED_MODULES).",
      inputSchema: { dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records") },
    },
    async (args) => jsonContent(await write.recomputeDealPrediction(args)),
  );
}
