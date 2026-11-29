import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { jsonContent } from "../tool-kit";

/**
 * Three cards on record pages that had no tool (everything a screen does): a lost opportunity's Win-back
 * card, a lead page's "Also a partner?" card and a partner page's portal invitation. Every key's, as on the page. The
 * last two go with the partners module (`MODULE_TOOLS` in server.ts). Bound in `bindings/surfaces.ts`; faked in the
 * tests.
 */
export interface RecordExtrasLayer {
  updateDealWinback(input: {
    dealId: string;
    lostReason?: string | null;
    detailedExplanation?: string | null;
    objections?: string | null;
    competitor?: string | null;
    previousProposal?: string | null;
    whatWouldChange?: string | null;
    suggestedWinbackDate?: string | null;
  }): Promise<unknown>;
  addLeadAsPartnerLead(input: { leadId: string; partnershipNature?: string }): Promise<unknown>;
  invitePartnerToPortal(input: { partnerId: string; email: string; name: string }): Promise<unknown>;
}

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const text = (max: number, what: string) => z.string().max(max).nullable().optional().describe(`${what}; null clears it, leave out to keep it`);

export function registerRecordExtraTools(server: McpServer, layer: RecordExtrasLayer): void {
  server.registerTool(
    "update_deal_winback",
    {
      title: "Write a lost opportunity's win-back details",
      annotations: { ...write, idempotentHint: true },
      description:
        "Record what was learned when an opportunity was lost, as its Win-back card does: the lost reason, the explanation, " +
        "the objections, the competitor that won, the previous proposal, what would change their mind and when to try again " +
        "(suggestedWinbackDate, YYYY-MM-DD, which puts it on the win-back hub's list). A field left out is kept and null " +
        "clears it. With the win-back module off only lostReason is written.",
      inputSchema: {
        dealId: z.string().min(1).describe("Deal id (dl_…), from list_deals with status lost"),
        lostReason: text(500, "Why it was lost, a lost_reason key from list_picklists or words"),
        detailedExplanation: text(5000, "What happened, in words"),
        objections: text(5000, "Their objections"),
        competitor: text(300, "Who won it instead"),
        previousProposal: text(5000, "What was offered"),
        whatWouldChange: text(5000, "What would change their mind"),
        suggestedWinbackDate: z.string().date().nullable().optional().describe("When to try again, YYYY-MM-DD; null clears it"),
      },
    },
    async (args) => jsonContent(await layer.updateDealWinback(args)),
  );

  server.registerTool(
    "add_lead_as_partner_lead",
    {
      title: "Add a lead's person as a partnership lead",
      annotations: write,
      description:
        "Add a lead's person as a partnership lead too, as the lead page's \"Also a partner?\" card does: the same person, " +
        "company and channel, owned by you, with what kind of partnership it could be. Refused when that person is already a " +
        "partner. Returns the partnership lead's id (get_partner_lead).",
      inputSchema: {
        leadId: z.string().min(1).describe("Lead id (lead_…), from list_leads"),
        partnershipNature: z.string().max(5000).optional().describe("What kind of partnership it could be, in words"),
      },
    },
    async (args) => jsonContent(await layer.addLeadAsPartnerLead(args)),
  );

  server.registerTool(
    "invite_partner_to_portal",
    {
      title: "Invite someone to the partner portal",
      annotations: { ...write, openWorldHint: true },
      description:
        "Send someone at a referral partner an invitation to the partner portal, as the partner page's Invite form does: their name and " +
        "email; Fennec emails them a single-use link to set their password. The link is never returned here (it is a " +
        "credential): when this server sends no mail the call is refused and a person invites them from the partner page, " +
        "which shows the link to pass on. Refused for a partner that is not an active referral partner or an address already " +
        "in use. list_partner_portal_accounts lists who has access.",
      inputSchema: {
        partnerId: z.string().min(1).describe("Partner id (prt_…), from list_partners"),
        email: z.string().email().max(320).describe("Their email address"),
        name: z.string().min(1).max(200).describe("Their name"),
      },
    },
    async (args) => jsonContent(await layer.invitePartnerToPortal(args)),
  );
}
