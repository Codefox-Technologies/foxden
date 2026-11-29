import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { TONES } from "@/common/tones";
import { OPTION_ROLE_VALUES } from "@/modules/settings/option-roles";
import { ToolInputError } from "../errors";

/**
 * Settings → Picklists over MCP (Corwin): the lead sources and company
 * sizes as rows. The read is every key's, as `list_settings` and `list_fields`
 * are: a rep's agent needs the options and their names to write a lead. The two
 * writes are admin-only like the screen, registered only for an admin's key and
 * refused by the binding too. Bound in `runtime.ts`; faked in the tests.
 */
/**
 * The settings-backed picklists, then the ordered option lists
 * (Anselm), the client record's two, and the partners' two (
 * migration 0175): one tool for every list, as the plan's Day 4 PR 3 asked.
 */
export const PICKLIST_LISTS = [
  "lead_source",
  "company_size",
  "call_outcome",
  "disqualify_reason",
  "lost_reason",
  "document_kind",
  "decision_topic",
  "partner_lead_status",
  "partner_kind",
  "acquisition_disposition",
  "outreach_channel",
  "region",
  "language",
] as const;
export type PicklistList = (typeof PICKLIST_LISTS)[number];

export interface PicklistsLayer {
  listPicklists(input: { list?: PicklistList }): Promise<unknown>;
  setPicklistOption(input: {
    list: PicklistList;
    value: string;
    add?: boolean;
    label?: string;
    tone?: (typeof TONES)[number];
    after?: string | null;
    archived?: boolean;
    isDefault?: boolean;
    role?: (typeof OPTION_ROLE_VALUES)[number] | null;
    offeredAt?: "before_meeting" | "discovery" | null;
    dialerWords?: string[];
    voicemailWords?: string[];
    minHeadcount?: number | null;
  }): Promise<unknown>;
  mergePicklistOption(input: { list: "lead_source" | "company_size"; value: string; into: string }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const LIST = z.enum(PICKLIST_LISTS).describe(PICKLIST_LISTS.join(", "));

/*
 * What the version deployed before migration 0142 took, which a connected
 * client may still send from its cached tools/list: it stays accepted
 * (packages/shared/src/mcp/contract.ts) and is answered below.
 */

/**
 * set_picklist_option's `cumulative` is the older spelling of `role`: true is
 * role cumulative, false is role null. On a list without roles it is refused
 * exactly as role is, because it arrives as role.
 */
function roleOf(role: (typeof OPTION_ROLE_VALUES)[number] | null | undefined, cumulative: boolean | undefined) {
  if (cumulative === undefined) return role;
  const spelled = cumulative ? "cumulative" : null;
  if (role !== undefined && role !== spelled) {
    throw new ToolInputError(
      `cumulative ${cumulative} and role ${JSON.stringify(role)} disagree. cumulative is role's older spelling (true is role "cumulative", false is role null): send role alone.`,
    );
  }
  return spelled;
}
/** merge_picklist_option took the client record's two lists while they were picklists; an option list's option is archived, not merged. */
const MERGED_ONCE = ["document_kind", "decision_topic"] as const;

export function registerPicklistTools(server: McpServer, layer: PicklistsLayer, isAdmin: boolean): void {
  server.registerTool(
    "list_picklists",
    {
      title: "List the picklists",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the options behind the Lead source and Company size dropdowns (lead_source, company_size): for each " +
        "option its value (what records store and the tools take), label (what people read), tone (its colour, or " +
        "null), position (its place on the dropdown; null once archived), isDefault (the one the New Lead form starts " +
        "on), archived (off the dropdowns, still on the records that hold it), and held (how many leads, contacts and " +
        "companies hold it, however it was typed) with its total. offList is the values records hold that are neither " +
        "an option nor archived. The same lists are list_settings' lead_sources and company_sizes, as bare values. " +
        "Also the ordered lists behind the call outcome, disqualify reason (also why a lead drops out after a no-show) " +
        "and lost reason pickers (call_outcome, disqualify_reason, lost_reason), and where the documents module is on " +
        "the kinds a document can be (document_kind) and the topics a decision can be about (decision_topic): each " +
        "option's key (what records store, and what disqualify_lead / record_meeting_outcome's reasonCode, a " +
        "document's kind and a decision's topics take), label, position (null once archived) and active. A decision_topic " +
        "option has a role: cumulative (every decision on it stands together) or null (a later one replaces the " +
        "earlier); a disqualify_reason option too: reopens (a lead disqualified with it can be put back to work with " +
        "reopen_lead) or null. document_kind's profile says system: the company profile's kind, renamed and moved but never archived. " +
        "A call_outcome option has a role, what the call did: connected or meeting (a conversation: it moves a lead to " +
        "Contacted and counts in every connect rate), no_contact (nobody picked up), wrong_number (not even an attempt), " +
        "do_not_contact, or null (nothing automatic); its offeredAt (before_meeting: a lead before its discovery meeting " +
        "or parked; discovery: at the meeting-held stage or after; null: always), its dialerWords (a dialer disposition " +
        "holding one maps to it, the longest word winning) and, on a no_contact outcome, its voicemailWords (a transcript " +
        "holding one was a voicemail greeting). Where the partners module is on, the statuses a partnership lead " +
        "moves through (partner_lead_status; new, converted and disqualified say system and carry their role: start, " +
        "converted, disqualified) and the kinds a partner is (partner_kind; role earns or null: only a kind that earns " +
        "introduces business, gets referral credit, payouts and a portal). " +
        "Where the acquisition module is on, acquisition_disposition: why a prospect is dismissed. " +
        "outreach_channel: the channels Log activity and log_outreach take; role outreach (counted as outreach on " +
        "the Overview: list_settings outreach_channels is the same thing) or null, on call, email and linkedin only. " +
        "region: the regions the region picker offers on every record's form; a region's key is its words as records " +
        "store them (location), and an empty list leaves the field free text. " +
        "language: the languages a person's language can be (what update_contact's preferredLanguage, list_contacts' " +
        "language and the website webhook's language take; ar, fr and en on every instance).",
      inputSchema: { list: LIST.optional().describe("One list; omit for all") },
    },
    async (args) => json(await layer.listPicklists(args)),
  );

  if (!isAdmin) return;

  server.registerTool(
    "set_picklist_option",
    {
      title: "Change a picklist option",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change one lead source or company size option (managers only), as Settings → Picklists does: add it (add true; " +
        "value is slugged, so \"Trade Show\" becomes trade_show), rename it (label), colour it (tone), move it (after: " +
        "the value it goes after, or null for first), make it the default or not (isDefault), archive it (archived " +
        "true: off the dropdowns, kept on records) or restore it (archived false). Records keep their value whatever " +
        "the label says. Moving, adding, archiving and restoring rewrite list_settings' lead_sources or company_sizes. " +
        "A company size also takes minHeadcount, where the band starts, as the Edit list beside the company size picker does. " +
        "A value the list has never had is refused unless add is true. Returns the list as list_picklists shows it. " +
        "On call_outcome, disqualify_reason, lost_reason, document_kind, decision_topic, partner_lead_status, " +
        "partner_kind, acquisition_disposition and outreach_channel: add, label, after and archived only (no tone or default), and the role on a list with roles: " +
        "decision_topic's cumulative, disqualify_reason's reopens, partner_kind's earns, call_outcome's connected, meeting, no_contact, wrong_number " +
        "or do_not_contact (null for none: an outcome with no role does nothing automatic), outreach_channel's outreach (call, email and linkedin " +
        "only; one stays counted). A call_outcome also takes offeredAt, dialerWords and (on a no_contact outcome) voicemailWords. document_kind's profile and " +
        "partner_lead_status's new, converted and disqualified are never archived, and a partnership-lead status's role never changes. " +
        "On region the same, and an added region keeps its words as its key (\"South Africa\" stays \"South Africa\"), since records store them. On language the same.",
      inputSchema: {
        list: LIST,
        value: z.string().min(1).max(60).describe("The option's value, from list_picklists (or the new one, with add)"),
        add: z.boolean().optional().describe("Put a new value on the list"),
        label: z.string().min(1).max(60).optional().describe("What people read, e.g. \"Trade show\""),
        tone: z.enum(TONES).optional().describe(`Its colour: ${TONES.join(", ")}`),
        after: z.string().max(60).nullable().optional().describe("Move it just after this value; null moves it first. With add or a restore, where it lands (default: the end)"),
        archived: z.boolean().optional().describe("true archives it, false restores it"),
        isDefault: z.boolean().optional().describe("true makes it the one the New Lead form starts on; false clears that"),
        // PLAT-16: where a company size band starts, which Lusha and LinkedIn capture map a headcount by.
        minHeadcount: z
          .number()
          .int()
          .min(1)
          .max(10_000_000)
          .nullable()
          .optional()
          .describe("company_size only: the band's lowest headcount (its From (employees)). A headcount goes to the band starting highest at or below it; null takes it off, and a band without one is never picked by a headcount"),
        role: z
          .enum(OPTION_ROLE_VALUES)
          .nullable()
          .optional()
          .describe(
            "decision_topic: cumulative lets every decision on the topic stand together; disqualify_reason: reopens lets reopen_lead put a lead disqualified with it back to work; partner_kind: earns; call_outcome: connected, meeting, no_contact, wrong_number or do_not_contact; outreach_channel: outreach (counted as outreach on the Overview). null for none",
          ),
        cumulative: z
          .boolean()
          .optional()
          .describe("The older spelling of role, still taken: true is role cumulative, false is role null. Send role instead; both, disagreeing, is refused"),
        // A call outcome's stages and words, as its row in Edit list… shows them.
        offeredAt: z
          .enum(["before_meeting", "discovery"])
          .nullable()
          .optional()
          .describe("call_outcome only: where it is offered. before_meeting, discovery, or null for always"),
        dialerWords: z
          .array(z.string().min(1).max(60))
          .max(50)
          .optional()
          .describe("call_outcome only: the words in a dialer's disposition that mean this outcome, replacing what it had ([] for none)"),
        voicemailWords: z
          .array(z.string().min(1).max(60))
          .max(50)
          .optional()
          .describe("call_outcome with role no_contact only: the words in a call transcript that mean a voicemail greeting, replacing what it had"),
      },
    },
    async ({ cumulative, role, ...args }) => {
      const resolved = roleOf(role, cumulative);
      return json(await layer.setPicklistOption({ ...args, ...(resolved !== undefined ? { role: resolved } : {}) }));
    },
  );

  server.registerTool(
    "merge_picklist_option",
    {
      title: "Merge a picklist option into another",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Fold one lead source or company size into another (managers only): every lead, contact and company holding " +
        "value, however it was typed, is given into instead, each with its own history row, and value is archived " +
        "(a default passes to into). value may be an option, an archived one, or one of list_picklists' offList. " +
        "into must be an option on the list, not value itself. Records cannot be told apart afterwards, so this " +
        "cannot be undone. A dashboard whose saved lead source filter is value is given into too. Returns moved " +
        "(records per kind), dashboards (how many saved filters followed), archived and the list as list_picklists shows it. " +
        "document_kind and decision_topic are refused: archive their options with set_picklist_option instead.",
      inputSchema: {
        list: z
          .enum(["lead_source", "company_size", ...MERGED_ONCE])
          .describe("lead_source or company_size (document_kind and decision_topic are refused)"),
        value: z.string().min(1).max(60).describe("The value merged away, from list_picklists"),
        into: z.string().min(1).max(60).describe("The option its records move to, from list_picklists"),
      },
    },
    async ({ list, ...args }) => {
      if (list === "document_kind" || list === "decision_topic") {
        throw new ToolInputError(
          `${list} is an ordered option list, whose options are archived rather than merged: send set_picklist_option with list ${list}, value ${JSON.stringify(args.value)} and archived true. The records that hold it keep it, and nothing was changed.`,
        );
      }
      return json(await layer.mergePicklistOption({ list, ...args }));
    },
  );
}
