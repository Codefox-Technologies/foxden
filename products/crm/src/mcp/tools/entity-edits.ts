import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import { CALL_OUTCOME_KEY, customFieldsInput, jsonContent, needed } from "../tool-kit";
import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";

/** All-user, attributed to the caller. */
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
        "region or account owner. addOtherNames and removeOtherNames are the company page's Other names, which " +
        "duplicate detection reads (\"Big Blue\" for IBM); managers only. Only the fields you pass change; the size band is checked " +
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
        addOtherNames: z.array(z.string().min(1).max(200)).max(20).optional().describe("Names it also goes by; one already there is left as it is"),
        removeOtherNames: z.array(z.string().min(1).max(200)).max(20).optional().describe("Other names to take off, as list_companies' aliases gives them"),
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
        "brand_kit_auto_scrape setting is off (list_settings); refresh_company_brand_kit reads it again. The other fields fill a found company's blanks only; a field a manager made " +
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

  // On update_lead only to be refused: a dropped parameter would be thrown away under {ok:true}. One schema
  // each, since a shared instance can be written out as a $ref to the first.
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
        renewsOn: z.string().date().nullable().optional().describe("When a won opportunity comes up for renewal, YYYY-MM-DD, or null"),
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
    "save_site",
    {
      title: "Add or change a company's site",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Add a place a company operates from, a branch, depot or office (companyId and name, unique per company), or change " +
        "one by siteId: only what you send changes. The company a site belongs to cannot be changed.",
      inputSchema: {
        siteId: z.string().optional().describe("Site id (ste_…), from list_sites; leave out to add one"),
        companyId: z.string().optional().describe("A new site's company id (cmp_…), from list_companies or search_records"),
        name: z.string().optional().describe('What the site is called, e.g. "Cape Town"'),
        address: z.string().optional().describe("Street address"),
        location: z.string().optional().describe("Free-text region, same vocabulary as elsewhere"),
      },
    },
    async (args) => {
      const { siteId, companyId, ...rest } = args;
      if (siteId) return jsonContent(await write.updateSite({ siteId, ...rest }));
      return jsonContent(await write.createSite({ ...rest, companyId: needed(companyId, "companyId"), name: needed(rest.name, "name") }));
    },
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
    "save_quote",
    {
      title: "Start or change a quote",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Open a new quote on an opportunity (dealId) or change one (quoteId): only what you send changes. A new one takes the " +
        "next number as the team's quote_numbering says, and the earlier ones stay. Give a priceListId and it takes that list's " +
        "currency and can pull lines and bundles from it; without one every line has to be typed, in the opportunity's currency. " +
        "Its tax rate is the quote_tax_pct setting unless you give one. A quote's currency and price list cannot be changed: start another.",
      inputSchema: {
        quoteId: z.string().optional().describe("Quote id (qte_…), from list_quotes; leave out to start one"),
        dealId: z.string().optional().describe("A new quote's deal id (dl_…), from list_deals or search_records"),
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
        quoteDate: z.string().optional().describe('YYYY-MM-DD, or "" to clear it'),
        status: z.string().optional().describe("draft | sent | accepted | rejected (draft when omitted; only a draft can be deleted)"),
        notes: z.string().optional(),
        discountPct: z.string().optional().describe('Overall discount, e.g. "5" or "12.5"'),
        taxPct: z.string().optional().describe('Tax rate for this quote, e.g. "15"'),
      },
    },
    async (args) => {
      const { quoteId, dealId, priceListId, ...rest } = args;
      if (!quoteId) return jsonContent(await write.createQuote({ ...rest, priceListId, dealId: needed(dealId, "dealId") }));
      if (priceListId) throw new ToolInputError("A quote's price list cannot be changed. Start another quote.");
      return jsonContent(await write.updateQuote({ quoteId, ...rest }));
    },
  );

  server.registerTool(
    "send_quote",
    {
      title: "Send a quote to the customer",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        "Mail a quote to a person on its opportunity, as Send to the customer on the deal page does: your message, then the " +
        "quote's lines, total and terms, with the PDF attached where this server prints them. Answers come to you. The quote is " +
        "marked sent, the opportunity's Quote sent step is proved and the mail is on its timeline. Only somebody on the " +
        "opportunity with an email address can be sent it, and a quote already accepted or rejected cannot. Each call sends a " +
        "mail. With `toSign` the quote goes to be signed in Corsac instead, and is marked accepted when they sign: refused where " +
        "this server cannot, or while it is already out. `otherValue` in the answer means the quote's total before tax and the opportunity's value differ: ask the " +
        "person which is right, and change the value with update_deal only if they say so.",
      inputSchema: {
        quoteId: z.string().describe("Quote id (qte_…), from list_quotes"),
        contactId: z.string().describe("Who gets it (cnt_…), one of the opportunity's people: the person who approves it reads their name"),
        message: z.string().max(5000).optional().describe("The words above the quote; a short standard note when left out"),
        toSign: z.boolean().optional().describe("Send it to be signed, not only to read"),
      },
    },
    async (args) => jsonContent(await write.sendQuote(args)),
  );

  server.registerTool(
    "save_quote_line",
    {
      title: "Add or change a quote line",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Add a line to a quote (quoteId), or change one (lineId): only what you send changes and the total is recomputed. " +
        "With a productId the description, unit and price are copied off the quote's price list as it stands now, so a later " +
        "price rise cannot reach back into a quote already sent; a product the list has no price for needs a unitPrice. Without " +
        "one, give a description and a unitPrice. With a bundleId every product in the bundle lands as its own line, and the " +
        "answer says how many had no price (they land at zero). A line is taxed at the quote's rate unless it carries its own.",
      inputSchema: {
        lineId: z.string().optional().describe("Quote line id (qln_…), from get_quote; leave out to add one"),
        quoteId: z.string().optional().describe("A new line's quote id (qte_…), from list_quotes"),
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
        bundleId: z.string().optional().describe("Bundle id (bnd_…), from list_bundles, to add all of it at once"),
        description: z.string().optional().describe("Required for a free-typed line"),
        unit: z.string().optional(),
        quantity: z.string().optional().describe('Defaults to "1"; fractional allowed'),
        unitPrice: z.string().optional().describe('Amount, e.g. "1250.00"'),
        discountPct: z.string().optional().describe("This line's own discount"),
        taxPct: z.string().optional().describe('This line\'s own tax rate, e.g. "5", or "" for the quote\'s rate'),
      },
    },
    async (args) => {
      const { lineId, quoteId, productId, bundleId, ...rest } = args;
      if (lineId) return jsonContent(await write.updateQuoteLine({ lineId, ...rest }));
      const quote = needed(quoteId, "quoteId");
      if (bundleId) return jsonContent(await write.addBundleToQuote({ quoteId: quote, bundleId }));
      return jsonContent(await write.addQuoteLine({ ...rest, quoteId: quote, productId }));
    },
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
}
