import type { CrmWriteLayer, RuleToolInput } from "../server";
import { jsonContent } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { HUES } from "@/common/tones";
import { ruleTrigger } from "@/db/schema";
import { STAGE_ROLES } from "@/modules/pipelines/roles";
import { ENVIRONMENT_SETTING_KEYS, RETIRED_SETTING_KEYS, SETTING_KEYS } from "@/modules/settings/registry";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Admin-only writes: the job queue, automation rules, the company merge, Settings, People, campaigns and the partner portal. `registerWriteTools` calls it only for an admin key. */
export function registerAdminWrites(server: McpServer, write: CrmWriteLayer, hiddenSettings: ReadonlySet<string>, hidden: ReadonlySet<string>): void {

  const sequenceSteps = z
    .array(
      z.object({
        templateSlug: z.string().min(1).describe("An email template's slug on the sequence's brand, from list_templates"),
        delayBusinessDays: z.number().int().min(0).max(60).describe("Business days to wait before this step (the first: after enrolment)"),
      }),
    )
    .max(20)
    .describe("The steps in sending order. Sent whole: it replaces the list, so add, order and remove by sending the new list");

  server.registerTool(
    "set_campaign_signal_packs",
    {
      title: "Set a campaign's signal packs",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Replace an acquisition campaign's signal packs (managers only), as step 3 of its form does: its ideal " +
        "customer, what every prospect is scored against. Send the whole list (read it from list_campaigns). " +
        "Each pack: key, label, description, family (account_fit, pain_intent, timing_momentum, technical_fit, " +
        "engagement or eligibility), searchesJobs (the job posts source searches its terms) and concepts, each " +
        "{key, label, terms, maximumPoints 0-100, negative} (negative: a match rules the prospect out). Saved as a " +
        "new revision, and the campaign's prospects are scored again. acceptAs is step 1's \"When a prospect is " +
        "accepted\": lead (it becomes a lead that works through the funnel) or deal (an opportunity on the " +
        "campaign's pipeline). Send either or both; what is left out stays as it is.",
      inputSchema: {
        campaignId: z.string().describe("Campaign id (acqcmp_…), from list_campaigns"),
        signalPacks: z.array(z.record(z.unknown())).min(1).max(20).optional(),
        acceptAs: z.enum(["lead", "deal"]).optional().describe("What an accepted prospect becomes once a person is named: lead or deal"),
      },
    },
    async (args) => jsonContent(await write.setCampaignSignalPacks(args)),
  );

  server.registerTool(
    "create_sequence",
    {
      title: "Create sequence",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Create an email sequence on a brand (managers only), as New sequence on the Sequences page does: " +
        "a name, an optional description, and its steps in order, each an email template and the business " +
        "days it waits. Returns its id and slug; a rule enrols people with enroll_in_sequence {sequenceSlug}.",
      inputSchema: {
        brandId: z.string().describe("Brand id (brd_…), from list_brands"),
        name: z.string().min(1).max(120),
        description: z.string().max(500).nullable().optional(),
        isActive: z.boolean().optional().describe("Default true; false keeps it paused"),
        steps: sequenceSteps.optional(),
      },
    },
    async (args) => jsonContent(await write.createSequence(args)),
  );

  server.registerTool(
    "update_sequence",
    {
      title: "Update sequence",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change an email sequence (managers only), as the Sequences page's Edit mode does: its name, " +
        "description, whether it is active (pause or resume), and its steps. Only what is sent changes; " +
        "steps, when sent, replaces the whole list. People already enrolled carry on by step number.",
      inputSchema: {
        id: z.string().describe("Sequence id (seq_…), from list_sequences"),
        name: z.string().min(1).max(120).optional(),
        description: z.string().max(500).nullable().optional(),
        isActive: z.boolean().optional(),
        steps: sequenceSteps.optional(),
      },
    },
    async (args) => jsonContent(await write.updateSequence(args)),
  );

  server.registerTool(
    "backfill_logos_and_photos",
    {
      title: "Find logos and photos for every record",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Count the companies that show a logo and the people that show a photo (managers only), and with " +
        "run: true queue the Settings button's backfill: every company without a logo is read again (its website filled " +
        "in from its people's email domain where company_website_from_email allows), and every " +
        "missing photo is looked for on team pages and, while gravatar_photos is on, Gravatar. Queued " +
        "for the worker, once a day per record. Without run it only counts and says what it would queue.",
      inputSchema: { run: z.boolean().optional().describe("Queue the backfill. Default: only report") },
    },
    async (args) => jsonContent(await write.backfillLogosAndPhotos(args)),
  );

  server.registerTool(
    "relink_calls",
    {
      title: "Link unmatched calls to their person",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Attach the calls stored with nobody to the person who owns the number (managers only), by the rule every " +
        "new call follows: their mobile, else a direct line, a contact's HQ line, then their company's " +
        "number. A personal number wins over a shared line; on a shared line the person whose lead the " +
        "calling rep owns, else one with an open lead, else anybody, most recent activity first. Touches only " +
        "calls with no person, so it is safe to repeat; the worker runs it hourly. Without run it writes " +
        "nothing: { dryRun: true, callsWithNobody, linked } lists what it would link (callId, startedAt, " +
        "direction, externalNumber, contactId, contactName, via: mobile | direct | hq | company). With run: " +
        "true it links them, mirrors each onto the person's timeline and moves their lead as a live call " +
        "would (forward only).",
      inputSchema: { run: z.boolean().optional().describe("Link them. Default: only report what would be linked") },
    },
    async (args) => jsonContent(await write.relinkCalls(args)),
  );

  server.registerTool(
    "set_user_disabled",
    {
      title: "Disable or re-enable a user",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Disable (or re-enable) a Fennec account, as on Settings -> People (managers " +
        "only). The last active manager cannot be disabled: that returns " +
        '{ ok: false, error: "last-admin" }. Refused while the admin console manages people ' +
        "(describe_instance people.managedBy). Pass confirm equal to userId.",
      inputSchema: { userId: z.string().describe("User id (usr_…), from list_users"), disabled: z.boolean() },
    },
    async (args) => jsonContent(await write.setUserDisabled(args)),
  );

  server.registerTool(
    "list_pending_invites",
    {
      title: "List pending invitations",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the team invitations still waiting to be accepted (managers only), soonest to " +
        "expire first: id, email, the role it grants, when it was sent and when it " +
        "expires. Used, revoked and expired ones are left out. The ids are what " +
        "revoke_invite takes.",
      inputSchema: {},
    },
    async () => jsonContent(await write.listPendingInvites()),
  );

  server.registerTool(
    "revoke_invite",
    {
      title: "Revoke invitation",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Revoke a pending team invitation (managers only). A used or already-revoked " +
        "invitation is left as it is. Refused while the admin console manages people " +
        "(describe_instance people.managedBy). Pass confirm equal to inviteId.",
      inputSchema: { inviteId: z.string().describe("Invitation id (inv_…), from list_pending_invites") },
    },
    async (args) => jsonContent(await write.revokeInvite(args)),
  );

  server.registerTool(
    "archive_campaign",
    {
      title: "Archive acquisition campaign",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Archive an acquisition campaign: it is disabled and stops scheduling runs " +
        "(managers only). Pass confirm equal to campaignId.",
      inputSchema: { campaignId: z.string().describe("Campaign id (acqcmp_…), from list_campaigns") },
    },
    async (args) => jsonContent(await write.archiveCampaign(args)),
  );

  server.registerTool(
    "delete_campaign",
    {
      title: "Delete acquisition campaign",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Delete an acquisition campaign permanently (managers only); the same button " +
        "as on the campaign screen. Refused while a run is active " +
        '({ ok: false, error: "campaign_has_active_run" }). Cannot be undone; ' +
        "prefer archive_campaign. Pass confirm equal to campaignId.",
      inputSchema: { campaignId: z.string().describe("Campaign id (acqcmp_…), from list_campaigns") },
    },
    async (args) => jsonContent(await write.deleteCampaign(args)),
  );

  server.registerTool(
    "set_portal_account_disabled",
    {
      title: "Revoke or restore partner portal access",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Disable (revoking its sessions) or restore one Partner Portal account " +
        "(managers only). Ids come from list_partner_portal_accounts. Pass confirm " +
        "equal to partnerUserId.",
      inputSchema: { partnerUserId: z.string().describe("Portal account id (pu_…), from list_partner_portal_accounts"), disabled: z.boolean() },
    },
    async (args) => jsonContent(await write.setPortalAccountDisabled(args)),
  );

  // The catalogue is admin-managed — /settings/catalogue is behind `requireAdmin`,
  // so its write tools are too. Reading it stays open to a member's key: a rep
  // building a quote has to see what is for sale and what it costs.

  server.registerTool(
    "create_product",
    {
      title: "Add a product to the catalogue",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Add a catalogue entry. A product carries no price of its own; price it with " +
        "set_price, once per price list. The code (sku) is optional but unique across " +
        "the catalogue when given, case-insensitively, so an import can match on it.",
      inputSchema: {
        name: z.string().describe('What the product is called, e.g. "Centrifuge 5810 R"'),
        sku: z.string().optional().describe("Catalogue code, unique when present"),
        description: z.string().optional(),
        unit: z.string().optional().describe('How it is sold, e.g. "each", "box of 10"'),
      },
    },
    async (args) => jsonContent(await write.createProduct(args)),
  );

  server.registerTool(
    "update_product",
    {
      title: "Update a product",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a product's name, code, unit, description, or whether it is still sold. " +
        "Omitted fields are left alone. Setting active=false withdraws it: it stops " +
        "being offered on new quotes but stays on the ones that already used it.",
      inputSchema: {
        productId: z.string().describe("Product id (prd_…), from list_products"),
        name: z.string().optional(),
        sku: z.string().optional(),
        description: z.string().optional(),
        unit: z.string().optional(),
        active: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.updateProduct(args)),
  );

  server.registerTool(
    "delete_product",
    {
      title: "Delete a product",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove a product and every price set for it. Quote lines that used it keep " +
        "the description and price they were sent with and merely lose the link back " +
        "to the catalogue. Prefer update_product with active=false. Returns " +
        "deleted=false if it was already gone.",
      inputSchema: { productId: z.string().describe("Product id (prd_…), from list_products") },
    },
    async (args) => jsonContent(await write.deleteProduct(args)),
  );

  server.registerTool(
    "create_price_list",
    {
      title: "Add a price list",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Create a named set of prices in one currency. Names are unique. The first list " +
        "created becomes the default whether or not isDefault is passed, because a " +
        "single list that is not the default would leave the quote picker empty.",
      inputSchema: {
        name: z.string().describe('e.g. "Medical: local"'),
        department: z.string().optional().describe("The grouping this list prices for"),
        currency: z
          .string()
          .describe(
            "Three-letter code. It has to be one of the workspace's currencies; " +
              "`list_settings` has the list.",
          ),
        isDefault: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.createPriceList(args)),
  );

  server.registerTool(
    "update_price_list",
    {
      title: "Update a price list",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a list's name, department, whether it is active, or make it the default " +
        "(which takes the flag off whichever list held it). A list's currency cannot be " +
        "changed: that would silently re-denominate every price on it; make a new list.",
      inputSchema: {
        priceListId: z.string().describe("Price list id (pls_…), from list_price_lists"),
        name: z.string().optional(),
        department: z.string().optional(),
        isDefault: z.boolean().optional(),
        active: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.updatePriceList(args)),
  );

  server.registerTool(
    "delete_price_list",
    {
      title: "Delete a price list",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove a price list and every price on it. The products themselves stay in the " +
        "catalogue. Returns deleted=false if the list was already gone.",
      inputSchema: { priceListId: z.string().describe("Price list id (pls_…), from list_price_lists") },
    },
    async (args) => jsonContent(await write.deletePriceList(args)),
  );

  server.registerTool(
    "set_price",
    {
      title: "Price a product on a list",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set what one product costs on one price list, in that list's currency. " +
        "Idempotent: calling it again overwrites the price rather than adding a second " +
        "row, which is what makes a re-run of an import safe. Zero is allowed (an item " +
        "thrown in free is still a line on the quote); negative is refused.",
      inputSchema: {
        priceListId: z.string().describe("Price list id (pls_…), from list_price_lists"),
        productId: z.string().describe("Product id (prd_…), from list_products"),
        unitPrice: z.string().describe('Amount in the list currency, e.g. "1250.00"'),
      },
    },
    async (args) => jsonContent(await write.setPrice(args)),
  );

  server.registerTool(
    "remove_price",
    {
      title: "Take a product off a price list",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove one product's price from one list. The product and its prices on every " +
        "other list are untouched. Returns removed=false if it was not on the list.",
      inputSchema: { priceListId: z.string().describe("Price list id (pls_…), from list_price_lists"), productId: z.string().describe("Product id (prd_…), from list_products") },
    },
    async (args) => jsonContent(await write.removePrice(args)),
  );

  server.registerTool(
    "create_bundle",
    {
      title: "Create a bundle",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Create an empty named bundle; add products to it with set_bundle_item. Names " +
        "are unique, so re-running this with a name that exists is refused rather than " +
        "making a second bundle by the same name.",
      inputSchema: {
        name: z.string().describe('e.g. "Lab starter pack"'),
        description: z.string().optional(),
      },
    },
    async (args) => jsonContent(await write.createBundle(args)),
  );

  server.registerTool(
    "update_bundle",
    {
      title: "Update a bundle",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a bundle's name, description, or whether it is still offered. Omitted " +
        "fields are left alone. Its members are managed with set_bundle_item and " +
        "remove_bundle_item.",
      inputSchema: {
        bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles"),
        name: z.string().optional(),
        description: z.string().optional(),
        active: z.boolean().optional(),
      },
    },
    async (args) => jsonContent(await write.updateBundle(args)),
  );

  server.registerTool(
    "delete_bundle",
    {
      title: "Delete a bundle",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove a bundle and its membership rows. The products stay in the catalogue " +
        "and quotes built from the bundle keep their lines. Returns deleted=false if " +
        "the bundle was already gone.",
      inputSchema: { bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles") },
    },
    async (args) => jsonContent(await write.deleteBundle(args)),
  );

  server.registerTool(
    "set_bundle_item",
    {
      title: "Put a product in a bundle",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Add a product to a bundle, or change how many of it. Idempotent: the " +
        "(bundle, product) pair is the key, so calling it again sets the quantity " +
        "rather than adding a second line. Quantity is fractional, because half a day " +
        "of installation is a line somebody sells.",
      inputSchema: {
        bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles"),
        productId: z.string().describe("Product id (prd_…), from list_products"),
        quantity: z.string().describe('How many, e.g. "1" or "2.5"'),
        position: z.number().int().min(0).optional().describe("Order within the bundle"),
      },
    },
    async (args) => jsonContent(await write.setBundleItem(args)),
  );

  server.registerTool(
    "remove_bundle_item",
    {
      title: "Take a product out of a bundle",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove one product from one bundle. The product and every other bundle are " +
        "untouched. Returns removed=false if it was not in the bundle.",
      inputSchema: { bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles"), productId: z.string().describe("Product id (prd_…), from list_products") },
    },
    async (args) => jsonContent(await write.removeBundleItem(args)),
  );

  server.registerTool(
    "merge_companies",
    {
      title: "Merge duplicate companies",
      annotations: {
        readOnlyHint: false,
        // Deletes the merged company rows. Not reversible.
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Fold duplicate companies into one. Every contact, lead, deal and partner " +
        "record pointing at a merged company is repointed at keepId, each merged " +
        "name is kept as an alias of the keeper so re-importing that spelling " +
        "matches rather than creating a third row, and the merged rows are " +
        "deleted. The keeper's own fields (website, location, owner) are never " +
        "overwritten. An opportunity that entered the Pulse handoff stage keeps " +
        "its company from then on, so a merge that would move one is refused " +
        "before anything changes, as { ok: false, error }: the error names the " +
        "company to keep or, when more than one company has such an " +
        "opportunity, says they cannot be merged. " +
        "Check list_duplicate_companies first: this cannot be undone.",
      inputSchema: {
        keepId: z.string().describe("The company to keep (cmp_…), from list_duplicate_companies"),
        mergeIds: z.array(z.string()).min(1).describe("The companies folded into keepId (cmp_…), from list_duplicate_companies"),
      },
    },
    async (args) => jsonContent(await write.mergeCompanies(args)),
  );

  server.registerTool(
    "set_test_record",
    {
      title: "Flag or unflag a test record",
      annotations: {
        readOnlyHint: false,
        // Clearing the flag puts everything back: nothing is lost either way.
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Mark a company, a lead, an opportunity (kind deal) or a partnership lead (kind partner_lead) as a test record, or clear the flag " +
        "(managers only). A test record is left out of every number: the dashboard, Reports, My Week, " +
        "the partner portal, a partner's net paid and every report tool here. A flagged company takes everything under " +
        "it out too (its leads, its opportunities, its people with their calls, and its partners), and clearing " +
        "it puts them all back. A flagged partnership lead takes its partner out of the partner totals the Partners " +
        "list heads with; the partner stays listed with testRecord: true and its portal login keeps working. Lists still show test records so they can be found and unflagged: " +
        "list_leads, list_deals and list_contacts mark them testRecord: true (the partnership leads' and partners' lists too), and a company carries " +
        "isTest. Returns { ok, changed }; sending the value a record already has changes nothing. " +
        "Audited.",
      inputSchema: {
        kind: z
          .enum(["company", "lead", "deal", "partner_lead"])
          .describe("What the id names: a company, a lead, an opportunity (deal) or a partnership lead (partner_lead)"),
        id: z.string().min(1).describe("The record's id: cmp_…, lead_… or dl_… from search_records, or a partnership lead's plead_…"),
        isTest: z.boolean().describe("true to flag it as a test record, false to count it again"),
      },
    },
    async (args) => jsonContent(await write.setTestRecord(args)),
  );

  server.registerTool(
    "delete_deal",
    {
      title: "Delete an opportunity",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete an opportunity for good (managers only), as its More menu does: a test, a duplicate or one " +
        "made by mistake. A real one that ended is moved to lost instead. Refused while partner payouts " +
        "are recorded against it, and while it has an agreement sent for signature or signed, unless it " +
        "is a test record (set_test_record). Its tasks, quotes, documents and agreements go with it; notes, " +
        "calls, emails and meetings stay on the people, and its milestone rows stay with the link emptied " +
        "(voided when it carried its own test flag). A lead converted into it goes back to the stage it " +
        "was converted from. Returns { ok, revertedLeads } with each lead's id and its stage now. Pass " +
        "confirm equal to dealId. Audited deal.deleted.",
      inputSchema: { dealId: z.string().min(1).describe("Opportunity id (dl_…), from list_deals") },
    },
    async (args) => jsonContent(await write.deleteDeal(args)),
  );

  server.registerTool(
    "delete_company",
    {
      title: "Delete a company",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete a company for good (managers only), as its More menu does: a typo, a test or an empty " +
        "duplicate. Refused while it still has people, leads, opportunities, partners, partnership leads, " +
        "meetings, documents or decisions; merge it into the right company instead (merge_companies), which " +
        "keeps that history. Its aliases, sites, own tasks and timeline lines go with it, and custom fields " +
        "linking to it are cleared. Pass confirm equal to companyId. Audited company.deleted.",
      inputSchema: { companyId: z.string().min(1).describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async (args) => jsonContent(await write.deleteCompany(args)),
  );

  server.registerTool(
    "void_milestone",
    {
      title: "Void a milestone",
      annotations: {
        readOnlyHint: false,
        // A voided row stops counting in every number, and nothing un-voids it.
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Void one row of the milestone log that should not count, such as a mistaken click " +
        "(managers only). The rows it filled in for earlier steps are voided with it. Rows are " +
        "never deleted: a voided row stays in list_milestones, marked voided with the reason. " +
        "reason is required. Returns { ok, voided }, the ids voided; an already voided row " +
        "changes nothing. Pass confirm equal to milestoneId. Audited.",
      inputSchema: {
        milestoneId: z.string().min(1).describe("The milestone row's id (ms_…), from list_milestones"),
        reason: z.string().trim().min(1).max(500).describe("Why it should not count, in a sentence"),
      },
    },
    async (args) => jsonContent(await write.voidMilestone(args)),
  );

  server.registerTool(
    "list_partner_portal_accounts",
    {
      title: "List partner portal accounts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List who can sign in to the Partner Portal on one partner's behalf: email, " +
        "name, state (invited | invite_expired | active | disabled), invite " +
        "expiry and last sign-in. MANAGERS ONLY: the card this mirrors on the " +
        "partner page is manager-gated, and any member can mint an MCP key. " +
        "Read-only by design: issuing an invite mints an external credential and " +
        "emails it, so it stays a button a manager presses and is deliberately " +
        "NOT exposed as a tool.",
      inputSchema: { partnerId: z.string().describe("Partner id (prt_…), from list_partners") },
    },
    async (args) => jsonContent(await write.listPartnerPortalAccounts(args)),
  );

  server.registerTool(
    "list_team_roles",
    {
      title: "List team roles",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List everyone with a Fennec account with both of their roles: name, email, status, Fennec's role (the " +
        "one that decides what they can do here), and consoleRole; what the admin " +
        "console has granted them, or null when it has granted nothing or is not " +
        "wired. The two are independent by design; a difference means somebody " +
        "was granted a role in the console that nobody has applied in Fennec. " +
        "Managers only, and read-only: changing a role stays a deliberate act on " +
        "Settings -> People, where the last-manager rule and the audit event are.",
      inputSchema: {},
    },
    async () => jsonContent(await write.listTeamRoles()),
  );

  server.registerTool(
    "list_brands",
    {
      title: "List brands",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the sending identities this workspace has: id, slug, company name, and " +
        "the from-address and display name its outbound mail is signed with. The " +
        "OLDEST row is the one the instance was set up with, and it is the name " +
        "the partner portal calls this company; on its sign-in screen and in " +
        "every invite it sends to an outside company. A fresh install names it " +
        "from SEED_ORG_NAME, or \"My company\" when that was blank, and gives it " +
        "no sender address. That row also carries portalColour: colour, the primary of the brand kit of the company " +
        "on its mail domain (or null), and used, whether the portal wears it instead of Fennec's accent (only when it " +
        "reads at WCAG AA, 4.5:1, on every portal surface). Managers only.",
      inputSchema: {},
    },
    async () => jsonContent(await write.listBrands()),
  );

  server.registerTool(
    "update_brand",
    {
      title: "Update a brand",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Rename a brand or change the address its mail is sent from. All three " +
        "fields are seen by outsiders. `name` is the company; what a referral " +
        "partner reads in their invite and on the portal. `fromName` is what the " +
        "From header displays and it WINS over `name`, so a rename that leaves " +
        "it keeps mail signed with the old name. `fromEmail` has to be a domain " +
        "the Resend account is verified for, or delivery fails; a fresh install " +
        "has none and sends from Resend's onboarding address until one is set. " +
        "The three signatory fields name who " +
        "signs contracts for this brand: a prepared agreement binds the template's " +
        "\"us\" role to that name and address and print the name and title. " +
        "`logoUrl` is the logo printed at the top of the brand's quotes. Absent " +
        "fields are left alone. Managers only.",
      inputSchema: {
        brandId: z.string().describe("Brand id (brd_…), from list_brands"),
        name: z.string().min(1).max(120).optional().describe("The company's name"),
        fromEmail: z.string().email().nullable().optional().describe("Sender address, or null to clear"),
        fromName: z.string().max(120).nullable().optional().describe("Sender display label, or null to clear"),
        signatoryName: z.string().min(1).max(120).nullable().optional().describe("Who signs contracts, or null to clear"),
        signatoryTitle: z.string().min(1).max(120).nullable().optional().describe("Their title, or null to clear"),
        signatoryEmail: z.string().email().nullable().optional().describe("The address their signing invitation goes to"),
        logoUrl: z.string().url().max(2000).nullable().optional().describe("An https link to the logo its quotes print, or null for none"),
      },
    },
    async (args) => jsonContent(await write.updateBrand(args)),
  );

  server.registerTool(
    "list_jobs",
    {
      title: "List background jobs",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List durable outbox jobs (managers only), newest first; what the worker has done, " +
        "is doing and gave up on. Optional status filter; page with offset. A failed or " +
        "dead one can be requeued with retry_job.",
      inputSchema: {
        status: z.enum(["pending", "running", "done", "failed", "dead"]).optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Default 100"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await write.listJobs(args)),
  );

  server.registerTool(
    "describe_paper_template",
    {
      title: "Describe a Corsac agreement template",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Read a Corsac template the way the agreements feature needs it (managers only): its " +
        "placeholder roles and every field's id, type, label and whether it is " +
        "required. The field ids are what `paper_fields` maps Fennec's facts onto, and " +
        "they appear nowhere else a person would look. Corsac only shows a key the " +
        "templates its creator owns, so a template another account uploaded reads as " +
        "not found. Only present when CORSAC_API_KEY is set.",
      inputSchema: { templateId: z.string().describe("Corsac template id (doc_…), from the paper_templates setting (list_settings)") },
    },
    async (args) => jsonContent(await write.describePaperTemplate(args)),
  );

  server.registerTool(
    "preview_paper_subject",
    {
      title: "Preview a deal's purpose line",
      // One call to the LLM gateway.
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Run the purpose-line extraction for one deal exactly as preparation would; " +
        "one model pass over its call and meeting transcripts and the lead's first " +
        "message, and return the line, its confidence, the verbatim quotes it was " +
        "drawn from, why an answer was refused, and the sources it read. Creates " +
        "nothing and sends nothing, and runs whether or not paper_subject_from_calls " +
        "is on: it exists so a person can review real output on real deals BEFORE " +
        "that setting is switched on, because the purpose line defines what an NDA " +
        "covers. kind sow previews the scope line. Spends one model call, through the admin " +
        "console's AI gateway (describe_instance: llm_gateway). Managers only.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        kind: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/).describe("An agreement kind's key from list_paper_kinds, such as nda"),
      },
    },
    async (args) => jsonContent(await write.previewPaperSubject(args)),
  );

  server.registerTool(
    "push_reach",
    {
      title: "Who actually receives push notifications",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report, per teammate, whether this workspace can reach them with a web push (managers " +
        "only). A push subscription lives in a browser, so a user with none silently " +
        "receives no task reminder and no morning digest; notifyUsers enqueues " +
        "nothing for them and the reminder jobs still complete green, because the " +
        "colleagues who did grant permission get their pop-ups. This is how to see " +
        "that gap. `devices` counts browsers, not people: a rep on a laptop and a " +
        "phone has two.",
      inputSchema: {},
    },
    async () => jsonContent(await write.pushReach()),
  );

  server.registerTool(
    "list_synced_emails",
    {
      title: "List synced emails",
      // check=true asks each row's mailbox (Gmail or Outlook) about it.
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "List the most recent Gmail and Outlook messages the background sync has written onto a contact " +
        "timeline (managers only): the newest page, not the whole ledger; every row " +
        "carries ledgerTotal so you can tell how much you did not see, with the " +
        "contact, the mailbox it came from and its provider ('google' or 'microsoft'), which way it went, " +
        "and whether the rules can settle it without a person: an inbound message is " +
        "not a draft of ours, and a hand-imported row was put there by a rep pressing " +
        "a button rather than by the sync. Pass check=true to also ask the row's mailbox (Gmail, or " +
        "Outlook for a Microsoft row) what it still knows about each id, answered in `gmail` " +
        "whichever provider it is; one API call per returned row, so it is off by default. " +
        "A 'missing' verdict means Gmail no longer resolves the id, which cannot " +
        "distinguish a discarded draft from a re-saved one from a real message deleted " +
        "out of that mailbox; it is a prompt to look, not a verdict. With check=true each " +
        "row also carries residue=true when Gmail has lost it (or still calls it a draft) " +
        "AND neither keep-rule settles it; the same set the settings page's one-press " +
        "select ticks. Retracting is " +
        "deliberately not exposed here: it deletes timeline entries other people " +
        "wrote, and lives on Settings -> Synced email where the audit event is.",
      inputSchema: { check: z.boolean().optional() },
    },
    // Subjects of mail other people wrote.
    async (args) => withUntrustedNote(jsonContent(await write.listSyncedEmails(args))),
  );

  server.registerTool(
    "get_job",
    {
      title: "Get background job",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Fetch one outbox job by id with its full payload + last error (managers only).",
      inputSchema: { id: z.string().describe("Job id (job_…), from list_jobs") },
    },
    async (args) => jsonContent(await write.getJob(args)),
  );

  server.registerTool(
    "retry_job",
    {
      title: "Retry failed job",
      description:
        "Requeue any failed or dead outbox job (Pulse handoff, transcription, enrichment) " +
        "with its original id and payload (managers only).",
      inputSchema: { id: z.string().min(1).describe("Job id (job_…), from list_jobs") },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.retryJob(args)),
  );

  server.registerTool(
    "set_pipeline_pulse_handoff_stage",
    {
      title: "Set pipeline Pulse handoff stage",
      description:
        "Select the single active stage that queues Pulse qualification for a pipeline, " +
        "or pass null to disable it (managers only).",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        stageId: z.string().min(1).nullable().describe("Stage id (stg_…), from list_pipelines; null turns it off"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.setPulseHandoffStage(args)),
  );

  server.registerTool(
    "set_stage_probability",
    {
      title: "Set a stage's weight",
      description:
        "Set the percentage a stage carries in the standard weighted pipeline (0-100), " +
        "or null for unweighted. It changes every weighted figure that stage's deals " +
        "feed (pipeline_by_stage, forecast_by_month, target_progress coverage). NULL is the default and it is not the same as 0: " +
        "an unweighted stage still counts toward Total Open Pipeline and " +
        "contributes nothing to the weighted figure beside it, which is what " +
        "every stage added through Settings has done since the column shipped. " +
        "A won stage is 100 and a lost stage is 0 by definition and the tool " +
        "refuses anything else for them. Managers only.",
      inputSchema: {
        stageId: z.string().min(1).describe("Stage id (stg_…), from list_pipelines"),
        probability: z
          .number()
          .int()
          .min(0)
          .max(100)
          .nullable()
          .describe("0-100, or null for unweighted"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.setStageProbability(args)),
  );

  // The three writes Settings → Pipelines has always had a form for: the name
  // every deal on a pipeline shows, and its stages. An instance set up by
  // conversation could weight a stage and not name one.
  server.registerTool(
    "rename_pipeline",
    {
      title: "Rename a pipeline",
      description:
        "Change the name a pipeline shows on every deal, board and picker. The slug " +
        "(its URL, and what automation rules and default_pipeline refer to) never " +
        "changes. Managers only.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        name: z.string().trim().min(1).max(80),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.renamePipeline(args)),
  );

  server.registerTool(
    "rename_stage",
    {
      title: "Rename a pipeline stage",
      description:
        "Change the name a deal stage shows on the board, the deal page and the reports. " +
        "Its slug never changes, so links, rules and history keep working. Managers only.",
      inputSchema: {
        stageId: z.string().min(1).describe("Stage id (stg_…), from list_pipelines"),
        name: z.string().trim().min(1).max(80),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.renameStage(args)),
  );

  // The rest of a stage's edit popup on Settings → Pipelines (Corwin).
  server.registerTool(
    "update_stage",
    {
      title: "Update a pipeline stage",
      description:
        "Set a stage's colour (the hue its chip and board column wear; null puts back the hue of its " +
        "place) and its rottingDays (days an open opportunity may sit in it before the board calls it " +
        "stuck, 1-365; null is the default 30, and won and lost take none), and its role: what the stage is " +
        "for, which every rule reads instead of its name (qualified: a converted lead's opportunity starts here; " +
        "scoping, trial; proposal: the offer is out; negotiation: entering it is the negotiation milestone; null: " +
        "no rule asks about it). The partner ladder and the lead progress read it too. role won or lost makes " +
        "the stage count as won or lost (a pipeline may have several of each), and an open role or null on a " +
        "won or lost stage makes it open again: only a stage that has never been used changes what it counts as, " +
        "and a pipeline keeps one open, one won and one lost stage. needsCompany, on a won stage only, is \"Needs a company to win\": " +
        "whether an opportunity is refused the win until it has a company (on for every won stage made before 26 Oct, " +
        "off for a new pipeline's). Only what is sent changes. " +
        "Rename with rename_stage, weight with set_stage_probability. Managers only.",
      inputSchema: {
        stageId: z.string().min(1).describe("Stage id (stg_…), from list_pipelines"),
        color: z.enum(HUES).nullable().optional().describe("One of the stage hues; null for the hue of its place"),
        rottingDays: z.number().int().min(1).max(365).nullable().optional().describe("1-365; null for the default 30"),
        role: z.enum([...STAGE_ROLES, "won", "lost"]).nullable().optional().describe(`One of ${STAGE_ROLES.join(", ")}, won or lost; null for none`),
        needsCompany: z.boolean().optional().describe("A won stage only: whether a win needs a company"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.updateStage(args)),
  );

  server.registerTool(
    "add_stage",
    {
      title: "Add a pipeline stage",
      description:
        "Add an active stage to a pipeline, after its other active stages and before " +
        "the won and lost stages. It starts unweighted: set its weight " +
        "with set_stage_probability. role is what it is for, as update_stage takes it: won or lost adds " +
        "another stage that counts as won (after the won ones) or lost (last). Returns the new stage's id and slug. Managers only.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        name: z.string().trim().min(1).max(80),
        role: z.enum([...STAGE_ROLES, "won", "lost"]).nullable().optional().describe(`One of ${STAGE_ROLES.join(", ")}, won or lost; omit for none`),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.addStage(args)),
  );

  // Settings → Pipelines' ⋯ menu on an open stage. Before these, a pipeline
  // could only be renamed and appended to: a stage added in the wrong place, or
  // one the organisation does not use, stayed for good short of SQL.
  server.registerTool(
    "move_stage",
    {
      title: "Move a pipeline stage",
      description:
        "Move an open stage one place up or down the board (direction), or to just after another " +
        "open stage (after; null puts it first). Won and lost stay at the end " +
        "and no stage moves past them. The first open stage is where a new opportunity " +
        "or converted lead starts when no stage is given: a move that changes it answers " +
        "with the new one as newFirstStage. The slug never changes. Managers only.",
      inputSchema: {
        pipeline: z.string().min(1).describe("Pipeline id (pip_…) or slug, from list_pipelines"),
        stageSlug: z.string().min(1).describe("Stage slug, from list_pipelines"),
        direction: z.enum(["up", "down"]).optional().describe("One place up or down; or send after instead"),
        after: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .describe("Slug of the open stage it should follow, from list_pipelines; null puts it first"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.moveStage(args)),
  );

  server.registerTool(
    "remove_stage",
    {
      title: "Remove a pipeline stage",
      description:
        "Delete an open stage that has never been used, and close the gap in the order. " +
        "Refused, with the reason, for won and lost, the only open stage, " +
        // The handoff flag does nothing without Pulse, and is refused only with it.
        (hidden.has("set_pipeline_pulse_handoff_stage") ? "" : "the Pulse handoff stage, ") +
        "a stage an automation rule names, and any stage an opportunity " +
        "has been in or a proposed move names: archive that one instead (archive_stage). Pass confirm " +
        "equal to stageSlug. Managers only.",
      inputSchema: {
        pipeline: z.string().min(1).describe("Pipeline id (pip_…) or slug, from list_pipelines"),
        stageSlug: z.string().min(1).describe("Stage slug, from list_pipelines"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.removeStage(args)),
  );

  // Corwin: a used stage is archived rather than removed, and pipelines
  // are made, copied and archived from Settings → Pipelines.
  server.registerTool(
    "archive_stage",
    {
      title: "Archive a pipeline stage",
      description:
        "Archive an open stage that has been used: its open opportunities move to moveTo first, each move " +
        "in the opportunity's timeline and audit trail, with no automation rule, Pulse handoff or milestone " +
        "set off by it. The stage then leaves every list of choices and list_pipelines; history and reports " +
        "that name it keep it. Refused for won and lost, the only open stage, " +
        (hidden.has("set_pipeline_pulse_handoff_stage") ? "" : "the Pulse handoff stage, ") +
        "and a stage an automation rule names. Pass confirm equal to stageSlug. Managers only.",
      inputSchema: {
        pipeline: z.string().min(1).describe("Pipeline id (pip_…) or slug, from list_pipelines"),
        stageSlug: z.string().min(1).describe("Stage slug, from list_pipelines"),
        moveTo: z
          .string()
          .min(1)
          .optional()
          .describe("Slug of the open stage its opportunities move to; needed when it holds any"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.archiveStage(args)),
  );

  server.registerTool(
    "create_pipeline",
    {
      title: "Create a pipeline",
      description:
        "Add a pipeline, last on the list, with three open stages (Qualification, Proposal, Negotiation) " +
        "then Won and Lost, to rename, reorder and extend with the stage tools. Its brand is brandId, else " +
        "the default pipeline's; every opportunity on it and lead it takes is filed under that brand. " +
        "Returns its id and slug. Managers only.",
      inputSchema: {
        name: z.string().trim().min(1).max(80),
        brandId: z.string().min(1).optional().describe("Brand id (br_…), from list_brands; omit for the default pipeline's"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.createPipeline(args)),
  );

  server.registerTool(
    "duplicate_pipeline",
    {
      title: "Duplicate a pipeline",
      description:
        "Copy a pipeline's active stages (names, order, weights, colours, days before stuck, won and lost) " +
        "into a new pipeline of the same brand under the name given. No opportunities are copied and no " +
        "Pulse handoff stage is set. Returns its id and slug. Managers only.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        name: z.string().trim().min(1).max(80),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.duplicatePipeline(args)),
  );

  server.registerTool(
    "archive_pipeline",
    {
      title: "Archive a pipeline",
      description:
        "Archive a pipeline nobody works in any more: it leaves the board, every picker and list_pipelines, " +
        "and its closed opportunities stay on it for history and reports. Refused for the last pipeline, the " +
        "default one (default_pipeline), one with an open opportunity, and one an acquisition campaign sends " +
        "opportunities to. Pass confirm equal to pipelineId. Managers only.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => jsonContent(await write.archivePipeline(args)),
  );

  server.registerTool(
    "set_setting",
    {
      title: "Set a workspace setting",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      // The keys only, generated from `modules/settings/registry.ts`. What each
      // accepts lives on `list_settings`' rows: the full rules here were several
      // KB of every client's context on every connection, for one admin tool.
      description:
        "Change one workspace setting (managers only); it takes effect on the next request. " +
        "Call list_settings first for what each key accepts, its current value and its " +
        "default: a value it refuses comes back with the reason. Keys: " +
        SETTING_KEYS.filter((key) => !hiddenSettings.has(key))
          .map((key) => `\`${key}\``)
          .join(", ") +
        ". Also `business_timezone` and `phone_region`, unless the box sets them (list_settings source environment).",
      inputSchema: {
        // The environment keys too: the registry's refusal names the variable
        // to set on the box, and an enum without them refused first with a list
        // of other keys. The business clock is written here where the box is silent.
        // The retired keys too: a connected client may still send one, and is told where it went.
        key: z
          .enum([...SETTING_KEYS, ...ENVIRONMENT_SETTING_KEYS, ...RETIRED_SETTING_KEYS])
          .describe(
            "The setting to change. `list_settings` reports every key this instance uses; an `environment` one is answered with the variable to set instead.",
          ),
        // Scalars only. A list stays one comma-separated string, because an
        // array element holding a comma would be stored joined and come back
        // as two entries.
        value: z
          .union([z.string(), z.number(), z.boolean()])
          .describe(
            'As list_settings\' accepts describes it, e.g. "USD, EUR, ZAR" / "ZAR" / 0.6 / true. A list is one comma-separated string.',
          ),
      },
    },
    async (args) => jsonContent(await write.setSetting(args)),
  );

  server.registerTool(
    "add_company_alias",
    {
      title: "Add a company alias",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Record a curated alias mapping a company name to a specific company for " +
        "duplicate detection: the manual fix for the cases automatic matching gets " +
        'wrong (e.g. "Big Blue" → IBM). The alias is normalized before storing; ' +
        "re-adding the same (alias, company) pair is a no-op. Managers only.",
      inputSchema: { alias: z.string().min(1), companyId: z.string().min(1).describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async (args) => jsonContent(await write.addCompanyAlias(args)),
  );

  server.registerTool(
    "remove_company_alias",
    {
      title: "Remove a company alias",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "Delete a curated company alias, keyed on the (alias, company) pair. Managers only.",
      inputSchema: { alias: z.string().min(1), companyId: z.string().min(1).describe("Company id (cmp_…), from list_companies or search_records") },
    },
    async (args) => jsonContent(await write.removeCompanyAlias(args)),
  );

  server.registerTool(
    "list_automations",
    {
      title: "List automation rules",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every automation rule (managers only): id, name, brand, trigger, its conditions " +
        "and actions, and whether it is enabled. `inactive` is null for a rule that can run, else why it does " +
        "nothing on this instance (an agreement rule without Corsac Sign, and for a signature what else it accepts). " +
        "The ids are what update_automation, set_automation_enabled and delete_automation take.",
      inputSchema: {},
    },
    async () => jsonContent(await write.listAutomations()),
  );

  const ruleFields = {
    name: z.string().min(1).max(120),
    brandId: z.string().nullable().optional().describe("Brand id (brd_…), from list_pipelines or list_brands"),
    trigger: z.enum(ruleTrigger.enumValues),
    conditions: z
      .record(z.unknown())
      .optional()
      .describe('All must hold, e.g. {"pipelineSlug": "sales", "source": "website"}: see the tool description'),
    actions: z
      .array(z.record(z.unknown()))
      .min(1)
      .describe('Run in order, e.g. [{"type": "create_task", "title": "Call back", "dueInBusinessDays": 1}]'),
    enabled: z.boolean().optional(),
  };

  server.registerTool(
    "create_automation",
    {
      title: "Create automation rule",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Create an automation rule (managers only): when `trigger` fires and the " +
        "`conditions` match, run `actions` in order. Conditions (all optional, all must " +
        "hold): pipelineSlug, stageSlug, toStageSlug, source, slaKind (strings), sources (any of these sources), " +
        "idleDaysAtLeast (whole days), warmthBelow (0-100). Each action is an object keyed " +
        "by `type`: create_task {title, dueInBusinessDays?, toOwner?}; send_email " +
        "{templateSlug}; enroll_in_sequence {sequenceSlug}; stop_sequence {reason?}; " +
        "assign_owner {mode: round_robin | fixed, userId?, userIds?} (on lead_created it routes the new lead, " +
        "only while nobody owns it, round_robin by open leads held, among userIds when given, else everyone); notify {message, audience: " +
        "owner | managers | all}; update_field {field, value}; prepare_paper {kind} (an agreement kind's key, from list_paper_kinds); " +
        "prepare_quote_shell {}; create_kickoff_task {}; propose_stage {toStageSlug, " +
        "minStageSlug?} (sow_signed trigger only). " +
        "Copy a rule from list_automations for the exact shapes. The rule is re-validated " +
        "server-side; an invalid trigger, condition or action is refused with the field it names.",
      inputSchema: ruleFields,
    },
    async (args) => jsonContent(await write.createAutomation(args as RuleToolInput)),
  );

  server.registerTool(
    "update_automation",
    {
      title: "Update automation rule",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Replace an automation rule's definition by id (managers only); every field, not a " +
        "patch: send the whole rule as create_automation takes it (read the current one " +
        "with list_automations). Refused with the field it names when invalid.",
      inputSchema: { id: z.string().describe("Rule id (rul_…), from list_automations"), ...ruleFields },
    },
    async ({ id, ...rest }) => jsonContent(await write.updateAutomation({ id, ...(rest as RuleToolInput) })),
  );

  server.registerTool(
    "set_automation_enabled",
    {
      title: "Enable/disable automation rule",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Switch an automation rule on or off by id (managers only), leaving its definition alone.",
      inputSchema: { id: z.string().describe("Rule id (rul_…), from list_automations"), enabled: z.boolean() },
    },
    async (args) => jsonContent(await write.setAutomationEnabled(args)),
  );

  server.registerTool(
    "delete_automation",
    {
      title: "Delete automation rule",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Delete an automation rule by id for good (managers only). What it already did stays " +
        "done; to stop it for now, set_automation_enabled false keeps the rule. Returns " +
        "{ ok: false } if no rule had that id.",
      inputSchema: { id: z.string().describe("Rule id (rul_…), from list_automations") },
    },
    async (args) => jsonContent(await write.deleteAutomation(args)),
  );

  server.registerTool(
    "set_target",
    {
      title: "Set sales target",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Create or update a sales target (managers only). Omit ownerId for the team " +
        "target; set it for a rep. period + periodStart identify the window; " +
        "periodStart is normalized to the period's first day, so re-setting the " +
        "same window in the same currency updates it, while another currency adds a " +
        "second target beside it. Quarters and years follow the financial year " +
        "(list_settings fiscal_year_start_month): with 3, 2026-08-15 is the year from " +
        "2026-03-01 and the quarter from 2026-06-01. " +
        "targetValueCentimes is bigint cents as a string. " +
        "A target is measured only against deals billed in its own currency, so a " +
        "rep selling in both needs one target per currency. There is no delete: set " +
        "a target to 0 to retire it, and target_progress and the dashboard leave it " +
        "out. Targets are also set on Settings -> Sales targets. " +
        "With measure, a target on any number the report engine counts, as the Overview's targets card adds " +
        "one: a report preset's key (a one-number preset from list_dashboards, such as outreach_calls) or a " +
        "run_report query whose dateRange.field is the date that puts a record in the period (the period " +
        "replaces its preset; money names measure.currency). Send targetValue in the measure's units instead " +
        "of targetValueCentimes; period may also be day or week, and periodStart is left out for a target " +
        "that stands for every period. Outreach calls a day or a week are the calling targets " +
        "(set_call_target). Setting the same measure, period and scope again replaces it; 0 retires it.",
      inputSchema: {
        ownerId: z.string().nullable().optional().describe("Rep user id (usr_…) from list_users; omit or null for the team target"),
        period: z.enum(["day", "week", "month", "quarter", "year"]).describe("day and week with a measure only"),
        periodStart: z.string().optional().describe("Any date in the period, YYYY-MM-DD; required for a revenue target, omitted for a standing measure target"),
        targetValueCentimes: z.string().regex(/^\d+$/).optional().describe("Cents, as a string: a revenue target's"),
        measure: z
          .union([z.string(), z.record(z.unknown())])
          .optional()
          .describe("A report preset's key, or a run_report query with dateRange.field"),
        targetValue: z.number().min(0).optional().describe("With measure: the number to reach, in the measure's units; 0 retires it"),
        // Attainment measures a target only against deals in its own currency,
        // so a code the workspace does not bill in is a target no deal could
        // ever count towards. `setTarget` refuses one by name; the workspace's
        // own list is on Settings -> Currencies and readable via list_settings.
        currency: z.string().max(3).optional().describe("Currency code; omit for the workspace default (Settings -> Currencies)"),
      },
    },
    async (args) => jsonContent(await write.setTarget(args)),
  );

  server.registerTool(
    "set_call_target",
    {
      title: "Set calling target",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Create or replace a calling target (managers only): how many outreach calls a day or a week, " +
        "for the team (omit ownerId) or one rep. One target per scope and period, so setting it again " +
        "replaces it; 0 retires it. Without a weekly target the week's is the daily one on each working day. " +
        "call_target_progress and the Overview measure it against today's and this week's calls, as " +
        "sales_overview counts calls.made. Also set on Settings -> Sales targets and on the Overview.",
      inputSchema: {
        ownerId: z.string().nullable().optional().describe("Rep user id (usr_…) from list_users; omit or null for the team target"),
        period: z.enum(["day", "week"]),
        calls: z.number().int().min(0).max(10_000).describe("Calls per period; 0 retires the target"),
      },
    },
    async (args) => jsonContent(await write.setCallTarget(args)),
  );
}
