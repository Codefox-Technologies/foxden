import { FALLBACK_CURRENCIES, FALLBACK_CURRENCY } from "@/common/money";
import { COMPANY_SIZES, LEAD_SOURCES } from "@/modules/leads/constants";
import { FALLBACK_PHONE_REGION, PHONE_REGIONS, rememberStoredPhoneRegion } from "@/common/phone-regions";
import { LADDER_RUNGS } from "@/modules/portal/ladder";
import { normalizePhone } from "@/common/normalize";
import { businessWallClock } from "@/common/business-days";
import { FALLBACK_TIME_ZONE, rememberStoredTimeZone, resolveTimeZone } from "@/common/time-zone";
import { workspaceProfile } from "@/modules/access/workspace-profile";
import { environmentModuleNames, rememberSwitchedOffModules } from "@/common/switched-off-modules";
import { CONNECTED_TALK_TIME_SEC } from "@/modules/leads/call-outcomes";
import { DATE_FORMATS, FALLBACK_DATE_FORMAT, parseDateFormat, rememberDateFormat, type DateFormat } from "@/common/date-format";
import { FALLBACK_WEEK_START, parseWeekStart, rememberWeekStart, weekStartDay } from "@/common/week-start";
import {
  FALLBACK_BUSINESS_HOURS,
  FALLBACK_BUSINESS_WEEK,
  OPTIONAL_MODULES,
  RETIRED_MODULES,
  allowedEmailDomains,
  businessHolidays,
  businessHours,
  businessTimeZone,
  businessWeek,
  features,
  ignoredEmailDomains,
  parseBusinessHours,
  parseBusinessWeek,
  parseHolidays,
  phoneRegion,
  rememberStoredCalendar,
  type OptionalModule,
} from "@/config/env";
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { appSettings, contactSource, customFieldDefs, notificationRules, optionListItems, pipelineStages, pipelines } from "@/db/schema";
import { LIST_NAMES, parseHiddenColumns } from "./columns";
import { OBJECTS, isObjectKey, parseHiddenFields, parseRequiredFields } from "@/modules/data-model/catalog";
import { requiredRule } from "@/modules/data-model/required-fields";
import { PAGE_KEYS, parsePagesOff } from "./pages";
import { parseQuoteLayout, QUOTE_COLUMNS, QUOTE_LAYOUT_DEFAULT, QUOTE_SECTIONS, TERMS_MAX, type QuoteLayout } from "./quote-layout";
import { OVERVIEW_CARD_KEYS, OVERVIEW_CARDS_OFF_DEFAULT, OVERVIEW_WIDGETS, parseOverviewCardConfigs, parseOverviewCardsOff, parseOverviewOrder } from "./overview-cards";
import { RECORD_CARDS, RECORD_OBJECTS, TAB_NAME_MAX, checkRecordLayout, parseRecordLayout } from "./record-cards";
import {
  LEAD_STAGES,
  defaultStageLabel,
  parseStageLabels,
  serializeStageLabels,
} from "@/modules/leads/stage-labels";
import {
  DEFAULT_LEAD_NOUN,
  DEFAULT_OPPORTUNITY_NOUN,
  DEFAULT_PARTNER_NOUN,
  parseLeadNoun,
  parseNoun,
} from "@/modules/leads/noun";
import { writeAudit } from "@/modules/activities/service";
import { OUTREACH_COUNTED_KEYS } from "./option-roles";
import { MEETING_TIMING_DEFAULTS } from "@/modules/meetings/rules";
import type { PostFormats } from "@/modules/outbound-agents/posts";
import { DEAL_WARMTH_WEIGHT_DEFAULTS, FOCUS_RULE_DEFAULTS, STAGE_AGE_SHOWN_DEFAULT, WARMTH_BAND_DEFAULTS, type DealWarmthWeights } from "@/modules/deals/board-focus";
import { WARMTH_WEIGHT_DEFAULTS, type WarmthWeights } from "@/modules/integrations/google/engagement";
import { PAPER_FACTS, parsePaperFields, parsePaperTemplates } from "@/modules/paper/config";
import { libraryPairIssue } from "@/modules/library/pair";

/**
 * A typed list of values with a code default behind each and one validated write path. Every value has a
 * `fallback`, and a stored value that no longer parses falls back rather than throwing: a settings row
 * must never take a page down.
 */

/** A deliberate refusal: `actionError` passes it to the form as written, while driver errors are hidden. */
export class SettingsError extends Error {}

export interface Settings {
  /** A win-back date this many days off, or nearer, is due. */
  winbackDueDays: number;
  /** Trigram similarity (0,1] at which two company names count as one company. */
  companyMatchThreshold: number;
  /** The currency codes this instance bills in. Never empty. */
  currencies: string[];
  /** The one preselected on every form. Always a member of `currencies`. */
  defaultCurrency: string;
  /** What the Lead source dropdown offers. Never empty. */
  leadSources: string[];
  /** What the Company size dropdown offers. Never empty. */
  companySizes: string[];
  /** Whether a partner sees a deal's value in the portal, from Qualified on. */
  portalShowDealValue: boolean;
  /** Columns switched off, as `"<list>.<column>"`. Empty on a fresh instance. */
  hiddenColumns: string[];
  /** Built-in fields switched off, as `"<object>.<key>"` (`fieldShown`). Empty on a fresh instance. */
  hiddenFields: string[];
  /** Fields required, as `"<object>.<key>"` or `"<object>.<key>@<stage>"` (`required-fields.ts`). Empty on a fresh instance. */
  requiredFields: string[];
  /** `"<stage>=<Label>"` for each stage renamed. Empty keeps every default. */
  leadStageLabels: string[];
  /** What a lead is called: singular, plural, and an article when one was given. */
  leadNoun: string[];
  /** What an opportunity is called, the same shape. */
  opportunityNoun: string[];
  /** What a partner is called, the same shape. */
  partnerNoun: string[];
  /** Numbers that never raise a missed-call task. Empty on a fresh instance. */
  missedCallBlocklist: string[];
  /** The Pampas form a partner uploads a lead through. Blank = the page is not offered. */
  partnerLeadForm: string;
  /** Where a partner referral is mailed the moment it lands. Blank = no mail. */
  referralAlertEmail: string;
  /** `"<kind>=<templateId>"` / `"<brand>/<kind>=<templateId>"`. Empty = no paper is drawn. */
  paperTemplates: string[];
  /** `"<templateId>.<fact>=<fieldId>"` / `"<templateId>.role.<party>=<Role>"`. */
  paperFields: string[];
  /** Whether the NDA purpose / SOW scope line is written from the deal's calls. Off = the template's own wording. */
  paperSubjectFromCalls: boolean;
  /** Whether a matched meeting may move a lead to the meeting-booked / meeting-held stage. */
  calendarLeadStatus: boolean;
  /** No meeting starting before this instant may move a lead. Stamped when the flag goes on. */
  calendarLeadStatusFrom: string;
  /** The most leads one sync run may move before it stops and says so. */
  calendarLeadStatusCap: number;
  /** What a discovery call's title contains. Blank = every matched meeting is one. */
  discoveryMeetingTitle: string;
  /** Whether a signer opening a Corsac document pops up on the deal owner's phone. */
  corsacViewPush: boolean;
  /** Who hears about that on a deal nobody owns, by sign-in email. Blank = every admin. */
  corsacViewPushUnowned: string;
  /** Which of Fennec's own documents (nda, sow) email the deal owner on a signer's first open. Empty = none. */
  documentOpenEmail: string[];
  deliveryOwner: string;
  /** Slug of the pipeline this instance works out of (see `defaultPipeline`); blank resolves by fallback. */
  defaultPipeline: string;
  /** The tax rate a new quote is stamped with, as a percentage string. */
  quoteTaxPct: string;
  /** What that tax is called on the printed quote. */
  quoteTaxLabel: string;
  /** The month (1-12) Year targets start in, and quarters are counted from. 1 = the calendar year. */
  fiscalYearStartMonth: number;
  dateFormat: DateFormat;
  /** The seller's legal lines printed under the brand name on a quote. Blank prints none. */
  quoteSellerDetails: string;
  quoteNumbering: QuoteNumbering;
  quoteLayout: QuoteLayout;
  /** Whether a company that gains a website has it read for its brand kit without anybody asking. */
  brandKitAutoScrape: boolean;
  contactPhotoAutoScrape: boolean;
  /** Whether a company with no website is given its people's work email domain. */
  companyWebsiteFromEmail: boolean;
  /** Whether contacts with no photo are looked up on Gravatar (a hash of the address leaves this server). */
  gravatarPhotos: boolean;
  /** The instance's own Brandfetch Logo API client ID. Blank = never used. */
  brandfetchClientId: string;
  /** The instance's own Logo.dev publishable key. Blank = never used. */
  logoDevKey: string;
  /** The sales-commission pool a partner's share is carved out of, as a percentage. 0 = no pool. */
  partnerCommissionPoolPct: number;
  /** How many months a referral partner earns commission, from the first revenue collected. */
  referralPeriodMonths: number;
  /** The condition partners are told their commission runs under. Blank = none stated. */
  partnerTermsNote: string;
  /** Who the pool is split between when a new deal's partner share is suggested. */
  partnerPoolSplit: PartnerPoolSplit;
  /** What a Lusha prospect needs before it is ready to import. */
  prospectReadyWhen: ProspectReadyWhen;
  /** Page keys (`pages.ts`) hidden from everyone. Empty on a fresh instance: every page shows. */
  pagesOff: string[];
  /**
   * The stored row, else the box's `DISABLED_MODULES` while none is stored. Read it through
   * `features.module()`, which every settings read keeps current.
   */
  disabledModules: OptionalModule[];
  /** Which outbound channels the Overview's people approached and outreach per day count (and sales_overview's attempts). Never empty. */
  outreachChannels: OutreachChannel[];
  /** Overview card keys (`overview-cards.ts`) the team's starting layout hides. */
  overviewCardsOff: string[];
  /** The Overview's widgets in the team's starting order. Always every widget once. */
  overviewCardsOrder: string[];
  /** How the team's starting layout sets each of the Overview's own cards, as JSON (`OverviewCardConfigs`). "{}" sets none. */
  overviewCardsConfig: string;
  /** Record page cards as `[-]<object>.<card>[@<tab>]` entries (`record-cards.ts`). Empty draws every card. */
  recordLayout: string[];
  /** Whether a new lead pops up on the team's devices at all; each person can also switch it off for themselves. */
  newLeadAlerts: boolean;
  /** The channels (`leads.source`) whose new leads get the first-response task. May be empty. */
  replyTaskSources: string[];
  /** How many business days a new lead may wait for its first reply: the reply task's due date and the portal's promise. */
  firstResponseBusinessDays: number;
  /** Whether an unanswered lead auto-moves to Nurture after `nurtureAfterTouches` touches (the auto-park half of the sweep). Off by default. */
  nurtureAutoEnabled: boolean;
  /** Outbound touches with no reply that move a lead to Nurture when auto-nurture is on. */
  nurtureAfterTouches: number;
  /** Months a nurtured lead stays dormant before it returns to the active list on its own. */
  nurturePeriodMonths: number;
  /** The channels (`leads.source`) whose new leads pop up. May be empty. */
  newLeadAlertSources: string[];
  /** Who a new partnership lead pops up for. */
  partnerLeadAlerts: "everyone" | "admins" | "nobody";
  /** The Overview's expected commission, as a whole percentage of the weighted pipeline; null while nobody has set one. */
  expectedCommissionPct: number | null;
  /** Talk time, in seconds, that makes a call with no outcome a conversation. */
  connectedCallSeconds: number;
  /** Hours after its start an unrecorded meeting reads Not recorded. */
  meetingNotRecordedHours: number;
  /** Days after a Rebook with no new meeting the lead reads Rebook overdue. */
  rebookOverdueDays: number;
  /** Minutes before a task is due its owner is reminded, the longest first. */
  taskReminderMinutes: number[];
  /** An open opportunity's warmth below `cold` is cold, from `warm` warm. */
  dealWarmthBands: { cold: number; warm: number };
  /** Days in one stage before an open opportunity is stuck, where its stage sets none. */
  dealStuckDays: number;
  /** Days back the Moved tile and focus look. */
  dealMovedDays: number;
  dealWarmthScore: DealWarmthWeights;
  /** From how many days in one stage a card shows them. */
  dealStageAgeShownDays: number;
  /** Days a won or lost deal stays on the Opportunities board. */
  closedOnBoardDays: number;
  /** A mailbox warmth score from `warm` is warm, from `hot` hot. */
  engagementBands: { warm: number; hot: number };
  engagementScore: WarmthWeights;
  /** Days before a commission window ends the portal calls it closing soon. */
  portalClosingSoonDays: number;
  /** Days at one step before the portal calls a referral stalled. */
  portalStalledDays: number;
  /** `"<step>=<Word>"` for each partner portal step given its own word. */
  portalStepWords: string[];
  /** Days after an outreach touch an opportunity is credited to it. */
  outreachCreditDays: number;
  /** When a document view counts: a call within so many minutes, a signature within so many hours, and the Opened card's days. */
  documentViewWindows: DocumentViewWindows;
  /** Days a drawn paper draft may sit unsent before it reads stale. */
  paperStaleDays: number;
  /** How the outbound agent's own Slack posts begin, by kind; blank is a kind it does not post. */
  outboundAgentPostFormats: PostFormats;
  /** Who opens a document marked confidential: every member, or admins only. */
  confidentialDocumentsVisibleTo: "everyone" | "admins";
  /** Where a client's documents live: in Library's client spaces while it is connected, here otherwise. Not stored. */
  clientDocumentsIn: ClientDocumentsIn;
  /** Which companies get a client space in Library automatically, while documents live there. */
  clientSpacesFor: ClientSpacesFor;
}

interface Entry<T> {
  /** Shown on the settings screen and returned by `list_settings`. */
  label: string;
  /** As `list_settings` reports it. Send it as `accepts` describes: a list as one comma-separated string. */
  type: "number" | "boolean" | "string" | "string[]";
  /**
   * What a valid value looks like, for a person or an agent about to send one. Kept here so the tool's
   * description cannot drift from the rule.
   */
  accepts: string;
  /** What an unconfigured instance gets. Changing one changes defaults for every client. */
  fallback: T;
  /** Stored text or raw user input to the value. Throws `SettingsError` on refusal. */
  parse: (raw: unknown) => T;
  /** For the single text column `app_settings` has. */
  serialize: (value: T) => string;
  /**
   * Invariants against the other settings, checked on write only. `current` is the instance before this
   * write.
   */
  check?: (value: T, current: Settings) => void;
}

const CODE = /^[A-Z]{3}$/;

/** "usd, aed" / "USD AED" / ["usd"] become ["USD","AED"], in the order given, once each. */
function currencyCodes(raw: unknown): string[] {
  const parts = Array.isArray(raw)
    ? raw.map((v) => String(v))
    : String(raw ?? "").split(/[,\s]+/);
  const codes: string[] = [];
  for (const part of parts) {
    const code = part.trim().toUpperCase();
    if (!code) continue;
    if (!CODE.test(code)) {
      throw new SettingsError(`“${part.trim()}” is not a currency code; use three letters, e.g. ZAR.`);
    }
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/**
 * "Inbound / Website" becomes inbound_website. `leadSourceKey` repeats this rule in SQL, so keep the two
 * equal.
 */
export function optionSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/** Slugged rather than kept as typed, or "Trade Show" and "trade show" would be two values in every report. */
function optionList(raw: unknown, field: string): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const values: string[] = [];
  for (const part of parts) {
    const value = optionSlug(part);
    if (!value) continue;
    if (value.length > 40) {
      throw new SettingsError(`“${part.trim()}” is too long for a ${field}; keep it under 40 characters.`);
    }
    if (!values.includes(value)) values.push(value);
  }
  if (values.length === 0) throw new SettingsError(`Name at least one ${field}.`);
  // Past a couple of dozen a <select> is a search problem.
  if (values.length > 30) throw new SettingsError(`Thirty is the most ${field} options one workspace can carry.`);
  return values;
}

const LEAD_SOURCE_OPTIONS: Entry<string[]> = {
  label: "Lead sources",
  type: "string[]",
  accepts:
    'Comma-separated options for the Lead source dropdown, e.g. "referral, website, trade_show". Spaces and capitals are slugged, so "Trade Show" is stored as trade_show. Once saved it is a fixed list: the New Lead form, the lead and contact pages, a CSV import and an agent (create_lead, update_lead) are refused a lead source that is not on it, and one written as a label ("Trade Show") is stored as its option. A record keeps the source it already has until somebody changes it; scripts/map-lead-sources.ts moves old values onto the list. LinkedIn capture ("linkedin"), Lusha prospecting ("lusha") and the website webhook write their source only when it is on the list, and otherwise create the lead with none. Until it is first saved, only the New Lead form and the lead page\'s inline editor hold to it, as before. Labels, colours and the default are set_picklist_option, merging one option into another is merge_picklist_option, and list_picklists reads them (Settings → Fields and lists).',
  fallback: [...LEAD_SOURCES],
  parse: (raw) => optionList(raw, "lead source"),
  serialize: (value) => value.join(","),
};

/** As `set_setting lead_sources` would store it. */
export const parseLeadSources = (raw: unknown): string[] => LEAD_SOURCE_OPTIONS.parse(raw);

/** Shown while no list is saved, so nobody takes the default for a check. */
export const LEAD_SOURCES_UNSAVED = "Not saved yet: imports and agents are not held to this list until you save it.";

/**
 * A `lead_sources` row a migration wrote is marked by this row: its list is offered but not enforced until
 * an admin saves it through `setSetting`, which removes the mark.
 */
const LEAD_SOURCES_UNSAVED_MARK = "lead_sources_unsaved";

/**
 * The template ids the daily check (`reportUnreadablePaperTemplates`) has already told the admins about,
 * so each is reported once. Saving `paper_templates` removes it.
 */
export const PAPER_TEMPLATES_REPORTED_MARK = "paper_templates_reported";

/** A row an admin saved, not one a migration wrote. */
export const leadSourcesSaved = (rows: ReadonlyArray<{ key: string }>) =>
  rows.some((r) => r.key === "lead_sources") && !rows.some((r) => r.key === LEAD_SOURCES_UNSAVED_MARK);

const COMPANY_SIZE_OPTIONS: Entry<string[]> = {
  label: "Company sizes",
  type: "string[]",
  accepts:
    'Comma-separated options for the Company size dropdown, e.g. "sme, mid_market, enterprise". Spaces and capitals are slugged. LinkedIn capture and Lusha enrichment map a headcount onto the default bands, so on an instance that redefines these a captured or enriched record can arrive carrying a band this list does not have: it stays shown and selectable on that record, it is simply not one of the options. Labels, colours and the default are set_picklist_option, merging one option into another is merge_picklist_option, and list_picklists reads them (Settings → Fields and lists).',
  fallback: [...COMPANY_SIZES],
  parse: (raw) => optionList(raw, "company size"),
  serialize: (value) => value.join(","),
};

/** "true"/"yes"/"1"/"on" and their opposites. */
function flag(raw: unknown, field: string): boolean {
  if (typeof raw === "boolean") return raw;
  const text = String(raw ?? "").trim().toLowerCase();
  if (["true", "yes", "1", "on"].includes(text)) return true;
  if (["false", "no", "0", "off"].includes(text)) return false;
  throw new SettingsError(`${field} is yes or no; got “${String(raw)}”.`);
}

const PORTAL_SHOW_DEAL_VALUE: Entry<boolean> = {
  label: "Partners see deal value",
  type: "boolean",
  accepts:
    "yes or no. Whether a partner sees the value of a deal they referred, in their portal, from the Qualified stage onward. No shows a deal count instead.",
  // See `portal/money.ts`.
  fallback: true,
  parse: (raw) => flag(raw, "Partners see deal value"),
  serialize: (value) => String(value),
};

const LEAD_STAGE_LABELS: Entry<string[]> = {
  label: "Lead stage names",
  type: "string[]",
  accepts:
    `Comma-separated "stage=Label" pairs, e.g. "discovery_booked=Site survey booked". Stages: ${LEAD_STAGES.join(", ")}. A stage you leave out keeps its default name. Read from the lead stage list: set_lead_stage renames, moves and archives one stage, and list_lead_stages reads them in order.`,
  fallback: [],
  parse: (raw) => parseStageLabels(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => serializeStageLabels(value),
};

const LEAD_NOUN: Entry<string[]> = {
  label: "What a lead is called",
  type: "string[]",
  accepts:
    'The singular and the plural, comma-separated, e.g. "Enquiry, Enquiries"; add "a" or "an" third when the first letter misleads, e.g. "RFQ, RFQs, an". Letters, numbers, spaces and hyphens, up to 30 characters each. Renames the screens, the partner portal, new timeline entries, the pop-ups and the referral mail; entries already written keep their words, and MCP tool names keep "lead" (list_leads, create_lead…). Blank is "Lead, Leads".',
  fallback: [...DEFAULT_LEAD_NOUN],
  parse: (raw) => parseLeadNoun(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

// The same shape and catalogue pass as the lead's word (`renameMessages`).
const OPPORTUNITY_NOUN: Entry<string[]> = {
  label: "What an opportunity is called",
  type: "string[]",
  accepts:
    'The singular and the plural, comma-separated, e.g. "Project, Projects"; add "a" or "an" third when the first letter misleads. Letters, numbers, spaces and hyphens, up to 30 characters each. Renames "opportunity" and "deal" on the screens and in the partner portal; MCP tool names keep "deal" (list_deals, create_deal…). Blank is "Opportunity, Opportunities".',
  fallback: [...DEFAULT_OPPORTUNITY_NOUN],
  parse: (raw) => parseNoun(raw, (message) => { throw new SettingsError(message); }, DEFAULT_OPPORTUNITY_NOUN, "an opportunity"),
  serialize: (value) => value.join(","),
};

const PARTNER_NOUN: Entry<string[]> = {
  label: "What a partner is called",
  type: "string[]",
  accepts:
    'The singular and the plural, comma-separated, e.g. "Reseller, Resellers"; add "a" or "an" third when the first letter misleads. Letters, numbers, spaces and hyphens, up to 30 characters each. Renames "partner" on the screens and in the partner portal; "partnership" and Partnership Leads keep their words, and MCP tool names keep "partner". Blank is "Partner, Partners".',
  fallback: [...DEFAULT_PARTNER_NOUN],
  parse: (raw) => parseNoun(raw, (message) => { throw new SettingsError(message); }, DEFAULT_PARTNER_NOUN, "a partner"),
  serialize: (value) => value.join(","),
};

const HIDDEN_COLUMNS: Entry<string[]> = {
  label: "Hidden columns",
  type: "string[]",
  accepts:
    `Comma-separated "<list>.<column>" entries, e.g. "leads.jobTitle, contacts.source". Lists: ${LIST_NAMES.join(", ")}. Blank shows every column. The name column links to the record and cannot be hidden. Exports, the partner portal and the deals board are not affected.`,
  fallback: [],
  parse: (raw) => parseHiddenColumns(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const HIDDEN_FIELDS: Entry<string[]> = {
  label: "Hidden fields",
  type: "string[]",
  accepts:
    'Comma-separated "<object>.<field>" entries, e.g. "lead.vertical, company.location". Objects: lead, contact, company, deal; a field is a list_fields key whose row says hideable. A hidden field leaves the record pages, the create and edit forms and its list column; its values are kept, and MCP reads and writes them as before. Names, stages, owners and money cannot be hidden. Blank shows every field.',
  fallback: [],
  parse: (raw) => parseHiddenFields(raw, (message) => { throw new SettingsError(message); }),
  // A required field cannot be hidden: nobody could fill it in.
  check: (value, current) => {
    const required = value.find((entry) => current.requiredFields.some((r) => r.split("@")[0] === entry));
    if (required) throw new SettingsError(`${required} is required, so it cannot be hidden. Make it optional first.`);
    // The Pulse handoff sends the agreed start, and a win waits for it.
    if (features.pulseHandoff() && value.includes("deal.agreedStartAt") && !current.hiddenFields.includes("deal.agreedStartAt")) {
      throw new SettingsError("deal.agreedStartAt is what the Pulse handoff sends, and a win waits for it, so it stays while Pulse is configured.");
    }
  },
  serialize: (value) => value.join(","),
};

const REQUIRED_FIELDS: Entry<string[]> = {
  label: "Required fields",
  type: "string[]",
  accepts:
    'Comma-separated "<object>.<field>" entries, each optionally "@<stage>" for a rule that starts at a stage, e.g. "contact.email, lead.companyId@discovery_booked, deal.valueCentimes@stg_…". Objects: lead, contact, company, deal; a field is a list_fields key whose row says requirable, or one of your own fields. A lead stage is its status (outreach_attempted, contacted, discovery_booked, discovery_completed, converted); an opportunity stage is its id from list_pipelines, and the rule holds from that stage on in its pipeline, lost stages left out. Contacts and companies have no stages. One rule a field. A create, an edit that leaves the field blank, a stage move, a conversion, a CSV row and an MCP write are refused with a sentence naming the missing fields; records already missing one are left alone until someone edits them or moves their stage. A hidden field cannot be required. Blank requires nothing.',
  fallback: [],
  parse: (raw) => parseRequiredFields(raw, (message) => { throw new SettingsError(message); }),
  check: (value, current) => {
    const hidden = value.map((entry) => entry.split("@")[0]!).find((field) => current.hiddenFields.includes(field));
    if (hidden) throw new SettingsError(`${hidden} is hidden, so it cannot be required. Show it first.`);
  },
  serialize: (value) => value.join(","),
};

const REFERRAL_ALERT_EMAIL: Entry<string> = {
  label: "Referral alert inbox",
  type: "string",
  accepts:
    'One email address that is told the moment a partner uploads a lead, e.g. "sales@yourcompany.com". An inbox rather than a person, so it survives somebody being on a plane. Blank (the default) sends no mail; the pop-up still fires and the lead is still created either way. The mail needs outbound email (RESEND_API_KEY) and the pop-up needs web push (VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY); without one, that half is skipped.',
  fallback: "",
  parse: (raw) => {
    const address = String(raw ?? "").trim();
    if (!address) return "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 200) {
      throw new SettingsError(`“${address}” is not an email address.`);
    }
    return address;
  },
  serialize: (value) => value,
};

const PARTNER_LEAD_FORM: Entry<string> = {
  label: "Partner referral form",
  type: "string",
  accepts:
    'The Pampas form key a partner fills in to upload a lead, e.g. "partner-lead" or "partner_referral". Blank (the default) means the portal offers no Upload a lead page at all, which is right for an instance that has not built the form yet. The form must name this instance\'s origin in its Allowed origins list, or the browser will refuse to render it. Partners see the page only once this server knows where the form lives; PAMPAS_ORIGIN (a full https:// URL), which CODEFOX_APEX fills in as forms.<apex>, and holds WEBSITE_WEBHOOK_SECRET, the secret Pampas\' Fennec pairing signs every upload with; missing either one, a saved key shows partners nothing.',
  // Off until somebody configures it.
  fallback: "",
  parse: (raw) => {
    const key = String(raw ?? "").trim().toLowerCase();
    if (!key) return "";
    // Pampas makes its keys with underscores ("partner_referral"); the provisioning script inserts hyphens
    // ("partner-lead").
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) {
      throw new SettingsError(
        `“${String(raw)}” is not a form key; lowercase letters, digits, hyphens and underscores, up to 64 characters.`,
      );
    }
    return key;
  },
  serialize: (value) => value,
};

const PAPER_TEMPLATES: Entry<string[]> = {
  label: "Agreement templates",
  type: "string[]",
  accepts:
    'Comma-separated "kind=templateId" pairs naming the Corsac template each deal agreement is drawn from, e.g. "nda=doc_1a2b, sow=doc_3c4d". Kinds: the keys of each pipeline\'s agreement kinds (list_paper_kinds); a kind that names its own template (set_paper_kind templateId) is drawn from that one instead. Prefix a brand slug to give one brand its own, e.g. "acme/nda=doc_9z8y"; it wins over the unprefixed row. A kind left out is never drawn. Needs CORSAC_API_KEY, the organisation service identity\'s key, and each template shared with the organisation in Corsac.',
  fallback: [],
  parse: (raw) => parsePaperTemplates(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const PAPER_FIELDS: Entry<string[]> = {
  label: "Agreement field map",
  type: "string[]",
  accepts:
    `Comma-separated pairs saying which box on a template each Fennec fact goes into, keyed by template id: "doc_1a2b.counterparty_name=fld_33". Facts: ${PAPER_FACTS.join(", ")}. Every placeholder role on the template also needs a party: "doc_1a2b.role.counterparty=Receiving Party", "doc_1a2b.role.us=Our company". A fact left out stays blank for the signer. describe_paper_template lists a template's role names and field ids.`,
  fallback: [],
  parse: (raw) => parsePaperFields(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const PAPER_SUBJECT_FROM_CALLS: Entry<boolean> = {
  label: "Write the purpose line from the calls",
  type: "boolean",
  accepts:
    "yes or no. Whether a prepared NDA's purpose line (and a SOW's scope line) is written by one model pass over the deal's call and meeting transcripts, with the quotes it was drawn from shown on the deal. No (the default) leaves the template's own general wording. The line defines what the NDA covers, so read what it writes on real deals. The model pass needs AI: Foxden Admin's gateway (CODEFOX_AUTH_ORIGIN + CODEFOX_AUTH_FEED_SECRET); without it the template's own wording stays.",
  // Off until a person has read its output on real transcripts.
  fallback: false,
  parse: (raw) => flag(raw, "Write the purpose line from the calls"),
  serialize: (value) => String(value),
};

const CALENDAR_LEAD_STATUS: Entry<boolean> = {
  label: "Let the calendar move a lead's stage",
  type: "boolean",
  accepts:
    "yes or no. Whether a meeting on a connected rep's calendar moves the matched lead to the meeting-booked stage (that half needs a connected calendar: Google with GOOGLE_PROVIDER=google and GOOGLE_SIGNIN_ONLY not true, or Microsoft 365 with MICROSOFT_PROVIDER=microsoft), and a meeting Arctic records moves it to the meeting-held stage (that half needs the Arctic meetings integration, ARCTIC_WEBHOOK_SECRET). When discovery_meeting_title is set, only a meeting whose title contains it moves anything. Forward only, never out of the converted or disqualified stage, and only ever on an email address the calendar and the contact book agree on. No leaves both loops writing timelines and nothing else: it is what an instance reads until somebody chooses, and an instance set up since 17 Nov 2026 was set up with yes, from the moment of its first start. Turning it on stamps calendar_lead_status_from, so no meeting already in the past can move anything, and the meetings already in the diary for the days AFTER it move their leads on the next ten-minute tick, one look each. Turning it off clears that date, so switching it back on stamps a new one and the meetings held while it was off move nothing.",
  // Off for an existing instance, because it changes the numbers the business reads. A new instance is set
  // up with it on, as its own stored row (scripts/bootstrap.mjs `automaticSettings`).
  fallback: false,
  parse: (raw) => flag(raw, "Let the calendar move a lead's stage"),
  serialize: (value) => String(value),
};

const CALENDAR_LEAD_STATUS_FROM: Entry<string> = {
  label: "Calendar stage moves apply from",
  type: "string",
  accepts:
    'The moment the calendar was allowed to move leads; an ISO instant ("2026-09-18T09:30:00Z") or a plain date ("2026-09-18", read as midnight in the business time zone). No meeting starting before it may move anything. Set for you when the flag goes on and cleared when it goes off; widen it by hand only if you mean to let past meetings count. Blank while the flag is on moves nothing at all.',
  fallback: "",
  parse: (raw) => {
    const text = String(raw ?? "").trim();
    if (!text) return "";
    // A plain date is the whole of that day in the instance's zone, not UTC midnight.
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return businessWallClock(text, "00:00").toISOString();
    const at = new Date(text);
    if (Number.isNaN(at.getTime())) {
      throw new SettingsError(
        `“${text}” is not a date; use 2026-09-18 or a full ISO instant like 2026-09-18T09:30:00Z.`,
      );
    }
    return at.toISOString();
  },
  serialize: (value) => value,
};

const CALENDAR_LEAD_STATUS_CAP: Entry<number> = {
  label: "Most leads one calendar run may move",
  type: "number",
  accepts:
    "A whole number from 1 to 10000; the most leads one sync run may move before it stops and logs what it would have done next. The rest wait for the next run rather than being dropped, so this is a rate limit on a switch-on with a full diary, not a ceiling on the day. In steady state a run moves a handful; a line in the log every ten minutes means the matching is wrong. Default 25.",
  fallback: 25,
  parse: (raw) => {
    const n = Number(String(raw ?? "").trim());
    if (!Number.isInteger(n) || n < 1 || n > 10_000) {
      throw new SettingsError(`“${String(raw)}” is not a whole number between 1 and 10000.`);
    }
    return n;
  },
  serialize: (value) => String(value),
};

const DISCOVERY_MEETING_TITLE: Entry<string> = {
  label: "Meeting title contains",
  type: "string",
  accepts:
    'What every meeting that counts has in its title, e.g. "Initial Call", up to 80 characters. Set, only a meeting whose title contains it (capitals and the spaces around it ignored, so "Initial Call - AI Conversation" counts) moves its lead to the meeting-booked or meeting-held stage and, where the Google calendar sync runs, gets a row in the Meetings box: a move to another day, a decline or a cancellation suggests Rescheduled or Cancelled there, and a meeting nobody recorded meeting_not_recorded_hours after its start shows Not recorded, with No-show suggested while the lead is at the meeting-booked stage; the next step a person chooses raises any task. A Scoping or Commercials meeting with the same person changes nothing. Blank (the default) counts every meeting with a contact matched by email address. The contact is matched by email either way, and none of this happens while calendar_lead_status is off. Clearing or changing it later lets the next sync book the invites it skipped since calendar_lead_status_from, each with its meeting in the Meetings box; past ones nobody recorded then show No-show suggested.',
  // Every matched meeting.
  fallback: "",
  parse: (raw) => {
    const phrase = String(raw ?? "").trim();
    if (phrase.length > 80) {
      throw new SettingsError(`A meeting title phrase is at most 80 characters, and this one is ${phrase.length}.`);
    }
    return phrase;
  },
  serialize: (value) => value,
};

const CORSAC_VIEW_PUSH: Entry<boolean> = {
  label: "Ring the owner when a signer opens a document",
  type: "boolean",
  accepts:
    "yes or no. Whether a signer opening a Corsac document for the first time pops up on the deal owner's phone; on a deal with no owner, whoever corsac_view_push_unowned names, or every manager while that is blank, while it is still on their screen: who, which document, how long ago, and only while it is still unsigned. Working hours only; a view outside them waits for the next morning's summary. No (the default) still puts every view on the deal's timeline, which is how the matching gets checked before anybody's phone rings. The pop-up needs web push (VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY); without it no phone rings.",
  // Off until somebody has watched the timeline lines land on the right deals: a pop-up that fires wrongly
  // is ignored for ever after.
  fallback: false,
  parse: (raw) => flag(raw, "Ring the owner when a signer opens a document"),
  serialize: (value) => String(value),
};

const DELIVERY_OWNER: Entry<string> = {
  label: "Delivery owner",
  type: "string",
  accepts:
    'The Fennec user who gets the kickoff task when an opportunity is won, by their sign-in email, e.g. "jane@yourcompany.com". Blank (the default) leaves the task unassigned in the shared queue, where everybody sees it; so does an address that is not an active user. A setting rather than a name in a rule, so it survives somebody taking a holiday.',
  fallback: "",
  parse: (raw) => {
    const address = String(raw ?? "").trim().toLowerCase();
    if (!address) return "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 200) {
      throw new SettingsError(`“${address}” is not an email address.`);
    }
    return address;
  },
  serialize: (value) => value,
};

const CORSAC_VIEW_PUSH_UNOWNED: Entry<string> = {
  label: "Who hears about opens on a deal nobody owns",
  type: "string",
  accepts:
    'The Fennec user whose phone rings when a signer opens a Corsac document on a deal with no owner (or whose owner has left), by their sign-in email, e.g. "sam@yourcompany.com". Blank (the default) rings every active manager instead, and so does an address that is not an active user. It decides that pop-up, its morning summary, who may press its Call button and who document_open_email mails, nothing else: a signed SOW on a deal nobody owns still goes to the managers. Nothing rings while corsac_view_push is off, as it is by default.',
  // Blank rings the admins.
  fallback: "",
  // A person by sign-in email, read as the delivery owner is.
  parse: DELIVERY_OWNER.parse,
  serialize: (value) => value,
};

const DOCUMENT_OPEN_EMAIL: Entry<string[]> = {
  label: "Email the owner when a signer opens",
  type: "string[]",
  accepts:
    'Which documents Fennec drew email their deal\'s owner the moment a signer opens one for the first time, comma-separated: the keys of the agreement kinds (list_paper_kinds), such as "nda" or "nda, sow". Needs outbound email (RESEND_API_KEY), Corsac\'s activity webhook (CORSAC_ACTIVITY_WEBHOOK_SECRET), which reports the open, and Corsac agreements (CORSAC_API_KEY and CORSAC_ORIGIN), which draws the document: a document made by hand in Corsac never sends one. On a deal nobody owns (or whose owner has left) it goes to whoever corsac_view_push_unowned names, else every active manager: the same people the document-view pop-up rings. At any hour and whether or not corsac_view_push is on, once per signer per document, and only while the deal is open. Blank (the default) emails nobody; the open is on the deal\'s timeline either way.',
  fallback: [],
  parse: (raw) => {
    const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(/[,\s]+/);
    const kinds: string[] = [];
    for (const part of parts) {
      const kind = part.trim().toLowerCase();
      if (!kind) continue;
      // A paper kind's key. A quote is drawn in Fennec, not Corsac, so nobody ever opens one there.
      if (!/^[a-z0-9][a-z0-9_]{0,39}$/.test(kind) || kind === "quote") {
        throw new SettingsError(`“${part.trim()}” is not an agreement kind's key, such as nda; list_paper_kinds names them.`);
      }
      if (!kinds.includes(kind)) kinds.push(kind);
    }
    return kinds;
  },
  serialize: (value) => value.join(","),
};

const QUOTE_TAX_PCT: Entry<string> = {
  label: "Quote tax rate",
  type: "string",
  accepts:
    'The tax charged on a quote, as a percentage: "20" for 20% VAT, or "0" (the default) for an instance that quotes tax-free. Up to two decimals. It is stamped on each quote WHEN IT IS CREATED and never read again, so changing it here prices tomorrow\'s quotes and leaves every quote already sent exactly as the customer received it. A rep can still change the rate on one quote.',
  fallback: "0",
  parse: (raw) => {
    const pct = String(raw ?? "").trim();
    if (!pct) return "0";
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(pct) || Number(pct) > 100) {
      throw new SettingsError(`“${pct}” is not a percentage between 0 and 100, like 15 or 12.5.`);
    }
    return pct;
  },
  serialize: (value) => value,
};

const QUOTE_TAX_LABEL: Entry<string> = {
  label: "Quote tax name",
  type: "string",
  accepts:
    'What the tax line is called on a quote: "VAT", "GST", "Sales tax". The default is "VAT". Wording only: it is read live, so correcting it fixes every quote at once, which is the difference between it and the rate.',
  fallback: "VAT",
  parse: (raw) => {
    const label = String(raw ?? "").trim();
    if (label.length > 30) throw new SettingsError("A tax name is at most 30 characters.");
    return label || "VAT";
  },
  serialize: (value) => value,
};

const FISCAL_YEAR_START_MONTH: Entry<number> = {
  label: "Financial year starts in",
  type: "number",
  accepts:
    "The month the financial year starts in, as a number: 1 for January (the default, the calendar year) through 12 for December, e.g. 3 for March or 4 for April. Year targets run twelve months from it and quarters are the three-month blocks it starts, so with 3 they start in March, June, September and December; month targets are calendar months whatever this says. A target keeps the window it was saved under, so after changing this, set this year's and this quarter's targets again.",
  // January: the calendar year and calendar quarters.
  fallback: 1,
  parse: (raw) => {
    const n = Number(String(raw ?? "").trim());
    if (!Number.isInteger(n) || n < 1 || n > 12) {
      throw new SettingsError(`“${String(raw ?? "")}” is not a month; use 1 for January through 12 for December.`);
    }
    return n;
  },
  serialize: (value) => String(value),
};

const DATE_FORMAT: Entry<DateFormat> = {
  label: "Date format",
  type: "string",
  accepts: `How a date reads wherever Fennec shows one: ${DATE_FORMATS.join(", ")}. D MMM YYYY is the style "12 Oct 2026". Times stay on the 24-hour clock and "3d ago" stays as it is; a date field you type into follows the browser. Default DD/MM/YYYY.`,
  fallback: FALLBACK_DATE_FORMAT,
  parse: (raw) => {
    const format = parseDateFormat(raw);
    if (!format) throw new SettingsError(`“${String(raw ?? "")}” is not a date format: use one of ${DATE_FORMATS.join(", ")}.`);
    return format;
  },
  serialize: (value) => value,
};

export interface QuoteNumbering {
  scope: "per_opportunity" | "across_all";
  /** "Q-" makes Q-12; blank prints the number alone. */
  prefix: string;
}

const QUOTE_NUMBERING: Entry<QuoteNumbering> = {
  label: "Quote numbering",
  type: "string",
  accepts:
    'How a new quote is numbered: "across_all" (the default: one run of numbers for the whole instance, 1, 2, 3…) or "per_opportunity" (each opportunity\'s quotes start at 1), then optionally ":" and a prefix printed before the number, up to 12 letters, digits, "-", "_", "/" or "." (e.g. "across_all:Q-" prints Q-12). Quotes already made keep their numbers. Changed on a quote\'s page too (the pencil beside its number).',
  fallback: { scope: "across_all", prefix: "" },
  parse: (raw) => {
    const [scope = "", ...rest] = String(raw ?? "").trim().split(":");
    const prefix = rest.join(":").trim();
    if (scope !== "per_opportunity" && scope !== "across_all") {
      throw new SettingsError(`“${String(raw)}” is not a numbering: use across_all or per_opportunity, then optionally :PREFIX.`);
    }
    if (!/^[A-Za-z0-9_\-/.]{0,12}$/.test(prefix)) {
      throw new SettingsError(`“${prefix}” is not a prefix: up to 12 letters, digits, "-", "_", "/" or ".".`);
    }
    return { scope, prefix };
  },
  serialize: (value) => (value.prefix ? `${value.scope}:${value.prefix}` : value.scope),
};

const QUOTE_LAYOUT: Entry<QuoteLayout> = {
  label: "Quote layout",
  type: "string",
  accepts: `A JSON object: "columns", the line table's columns between the description and the amount (${QUOTE_COLUMNS.join(", ")}); "sections", what prints under the parties, in order (${QUOTE_SECTIONS.join(", ")}; lines, the table and its totals, always prints); and "terms", the terms' words, up to ${TERMS_MAX} characters, line breaks kept. A key left out takes its default. Wording and layout, read live like quote_seller_details: every quote follows the next time it is opened or printed. Changed on a quote's page too (Layout, beside Print). The tax column, each line's own rate, prints anyway once the lines carry more than one rate. Default ${JSON.stringify(QUOTE_LAYOUT_DEFAULT)}: no tax column, no terms and no signature block.`,
  fallback: QUOTE_LAYOUT_DEFAULT,
  parse: (raw) => parseQuoteLayout(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => JSON.stringify(value),
};

const QUOTE_SELLER_DETAILS: Entry<string> = {
  label: "Seller details on quotes",
  type: "string",
  accepts:
    'The lines printed under the brand name at the top of every quote: the legal name, address, and registration and tax numbers a customer\'s accounts team asks for; say "Acme Instruments Ltd", "1 Example Street, Springfield" and "Company no. 01234567 · VAT 123456789", one per line. Line breaks are kept, up to 500 characters. One block for the whole workspace, so every brand\'s quotes carry the same lines. Wording, so it is read live like quote_tax_label: a correction reaches every quote the next time it is opened or printed, sent ones included; a PDF already saved keeps what it said. Blank (the default) prints nothing there.',
  fallback: "",
  parse: (raw) => {
    // A textarea posts CRLF and an agent LF. One spelling, so a break counts once towards the cap.
    const details = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
    if (details.length > 500) {
      throw new SettingsError(`Seller details are at most 500 characters, and these are ${details.length}.`);
    }
    return details;
  },
  serialize: (value) => value,
};

const CONTACT_PHOTO_AUTO_SCRAPE: Entry<boolean> = {
  label: "Find contact photos on company websites",
  type: "boolean",
  accepts: "yes or no. Opt-in background lookup of missing contact photos on public company team pages. Matches full names, respects robots rules, preserves existing photos and records the source. Reads up to five pages and ten images per company, with a seven-day retry cooldown. No vendor credits.",
  fallback: false,
  parse: (raw) => flag(raw, "Find contact photos on company websites"),
  serialize: (value) => String(value),
};

const BRAND_KIT_AUTO_SCRAPE: Entry<boolean> = {
  label: "Read a new company's brand kit from its website",
  type: "boolean",
  accepts:
    "yes or no. Whether a company that gains a website (created with one, or given one later) has its homepage read in the background for the logo, colours and fonts on its Brand kit card: up to twelve requests to that site, each naming this instance's address. No reads nothing unasked: the Scrape now / Refresh button on a company's Brand kit card still reads the site when somebody uses it, a kit already read stays as it is, and get_company_brand_kit; what a connected meeting tool co-brands meetings with; answers brandKit null for a company nobody has read. Yes (the default) is how every instance has behaved since brand kits shipped. Turning it back on does not catch up on the companies skipped meanwhile: scripts/backfill-brand-kits.ts queues every one with no kit, and Refresh re-reads one whose website changed.",
  // An install that would rather not fetch its customers' websites unasked turns it off.
  fallback: true,
  parse: (raw) => flag(raw, "Read a new company's brand kit from its website"),
  serialize: (value) => String(value),
};

const COMPANY_WEBSITE_FROM_EMAIL: Entry<boolean> = {
  label: "Fill in a company's website from its people's email addresses",
  type: "boolean",
  accepts:
    "yes or no. Whether a company with no website is given one from its people's work email addresses, so its logo can be read: only when every work address among its people uses one domain, that domain answers over HTTP, nobody at another company uses it and no other company has it as its website. Public and internet-provider mailboxes and this instance's own sign-in domains never count. The website is marked as filled in from email addresses on the company page and its timeline, and a person editing it replaces it. Yes, the default, uses only what the CRM already holds: nothing is sent anywhere except the company's own site, which the brand kit reads anyway.",
  fallback: true,
  parse: (raw) => flag(raw, "Fill in a company's website from its people's email addresses"),
  serialize: (value) => String(value),
};

const GRAVATAR_PHOTOS: Entry<boolean> = {
  label: "Look up contact photos on Gravatar",
  type: "boolean",
  accepts:
    "yes or no. Whether a contact with no photo is looked up on Gravatar by email address, from this server: Gravatar receives a SHA-256 hash of each address (never the address itself), answers with the photo its owner chose or with nothing, and a photo found is kept on the contact with Gravatar as its source. It also shows team members' Gravatar photos beside their names. No, the default, sends nothing to Gravatar and leaves people with no photo on their initials.",
  fallback: false,
  parse: (raw) => flag(raw, "Look up contact photos on Gravatar"),
  serialize: (value) => String(value),
};

/** A publishable key rides in image links every browser sees, so it is not a secret. */
function publishableKey(label: string, shape: RegExp, example: string) {
  return (raw: unknown) => {
    const key = String(raw ?? "").trim();
    if (key && !shape.test(key)) throw new SettingsError(`${label} looks like ${example}, and this is not one.`);
    return key;
  };
}

const BRANDFETCH_CLIENT_ID: Entry<string> = {
  label: "Brandfetch client ID",
  type: "string",
  accepts:
    "Your own Brandfetch Logo API client ID (free from Brandfetch's developer portal), or blank. Set, a company whose website gives no usable logo shows Brandfetch's logo for its domain instead of initials. Brandfetch's terms allow the logo only as a link embedded in the page, so each viewer's browser loads it from Brandfetch with this ID and this instance's address; Fennec never downloads or stores those images. Blank, the default, sends nothing to Brandfetch. Logos found earlier keep the link they were given; run the logo and photo backfill after changing it.",
  fallback: "",
  parse: publishableKey("A Brandfetch client ID", /^[A-Za-z0-9_-]{8,64}$/, "a run of letters and digits"),
  serialize: (value) => value,
};

const LOGO_DEV_KEY: Entry<string> = {
  label: "Logo.dev publishable key",
  type: "string",
  accepts:
    "Your own Logo.dev publishable key (pk_ followed by letters and digits), or blank. Used only when no Brandfetch client ID is set: a company whose website gives no usable logo shows Logo.dev's logo for its domain, loaded by each viewer's browser from Logo.dev, never downloaded or stored by Fennec. Logo.dev's free plan asks a commercial product for a link back to Logo.dev; a paid plan does not. Blank, the default, sends nothing to Logo.dev.",
  fallback: "",
  parse: publishableKey("A Logo.dev publishable key", /^pk_[A-Za-z0-9_-]{8,80}$/, "pk_ followed by letters and digits"),
  serialize: (value) => value,
};

const PARTNER_COMMISSION_POOL_PCT: Entry<number> = {
  label: "Partner commission pool",
  type: "number",
  accepts:
    "The sales-commission pool a referral partner's share is carved out of, as a percentage from 0 to 100 with up to two decimals. A deal's confirmed partner share can be at most this, the deal page shows what is left as the sales share (Pool 10% = 4% partner + 6% sales), and the share it suggests on a new deal is the pool split equally between the people partner_pool_split names. 0 means no pool: a share can be anything up to 100, no sales share is shown, and the suggestion is the partner's own standing rate. Read live, so a share already confirmed keeps its number while the sales share beside it follows the pool.",
  // No pool until an instance names one.
  fallback: 0,
  parse: (raw) => {
    const pct = String(raw ?? "").trim();
    // Refused rather than read as 0: a cleared box must not lift every cap to 100 by accident.
    if (!pct) throw new SettingsError("Name the pool as a percentage, like 20, or 0 for no pool.");
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(pct) || Number(pct) > 100) {
      throw new SettingsError(`“${pct}” is not a percentage between 0 and 100, like 20 or 12.5; 0 for no pool.`);
    }
    return Number(pct);
  },
  serialize: (value) => String(value),
};

const REFERRAL_PERIOD_MONTHS: Entry<number> = {
  label: "Referral commission period",
  type: "number",
  accepts:
    "How many months a referral partner earns commission on a client, counted from the date revenue was first collected: a whole number from 1 to 120. The period ends that many calendar months on, on the last day of the month where the start day does not exist (31 January plus one month ends on 28 or 29 February). Read live: a deal's end date, its payouts' past-period flags, and the windows and sentences on the partner portal all follow it. Default 12.",
  fallback: 12,
  parse: (raw) => {
    const n = Number(String(raw ?? "").trim());
    if (!Number.isInteger(n) || n < 1 || n > 120) {
      throw new SettingsError(`“${String(raw)}” is not a whole number of months between 1 and 120.`);
    }
    return n;
  },
  serialize: (value) => String(value),
};

const PARTNER_TERMS_NOTE: Entry<string> = {
  label: "Partner commission condition",
  type: "string",
  accepts:
    'The condition partners are told their commission runs under, as the end of the portal\'s sentence "Commission runs for N months from the date we first collect revenue, …" (N is referral_period_months), e.g. "as long as the partner agreement is in force". Up to 200 characters, without a full stop of its own: the sentence supplies it. Blank states the period alone. Wording, so it is read live: a correction reaches every partner on their next page.',
  // Blank states the period alone.
  fallback: "",
  parse: (raw) => {
    // It sits before the sentence's own full stop, so a typed one would print twice.
    const note = String(raw ?? "").trim().replace(/\.+$/, "").trim();
    if (note.length > 200) {
      throw new SettingsError(`A commission condition is at most 200 characters, and this one is ${note.length}.`);
    }
    return note;
  },
  serialize: (value) => value,
};

export const PARTNER_POOL_SPLITS = ["partner", "partner_and_owner", "partner_owner_and_head_of_sales"] as const;
export type PartnerPoolSplit = (typeof PARTNER_POOL_SPLITS)[number];

const PARTNER_POOL_SPLIT: Entry<PartnerPoolSplit> = {
  label: "Partner pool split",
  type: "string",
  accepts:
    "Who the commission pool (partner_commission_pool_pct) is split between, equally, when a new deal suggests the partner's share: partner (the default: the partner takes the whole pool), partner_and_owner (the partner and the partner's owner, who brought them: half each) or partner_owner_and_head_of_sales (as partner_and_owner plus the head of sales, a manager: a third each, or half each when the owner is a manager). Only the suggestion follows it: a share is confirmed by a person on every deal, and a confirmed one keeps its number. Changed on the pencil beside a deal's commission split too.",
  // The partner alone until a team says otherwise.
  fallback: "partner",
  parse: (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if ((PARTNER_POOL_SPLITS as readonly string[]).includes(value)) return value as PartnerPoolSplit;
    throw new SettingsError(`“${String(raw)}” is not a pool split: use ${PARTNER_POOL_SPLITS.join(", ")}.`);
  },
  serialize: (value) => value,
};

const PROSPECT_READY_WHEN = ["mobile", "email", "either", "both"] as const;
export type ProspectReadyWhen = (typeof PROSPECT_READY_WHEN)[number];

const PROSPECT_READY: Entry<ProspectReadyWhen> = {
  label: "Prospect ready to import when it has",
  type: "string",
  accepts:
    "What a Lusha prospect needs before it is ready to import: mobile (a mobile that is not do-not-call), email (an email that is not a personal one), either (one of them, the default) or both. The readiness prospect_import's onlyIfReady and lusha_person_lookup's importIfReady hold to, and the readiness verdict they return all follow it. Changed on the pencil beside it on Prospect from Lusha too.",
  // Either way of reaching the person until a team says more.
  fallback: "either",
  parse: (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if ((PROSPECT_READY_WHEN as readonly string[]).includes(value)) return value as ProspectReadyWhen;
    throw new SettingsError(`“${String(raw)}” is not a readiness rule: use ${PROSPECT_READY_WHEN.join(", ")}.`);
  },
  serialize: (value) => value,
};

const PAGES_OFF: Entry<string[]> = {
  label: "Switched-off pages",
  type: "string[]",
  accepts: `Comma-separated pages nobody sees, e.g. "partners, reports". Pages: ${PAGE_KEYS.join(", ")} (deals is Opportunities). A switched-off page leaves the sidebar and the Ctrl/Cmd K palette, and its address shows "This page is switched off" instead. Nothing is deleted: taking it off the list brings everything back. Background jobs and the MCP tools keep working, because this decides what people see, not what the instance does. Settings cannot be switched off. Blank (the default) shows every page. A module switched off for the workspace (disabled_modules) stays off whatever this says.`,
  fallback: [],
  parse: (raw) => parsePagesOff(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const WINBACK_DUE_DAYS_SETTING: Entry<number> = {
  label: "Win-back due within",
  type: "number",
  accepts:
    "How many days ahead a lost opportunity's win-back date counts as due: the win-back filter on Opportunities, and the call-back prompt on an opportunity's page. A whole number from 0 to 365. Default 14.",
  fallback: 14,
  parse: (raw) => wholeNumber(raw, "days", 0, 365),
  serialize: (value) => String(value),
};

// A manager changes this on Settings, Workspace.
const DISABLED_MODULES: Entry<OptionalModule[]> = {
  label: "Switched-off modules",
  type: "string[]",
  accepts: `Comma-separated optional modules switched off for the workspace, e.g. "partners, catalogue". Any of: ${OPTIONAL_MODULES.join(", ")}. A switched-off module is absent from the sidebar, refused at its routes, missing from the MCP tool list and stops its background work. Core (leads, deals, contacts, companies, tasks, reports) cannot be switched off. Blank means everything is on. Until somebody saves it, the server's DISABLED_MODULES stands.`,
  fallback: [],
  parse: (raw) => {
    const named = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[,\s]+/)).map((m) => m.trim()).filter(Boolean);
    const unknown = named.find((m) => !(OPTIONAL_MODULES as readonly string[]).includes(m) && !RETIRED_MODULES.includes(m));
    if (unknown) throw new SettingsError(`“${unknown}” is not an optional module. Any of: ${OPTIONAL_MODULES.join(", ")}.`);
    return OPTIONAL_MODULES.filter((m) => named.includes(m));
  },
  serialize: (value) => value.join(","),
};

const NEW_LEAD_ALERTS: Entry<boolean> = {
  label: "New-lead alerts",
  type: "boolean",
  accepts:
    "yes or no. Whether a lead arriving (a new inbound lead, a repeat enquiry folded onto an open one, a partner referral) pops up on the devices of the people who allowed notifications. No stops those pop-ups for everyone; the lead, its first-response task and the referral mail (referral_alert_email) are unchanged. Each person can also switch them off for themselves (set_my_alerts, or the alert's own button). Default yes.",
  fallback: true,
  parse: (raw) => flag(raw, "New-lead alerts"),
  serialize: (value) => String(value),
};

/** Channels a lead arrives by (`leads.source`), in the column's order. Blank is none, which is a choice. */
function leadChannels(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(/[,\s]+/);
  const picked = new Set<string>();
  for (const part of parts) {
    const channel = part.trim().toLowerCase();
    if (!channel) continue;
    if (!(contactSource.enumValues as readonly string[]).includes(channel)) {
      throw new SettingsError(`“${part.trim()}” is not a channel a lead arrives by. Use ${contactSource.enumValues.join(", ")}.`);
    }
    picked.add(channel);
  }
  return contactSource.enumValues.filter((channel) => picked.has(channel));
}

// A fresh install gives a reply task to people who asked (the website form and referrals), not to a CSV
// import, which is a list somebody already has.
const REPLY_TASK_SOURCES: Entry<string[]> = {
  label: "Reply task for new leads from",
  type: "string[]",
  accepts: `Comma-separated channels whose new leads get the first-response task (reply within first_response_business_days): any of ${contactSource.enumValues.join(", ")}, the channel the New lead form, create_lead and the website form record. Blank gives no new lead the task. A repeat enquiry on an open lead, a CSV import, LinkedIn or Lusha capture and a contact met in person never get one, whatever this says. Changed on a reply task's page too (the pencil on its SLA). Default "website, referral".`,
  fallback: ["website", "referral"],
  parse: leadChannels,
  serialize: (value) => value.join(","),
};

// How fast a new lead must be answered. The portal promises it too.
const FIRST_RESPONSE_BUSINESS_DAYS: Entry<number> = {
  label: "Reply to a new lead within",
  type: "number",
  accepts:
    "How many business days a new lead may wait for its first reply: a whole number from 1 to 10. The first-response task is due by the close of that business day (the working week, hours and holidays are the business clock's), its title says it, and the partner portal tells a partner when their referral will be answered by it. Tasks already made keep their due date. Changed on a reply task's page too (the pencil on its SLA). Default 1.",
  fallback: 1,
  parse: (raw) => wholeNumber(raw, "business days", 1, 10),
  serialize: (value) => String(value),
};

// Bastian, 2026-12-23 standup: a lead touched this many times with no reply
// auto-moves to Nurture, stays dormant for the period, then returns to the
// active list on its own. Ships OFF: the auto-park half is Bastian's to turn on;
// the time-based return runs regardless, so a lead parked by hand still comes
// back. Three knobs, all instance-configurable (set_setting + the Settings
// screen); LinkedIn touches count toward the threshold whatever outreach_channels says.
const NURTURE_AUTO_ENABLED: Entry<boolean> = {
  label: "Auto-nurture unanswered leads",
  type: "boolean",
  accepts:
    "yes or no. Whether a lead in a pre-reached stage (new or attempted) that has had nurture_after_touches outbound touches (calls, emails and LinkedIn messages) with no reply is moved to the Nurture stage on its own, to come back after nurture_period_months. No ships by default; turning it on starts the daily auto-park. A lead parked by hand still returns on its come-back date whatever this says. Default no.",
  fallback: false,
  parse: (raw) => flag(raw, "Auto-nurture unanswered leads"),
  serialize: (value) => String(value),
};

const NURTURE_AFTER_TOUCHES: Entry<number> = {
  label: "Nurture after touches",
  type: "number",
  accepts:
    "How many outbound touches (calls, emails and LinkedIn messages, counted since the lead last became active) with no reply move a lead to Nurture when nurture_auto_enabled is on: a whole number from 3 to 100. Default 15.",
  fallback: 15,
  parse: (raw) => wholeNumber(raw, "touches", 3, 100),
  serialize: (value) => String(value),
};

const NURTURE_PERIOD_MONTHS: Entry<number> = {
  label: "Nurture period",
  type: "number",
  accepts:
    "How many months a nurtured lead stays dormant before it returns to the active leads list on its own: a whole number from 1 to 24. The come-back date is set when the lead is parked; leads already parked keep theirs. Default 3.",
  fallback: 3,
  parse: (raw) => wholeNumber(raw, "months", 1, 24),
  serialize: (value) => String(value),
};

const NEW_LEAD_ALERT_SOURCES: Entry<string[]> = {
  label: "New-lead alerts for leads from",
  type: "string[]",
  accepts: `Comma-separated channels whose new leads, repeat enquiries and partner referrals pop up (new_lead_alerts and each person's own switch still apply): any of ${contactSource.enumValues.join(", ")}, as reply_task_sources reads them. Blank stops every new-lead pop-up, as new_lead_alerts no does. Changed beside your own alert switch too (the bell at the foot of the sidebar). Default "website, referral".`,
  fallback: ["website", "referral"],
  parse: leadChannels,
  serialize: (value) => value.join(","),
};

const PARTNER_LEAD_ALERTS: Entry<"everyone" | "admins" | "nobody"> = {
  label: "Partnership lead alerts",
  type: "string",
  accepts:
    "everyone, admins (the managers; the default) or nobody. Who gets a pop-up when somebody adds a partnership lead, by hand, over MCP or from a lead's page. A CSV import of partnership leads never pops up. Changed beside the new-lead alert switches too.",
  fallback: "admins",
  parse: (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if (value === "everyone" || value === "admins" || value === "nobody") return value;
    throw new SettingsError(`“${String(raw)}” is not who hears of a partnership lead: use everyone, admins (the managers) or nobody.`);
  },
  serialize: (value) => value,
};

/** In [min, max], or the refusal naming what it is. */
function wholeNumber(raw: unknown, what: string, min: number, max: number): number {
  const n = Number(String(raw ?? "").trim().replace(/%$/, ""));
  if (String(raw ?? "").trim() === "" || !Number.isInteger(n) || n < min || n > max) {
    throw new SettingsError(`“${String(raw)}” is not a whole number of ${what} from ${min} to ${max}.`);
  }
  return n;
}

// No rate until somebody sets one.
const EXPECTED_COMMISSION_PCT: Entry<number | null> = {
  label: "Expected commission",
  type: "number",
  accepts:
    "The percentage of the weighted pipeline the Overview's Expected commission card, sales_overview's totals[].commission, the Opportunities summary and each opportunity's page estimate: a whole number from 0 to 100, or blank for none. An estimate only; nothing is paid from it. Changed on the Overview card too (its pencil). Blank by default: the estimate is not shown until a rate is set.",
  fallback: null,
  parse: (raw) => (String(raw ?? "").trim() === "" ? null : wholeNumber(raw, "percent", 0, 100)),
  serialize: (value) => (value === null ? "" : String(value)),
};


const CONNECTED_CALL_SECONDS: Entry<number> = {
  label: "Conversation length",
  type: "number",
  accepts:
    "How many seconds of talk make a call a conversation when no person chose its outcome (no outcome, or only the phone system's pickup, call_connected): a whole number from 0 to 600. Shorter is an outreach attempt: ringing, a voicemail box and call screening pick up too. It decides every connected count, connect rate and talk time on the Overview, Reports, dashboards and the MCP reports, and which calls move a lead to Contacted. An outcome a person set is judged by itself, both ways. Read live, for calls already logged too. Changed on a dashboard's Connect rate card too (its pencil). Default 30.",
  fallback: CONNECTED_TALK_TIME_SEC,
  parse: (raw) => wholeNumber(raw, "seconds", 0, 600),
  serialize: (value) => String(value),
};

const MEETING_NOT_RECORDED_HOURS: Entry<number> = {
  label: "Meeting not recorded after",
  type: "number",
  accepts:
    "How many hours after its start a meeting nobody has given an outcome reads Not recorded (in red) on the lead's Meetings card, in the funnel and in reports, and is marked so by the calendar sweep: a whole number from 1 to 72. Changed on a lead's Meetings card too (its pencil). Default 4.",
  fallback: MEETING_TIMING_DEFAULTS.meetingNotRecordedHours,
  parse: (raw) => wholeNumber(raw, "hours", 1, 72),
  serialize: (value) => String(value),
};

const REBOOK_OVERDUE_DAYS: Entry<number> = {
  label: "Rebook overdue after",
  type: "number",
  accepts:
    "How many days after a missed meeting's next step was set to Rebook, with no new meeting booked, the lead reads Rebook overdue on its Meetings card and in the funnel's now lists: a whole number from 1 to 90. Changed on a lead's Meetings card too (its pencil). Default 14.",
  fallback: MEETING_TIMING_DEFAULTS.rebookOverdueDays,
  parse: (raw) => wholeNumber(raw, "days", 1, 90),
  serialize: (value) => String(value),
};

/** In minutes, the longest first; "at the due time" always follows. */
const TASK_REMINDER_MINUTES: Entry<number[]> = {
  label: "Task reminders",
  type: "string[]",
  accepts:
    'How many minutes before a task is due its owner gets a reminder pop-up, comma-separated, up to three, each a whole number from 1 to 1440, e.g. "60, 15". A pop-up at the due time always follows. Blank leaves only that one. Changed on a task\'s page too (the pencil beside its reminders). Default "60, 15".',
  fallback: [60, 15],
  parse: (raw) => {
    const parts = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[,\s]+/)).map((p) => p.trim()).filter(Boolean);
    const minutes = [...new Set(parts.map((p) => wholeNumber(p, "minutes", 1, 1440)))].sort((a, b) => b - a);
    if (minutes.length > 3) throw new SettingsError(`“${String(raw)}” is more than three reminders.`);
    return minutes;
  },
  serialize: (value) => value.join(","),
};

/** "LOW-HIGH", the first below the second, each 0 to 100: a score's cold and warm edges. */
function scoreBands(raw: unknown, what: string): { cold: number; warm: number } {
  const m = /^\s*(\d{1,3})\s*-\s*(\d{1,3})\s*$/.exec(String(raw ?? ""));
  if (!m || Number(m[1]) >= Number(m[2]) || Number(m[2]) > 100) {
    throw new SettingsError(`“${String(raw)}” is not two ${what} scores like 30-60, the first below the second, up to 100.`);
  }
  return { cold: Number(m[1]), warm: Number(m[2]) };
}

const DEAL_WARMTH_BANDS: Entry<{ cold: number; warm: number }> = {
  label: "Opportunity warmth bands",
  type: "string",
  accepts:
    'Two warmth scores "COLD-WARM", the first below the second, up to 100, e.g. "30-60". An open opportunity\'s warmth (0 to 100, from how recent and how frequent its activity is) below COLD reads cold, counts in Needs attention and fires the deal_warmth_dropped automation the night it crosses; from WARM it reads warm. Changed on the Opportunities page too (the pencil on its summary). Default "30-60".',
  fallback: WARMTH_BAND_DEFAULTS,
  parse: (raw) => scoreBands(raw, "warmth"),
  serialize: (value) => `${value.cold}-${value.warm}`,
};

const DEAL_STUCK_DAYS: Entry<number> = {
  label: "Opportunity stuck after",
  type: "number",
  accepts:
    "How many days an open opportunity may sit in one stage before it reads stuck and counts in Needs attention, for a stage with no days of its own (Settings, Pipelines, a stage's days before stuck): a whole number from 1 to 365. Changed on the Opportunities page too (the pencil on its summary). Default 30.",
  fallback: FOCUS_RULE_DEFAULTS.stuckDays,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

const DEAL_MOVED_DAYS: Entry<number> = {
  label: "Opportunity moved within",
  type: "number",
  accepts:
    "How many days back the Opportunities page's Moved tile and focus look: an opportunity created, moved or closed within them: a whole number from 1 to 90. Changed on the Opportunities page too (the pencil on its summary). Default 7.",
  fallback: FOCUS_RULE_DEFAULTS.movedDays,
  parse: (raw) => wholeNumber(raw, "days", 1, 90),
  serialize: (value) => String(value),
};

const DEAL_WARMTH_SCORE: Entry<DealWarmthWeights> = {
  label: "Opportunity warmth score",
  type: "string",
  accepts:
    'How an open opportunity\'s warmth (0 to 100) is made, four whole numbers "RECENCY, FADE_DAYS, FREQUENCY, TOUCHES", e.g. "70, 7, 30, 6": up to RECENCY points for its last activity, fading as RECENCY × e^(−idle days / FADE_DAYS) (after FADE_DAYS idle days about a third is left); plus up to FREQUENCY points, all of them for TOUCHES activities in the last 30 days. Capped at 100. The nightly recompute takes it; the cold and warm bands (deal_warmth_bands) read the score. Changed on the Opportunities page too (the pencil on its summary). Default "70, 7, 30, 6".',
  fallback: DEAL_WARMTH_WEIGHT_DEFAULTS,
  parse: (raw) => {
    const parts = String(raw ?? "").split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 4) throw new SettingsError(`“${String(raw)}” is not four whole numbers like 70, 7, 30, 6.`);
    return {
      recency: wholeNumber(parts[0], "points", 0, 100)!,
      fadeDays: wholeNumber(parts[1], "days", 1, 90)!,
      frequency: wholeNumber(parts[2], "points", 0, 100)!,
      touches: wholeNumber(parts[3], "activities", 1, 100)!,
    };
  },
  serialize: (w) => `${w.recency},${w.fadeDays},${w.frequency},${w.touches}`,
};

const DEAL_STAGE_AGE_SHOWN_DAYS: Entry<number> = {
  label: "Opportunity days in stage shown from",
  type: "number",
  accepts:
    "From how many days in one stage an open opportunity's card on the Opportunities page shows them: a whole number from 0 to 365 (0 shows them always). A stuck deal shows them whatever this says. Changed on the Opportunities page too (the pencil on its summary). Default 5.",
  fallback: STAGE_AGE_SHOWN_DEFAULT,
  parse: (raw) => wholeNumber(raw, "days", 0, 365),
  serialize: (value) => String(value),
};

const CLOSED_ON_BOARD_DAYS: Entry<number> = {
  label: "Closed opportunities shown for",
  type: "number",
  accepts:
    "How many days a won or lost opportunity stays in the Opportunities board's Won and Lost columns, and in list_deals without includeClosed: a whole number from 1 to 365. The Won and Lost filters still show every one. Changed on the board too (the Won or Lost column's ⋯). Default 30.",
  fallback: 30,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

const ENGAGEMENT_BANDS: Entry<{ warm: number; hot: number }> = {
  label: "Engagement bands",
  type: "string",
  accepts:
    'Two mailbox warmth scores "WARM-HOT", the first below the second, up to 100, e.g. "30-60". An account (Reports, Engagement) or a person (the mailbox panel on a record) scoring from HOT reads hot, from WARM warm, and below it cold. Changed on Reports\' Engagement tab too (the pencil on its bands). Default "30-60".',
  fallback: { warm: 30, hot: 60 },
  parse: (raw) => {
    const { cold, warm } = scoreBands(raw, "mailbox warmth");
    return { warm: cold, hot: warm };
  },
  serialize: (value) => `${value.warm}-${value.hot}`,
};

const ENGAGEMENT_SCORE: Entry<WarmthWeights> = {
  label: "Mailbox warmth score",
  type: "string",
  accepts:
    'How a mailbox warmth score (0 to 100) is made, four whole numbers "RECENCY, HALF_LIFE_DAYS, VOLUME, TWO_WAY", e.g. "60, 14, 30, 10": up to RECENCY points for the last message, halved every HALF_LIFE_DAYS idle days; up to VOLUME points, two a message in the last 90 days; and TWO_WAY points once mail went both ways. The score is capped at 100. Reports\' Engagement tab takes it at its next nightly recompute, a record\'s mailbox panel within 15 minutes. Changed on that tab too (the pencil on its bands). Default "60, 14, 30, 10".',
  fallback: WARMTH_WEIGHT_DEFAULTS,
  parse: (raw) => {
    const parts = String(raw ?? "").split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 4) throw new SettingsError(`“${String(raw)}” is not four whole numbers like 60, 14, 30, 10.`);
    const [recency, halfLifeDays, volume, twoWay] = [
      wholeNumber(parts[0], "points", 0, 100),
      wholeNumber(parts[1], "days", 1, 90),
      wholeNumber(parts[2], "points", 0, 100),
      wholeNumber(parts[3], "points", 0, 100),
    ];
    return { recency: recency!, halfLifeDays: halfLifeDays!, volume: volume!, twoWay: twoWay! };
  },
  serialize: (w) => `${w.recency},${w.halfLifeDays},${w.volume},${w.twoWay}`,
};

// The two lines the partner portal draws.

const PORTAL_CLOSING_SOON_DAYS: Entry<number> = {
  label: "Portal: windows closing soon",
  type: "number",
  accepts:
    "How many days before a referral's commission window ends the partner portal shows it as closing soon, counts it on the home screen and suggests introducing someone new: a whole number from 1 to 365. Changed on a partner's Portal access card too (its pencil). Default 60.",
  fallback: 60,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

/** Without one, an early step takes its lead stage's renamed word, else the portal's default. */
const PORTAL_STEP_WORDS: Entry<string[]> = {
  label: "Portal: step names",
  type: "string[]",
  accepts: `Comma-separated "step=Word" pairs, e.g. "discovery_held=Site survey done". Steps: ${LADDER_RUNGS.join(", ")}. A step left out reads its lead stage's own word where the stage is renamed (or the default pipeline's stage name for a later step), else the portal's default. Up to 40 characters a word. Blank uses those for every step.`,
  fallback: [],
  parse: (raw) => {
    const pairs = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",")).map((p) => p.trim()).filter(Boolean);
    const seen = new Set<string>();
    return pairs.map((pair) => {
      const at = pair.indexOf("=");
      const step = at < 0 ? pair : pair.slice(0, at).trim();
      const word = at < 0 ? "" : pair.slice(at + 1).trim();
      if (!(LADDER_RUNGS as readonly string[]).includes(step)) throw new SettingsError(`“${step}” is not a portal step. Steps: ${LADDER_RUNGS.join(", ")}.`);
      if (!word || word.length > 40 || /[=,]/.test(word)) throw new SettingsError(`Give ${step} a word of 1 to 40 characters, without "=" or ",".`);
      if (seen.has(step)) throw new SettingsError(`${step} is named twice.`);
      seen.add(step);
      return `${step}=${word}`;
    });
  },
  serialize: (value) => value.join(","),
};

const PORTAL_STALLED_DAYS: Entry<number> = {
  label: "Portal: referral stalled after",
  type: "number",
  accepts:
    "How many days an open referral may sit at one step before the partner portal marks it stalled and suggests asking about it (one on hold never is): a whole number from 1 to 365. Changed on a partner's Portal access card too (its pencil). Default 30.",
  fallback: 30,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

// Each set on the card that uses it.
const OUTREACH_CREDIT_DAYS: Entry<number> = {
  label: "Outreach credited for",
  type: "number",
  accepts:
    "How many days after an outreach touch an opportunity created on the same contact or company is credited to it, on the Outreach to pipeline cards and outreach_to_pipeline: a whole number from 1 to 365. Changed on the card too (its pencil). Default 30.",
  fallback: 30,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

// Changed on the card that shows each.
export interface DocumentViewWindows {
  /** A call to the person this many minutes after they opened it counts as rung. */
  callMinutes: number;
  /** Signed this many hours after the open counts as signed in time. */
  signHours: number;
  /** How far back Reports' Opened card and list_document_views look, in days. */
  days: number;
}
const DOCUMENT_VIEW_WINDOW_DEFAULTS: DocumentViewWindows = { callMinutes: 30, signHours: 24, days: 30 };

const DOCUMENT_VIEW_WINDOWS: Entry<DocumentViewWindows> = {
  label: "Document view windows",
  type: "string",
  accepts:
    'When a signer opening a document counts, three whole numbers "CALL_MINUTES, SIGN_HOURS, DAYS", e.g. "30, 24, 30": an outbound call to them within CALL_MINUTES (1 to 240) of the open counts as rung, a signature within SIGN_HOURS (1 to 336) as signed in time, and Reports\' Opened card and list_document_views look back DAYS (1 to 365). Changed on Reports\' Opened card too (its pencil). Default "30, 24, 30".',
  fallback: DOCUMENT_VIEW_WINDOW_DEFAULTS,
  parse: (raw) => {
    const parts = String(raw ?? "").split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 3) throw new SettingsError(`“${String(raw)}” is not three whole numbers like 30, 24, 30.`);
    return {
      callMinutes: wholeNumber(parts[0], "minutes", 1, 240),
      signHours: wholeNumber(parts[1], "hours", 1, 336),
      days: wholeNumber(parts[2], "days", 1, 365),
    };
  },
  serialize: (w) => `${w.callMinutes},${w.signHours},${w.days}`,
};

const PAPER_STALE_DAYS: Entry<number> = {
  label: "Agreement draft stale after",
  type: "number",
  accepts:
    "How many days a draft Fennec drew may sit unsent before it reads Stale on the opportunity's Agreements card and counts in list_deal_paper's preparedNeverSent: a whole number from 1 to 365. Changed on the Agreements card too (its pencil). Default 14.",
  fallback: 14,
  parse: (raw) => wholeNumber(raw, "days", 1, 365),
  serialize: (value) => String(value),
};

// A fresh install's agent posts none of these kinds until the team says how they begin.
const OUTBOUND_AGENT_POST_FORMATS: Entry<PostFormats> = {
  label: "How the outbound agent's posts begin",
  type: "string",
  accepts:
    'How the outbound agent\'s own posts in its Slack channel begin, by kind, three heads separated by semicolons "NIGHTLY; READOUT; PRESIT", e.g. "Agent ·; Weekly readout; Briefing": a bot post whose first line starts with NIGHTLY and then a weekday is its nightly summary, one starting with READOUT its weekly readout, and one starting with PRESIT a page on one lead. A space matches any run of spaces and a separator (·, • or |) any of the three. Each head at most 40 characters; a blank one is a kind it does not post, so its posts read as replies. outbound_agent_posts\' kinds follow. Changed beside the agent\'s Agent tag on Settings, People too (its pencil). Default: all three blank.',
  fallback: { nightly: "", readout: "", presit: "" },
  parse: (raw) => {
    const parts = String(raw ?? "").split(";").map((p) => p.replace(/\s+/g, " ").trim());
    if (parts.length !== 3) throw new SettingsError(`“${String(raw)}” is not three heads separated by semicolons, like Agent ·; Weekly readout; Briefing.`);
    const long = parts.find((p) => p.length > 40);
    if (long) throw new SettingsError(`“${long}” is longer than 40 characters.`);
    return { nightly: parts[0]!, readout: parts[1]!, presit: parts[2]! };
  },
  serialize: (f) => `${f.nightly};${f.readout};${f.presit}`,
};

/** In the order the Overview lists them. */
export const OUTREACH_CHANNELS = ["calls", "emails", "linkedin"] as const;
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number];

const OUTREACH_CHANNEL_LIST: Entry<OutreachChannel[]> = {
  label: "Outreach channels",
  type: "string[]",
  accepts:
    'Which outbound channels decide who counts as a person approached on the Overview, what its outreach per day adds up, what sales_overview\'s outreach.attempts adds up (a figure the Overview no longer shows), and which touches make a lead net-new (Net-new leads processed): any of calls, emails, linkedin, comma-separated, e.g. "calls" for a team whose outbound is the phone. Some teams lead with calls, some with email, some with LinkedIn. Every channel is still split into outreach, pipeline and unattributed and listed on the Overview and in sales_overview whatever this says. It is the outreach channel list\'s "Counts as outreach" by another name (Edit list… beside the channels in a lead\'s Log activity, or set_picklist_option outreach_channel role outreach): writing one writes the other. Default "calls, emails". At least one.',
  fallback: ["calls", "emails"],
  parse: (raw) => {
    const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(/[,\s]+/);
    const picked = new Set<string>();
    for (const part of parts) {
      const channel = part.trim().toLowerCase();
      if (!channel) continue;
      if (!(OUTREACH_CHANNELS as readonly string[]).includes(channel)) {
        throw new SettingsError(`“${part.trim()}” is not an outreach channel; use ${OUTREACH_CHANNELS.join(", ")}.`);
      }
      picked.add(channel);
    }
    if (picked.size === 0) throw new SettingsError("Pick at least one outreach channel.");
    return OUTREACH_CHANNELS.filter((channel) => picked.has(channel));
  },
  serialize: (value) => value.join(","),
};

const OVERVIEW_CARDS_OFF: Entry<string[]> = {
  label: "Switched-off Overview cards",
  type: "string[]",
  accepts: `Comma-separated Overview cards nobody sees, e.g. "outreachAttempts, leadProgress". Cards: ${OVERVIEW_CARD_KEYS.join(", ")} (outreachAttempts, connectRate, talkTime, avgCall, touchesBySide, outreachPeople and outreachPerDay sit inside outreach and go with it, and linkedin, LinkedIn's row, sits inside touchesBySide). It is half of the team's starting layout (overview_cards_order is the other half), which a manager sets on the Overview itself (Edit, then Save for Everyone) or with set_overview_layout scope everyone: what someone sees until they change their own Overview with Edit or set_overview_layout, which keeps theirs from then on. A hidden card's numbers stay in sales_overview. Default "${OVERVIEW_CARDS_OFF_DEFAULT.join(", ")}" (targets, pipeline, and outbound and lead-processing numbers); blank shows every card. A saved list names every card it hides, so a card added later shows until it is ticked off.`,
  fallback: OVERVIEW_CARDS_OFF_DEFAULT,
  parse: (raw) => parseOverviewCardsOff(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const OVERVIEW_CARDS_ORDER: Entry<string[]> = {
  label: "Overview widget order",
  type: "string[]",
  accepts: `Comma-separated Overview widgets in the order the team's starting layout draws them, e.g. "outreach, pipelineNow". Widgets: ${OVERVIEW_WIDGETS.join(", ")}; a card inside one (connectRate inside outreach, say) moves with it. A widget the list leaves out follows in its usual place. The other half of the starting layout is overview_cards_off; someone who changed their own Overview keeps their own order. Default "${OVERVIEW_WIDGETS.join(", ")}".`,
  fallback: OVERVIEW_WIDGETS,
  parse: (raw) => parseOverviewOrder(raw, (message) => { throw new SettingsError(message); }),
  serialize: (value) => value.join(","),
};

const OVERVIEW_CARDS_CONFIG: Entry<string> = {
  label: "Overview card settings",
  type: "string",
  accepts: `A JSON object of Overview card key to its settings, e.g. {"meetings": {"range": "this_week", "parts": ["sat", "toSit"]}}: title (a card with a heading), range (any period of the period menus, as run_report's presets but all_time, for a card that counts the page's dates, which then keeps its own), parts (its parts in the order drawn) and hidden (parts not shown; a part that is a card of its own is switched off with overview_cards_off), and limit (the rows a list holds). get_overview_layout lists each card's parts. The third half of the team's starting layout, set on the Overview itself (Edit, a card's Configure, Save for Everyone) or with set_overview_layout scope everyone. Default "{}": every card as it comes.`,
  fallback: "{}",
  parse: (raw) => {
    let value: unknown = raw;
    if (typeof raw === "string") {
      try {
        value = raw.trim() ? JSON.parse(raw) : {};
      } catch {
        throw new SettingsError("overview_cards_config is a JSON object of card key to its settings.");
      }
    }
    return JSON.stringify(parseOverviewCardConfigs(value, (message) => { throw new SettingsError(message); }));
  },
  serialize: (value) => value,
};

const RECORD_LAYOUT: Entry<string[]> = {
  label: "Record page layout",
  type: "string[]",
  accepts: `Comma-separated record page cards, "<record type>.<card>", each with a leading "-" to switch it off and "@<tab>" to put a side-column card in that tab, e.g. "-deal.forecast, -company.brandKit". Cards: ${RECORD_OBJECTS.flatMap((o) => RECORD_CARDS[o].map((c) => `${o}.${c.key}`)).join(", ")}. Entries that only switch cards off keep the page's order; name any card of a type plainly or give it a tab and that type's entries are its order, each column taking its own cards from it, a card left out going last. A tab name has at most ${TAB_NAME_MAX} characters; tabs split only the side column (about, details, customFields, stageTimes, company, people and the like), the cards with no tab staying above the strip. The card holding a record's Edit button (lead.about, contact.details, company.about, deal.details) stays on. A card whose module is off on the box stays away whatever this says; the header, the stage journey and the activity always show. It is what a record page's Edit layout saves for everyone (a person's own layout is set_record_layout scope me). Blank (the default) draws every card in the page's order.`,
  fallback: [],
  // Lenient on the way out, so a card a later release drops cannot blank every page; strict on the way in.
  parse: parseRecordLayout,
  serialize: (value) => value.join(","),
  check: (value) => checkRecordLayout(value, (message) => { throw new SettingsError(message); }),
};

const DEFAULT_PIPELINE: Entry<string> = {
  label: "Default pipeline",
  type: "string",
  accepts:
    'The slug of the pipeline this instance works out of, e.g. "sales". Its brand is the one every new lead, partnership lead and partner is filed under, however it arrives; the dashboard\'s stage panels read it; pipeline_by_stage defaults to it; and its stage names are the ones the partner portal shows for a deal\'s steps, and the won or lost stage wherever copy names one. It does not decide where a converted lead lands: the convert form offers every pipeline with the first one selected, and qualify_lead names its own. Settings → Pipelines (or list_pipelines) shows each one\'s slug, and a slug no pipeline has is refused. Blank (the default) takes the first pipeline, which is right for an instance that only has one. It never changes a deal already on another pipeline; /reports reads them all either way.',
  fallback: "",
  parse: (raw) => {
    const slug = String(raw ?? "").trim().toLowerCase();
    if (!slug) return "";
    if (!/^[a-z0-9-]{1,80}$/.test(slug)) {
      throw new SettingsError(`“${slug}” is not a pipeline slug; lowercase letters, numbers and hyphens.`);
    }
    return slug;
  },
  serialize: (value) => value,
};

const MISSED_CALL_BLOCKLIST: Entry<string[]> = {
  label: "Missed-call blocklist",
  type: "string[]",
  accepts:
    'Comma-separated phone numbers that never raise a call-back task, e.g. "+27 11 555 0000, 0800123456". Each is stored in its international form (+27115550000); one typed without "+" is read in this instance\'s dialling region (phone_region) first, so changing the region later can neither drop an entry nor point it at somebody else. An inbound line receives calls nobody wants (the recruiter who rings every Tuesday) and without this somebody switches the whole feature off to stop one caller. The call is still logged either way.',
  fallback: [],
  parse: (raw) => {
    const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
    const numbers: string[] = [];
    for (const part of parts) {
      const entry = part.trim();
      if (!entry) continue;
      // Refused rather than stored: an entry that is no phone number blocks nobody, and the operator would
      // believe the caller is handled.
      const e164 = normalizePhone(entry);
      if (!e164) {
        throw new SettingsError(`“${entry}” is not a phone number this instance can read.`);
      }
      // Stored as E.164: a national number means another person under another PHONE_REGION, while a "+" number
      // reads the same everywhere.
      if (!numbers.includes(e164)) numbers.push(e164);
    }
    if (numbers.length > 100) {
      throw new SettingsError("A hundred numbers is the most one blocklist can carry.");
    }
    return numbers;
  },
  serialize: (value) => value.join(","),
};

const THRESHOLD: Entry<number> = {
  label: "Company match sensitivity",
  type: "number",
  accepts: "A number above 0 and up to 1. Higher means two company names have to look more alike before they count as one.",
  fallback: 0.6,
  parse: (raw) => {
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(n) || n <= 0 || n > 1) throw new SettingsError("Threshold must be between 0 and 1.");
    return n;
  },
  serialize: (value) => String(value),
};

const CURRENCIES: Entry<string[]> = {
  label: "Currencies",
  type: "string[]",
  accepts: "One to ten three-letter ISO codes, comma-separated, e.g. \"USD, EUR, ZAR\". The default currency has to stay on the list.",
  fallback: [...FALLBACK_CURRENCIES],
  parse: (raw) => {
    const codes = currencyCodes(raw);
    if (codes.length === 0) throw new SettingsError("Name at least one currency, e.g. USD, EUR.");
    // Not a technical limit: past ten a currency <select> is a search problem.
    if (codes.length > 10) throw new SettingsError("Ten currencies is the most one workspace can carry.");
    return codes;
  },
  serialize: (value) => value.join(","),
  check: (value, current) => {
    // Never repoint the default silently: it changes what the next deal is worth without anybody asking.
    if (!value.includes(current.defaultCurrency)) {
      throw new SettingsError(
        `${current.defaultCurrency} is the default currency, so it has to stay on the list. Change the default first, then remove it.`,
      );
    }
  },
};

const DEFAULT_CURRENCY: Entry<string> = {
  label: "Default currency",
  type: "string",
  accepts: "One three-letter ISO code that is already on the currencies list, e.g. \"ZAR\".",
  fallback: FALLBACK_CURRENCY,
  parse: (raw) => {
    const [code] = currencyCodes(raw);
    if (!code) throw new SettingsError("Name the currency to default to, e.g. USD.");
    return code;
  },
  serialize: (value) => value,
  check: (value, current) => {
    if (!current.currencies.includes(value)) {
      throw new SettingsError(
        `${value} is not one of this workspace's currencies (${current.currencies.join(", ")}). Add it to the list first.`,
      );
    }
  },
};

/**
 * Not a setting: in Library whenever it is connected (`libraryPairIssue`), here otherwise.
 * `settleDocumentsHome` (modules/library/events.ts) keeps the `client_documents_in` row as the record of
 * what was last announced to Library.
 */
export type ClientDocumentsIn = "fennec" | "library";
export const clientDocumentsHome = (): ClientDocumentsIn => (libraryPairIssue() === null ? "library" : "fennec");

// Lead capture makes many companies that are not clients, so by default a company gets its space once it
// has an opportunity.
const CLIENT_SPACES_FOR = ["first_opportunity", "every_company", "none"] as const;
export type ClientSpacesFor = (typeof CLIENT_SPACES_FOR)[number];
const CLIENT_SPACES_FOR_ENTRY: Entry<ClientSpacesFor> = {
  label: "Which companies get a client space",
  type: "string",
  accepts:
    "first_opportunity (the default), every_company or none. While Vulpes Library is connected, client documents live there and Vulpes makes a client space for a company automatically: once it has an opportunity, as soon as it exists here, or never (a person or an agent can still make one in Vulpes, naming the company). Changing it announces the companies that now qualify; a space already made stays.",
  fallback: "first_opportunity",
  parse: (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!value) return "first_opportunity";
    if ((CLIENT_SPACES_FOR as readonly string[]).includes(value)) return value as ClientSpacesFor;
    throw new SettingsError(`“${String(raw)}” is not which companies get a client space: use first_opportunity, every_company or none.`);
  },
  serialize: (value) => value,
};

/**
 * One small read, because every company write asks: an import of thousands must not read every setting
 * once per row.
 */
export async function clientDocumentSettings(
  db: DbOrTx,
): Promise<{ clientDocumentsIn: ClientDocumentsIn; clientSpacesFor: ClientSpacesFor }> {
  const rows = await db
    .select({ key: appSettings.key, value: appSettings.value })
    .from(appSettings)
    .where(inArray(appSettings.key, ["client_spaces_for"]));
  const raw = (key: string) => rows.find((r) => r.key === key)?.value;
  const parsed = <T>(entry: Entry<T>, value: string | undefined): T => {
    if (value === undefined) return entry.fallback;
    try {
      return entry.parse(value);
    } catch {
      return entry.fallback;
    }
  };
  return {
    clientDocumentsIn: clientDocumentsHome(),
    clientSpacesFor: parsed(CLIENT_SPACES_FOR_ENTRY, raw("client_spaces_for")),
  };
}

const CONFIDENTIAL_DOCUMENTS_VISIBLE_TO: Entry<"everyone" | "admins"> = {
  label: "Who sees confidential documents",
  type: "string",
  accepts:
    "admins (the managers; the default) or everyone. Who can see a document marked confidential on a company or opportunity: admins leaves it out of everybody else's Documents cards and list_documents, and refuses their get_document, writes and downloads; everyone lets every member list, open and download it, as with every other record. A document is marked confidential by hand, or on arrival when its text holds something shaped like a password, key or token.",
  // Managers: a document is also marked confidential on arrival when it holds a password or a key.
  fallback: "admins",
  parse: (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!value) return "admins";
    if (value === "everyone" || value === "admins") return value;
    throw new SettingsError(`“${String(raw)}” is not who sees confidential documents: use everyone or admins (the managers).`);
  },
  serialize: (value) => value,
};

/**
 * The entries' types erased, so `setSetting` can look one up by key. Fixes the order: parse, then check
 * against the rest.
 */
function writable<T>(entry: Entry<T>) {
  return {
    label: entry.label,
    type: entry.type,
    accepts: entry.accepts,
    fallback: entry.fallback as SettingValue,
    encode: (raw: unknown, current: Settings): string => {
      const value = entry.parse(raw);
      entry.check?.(value, current);
      return entry.serialize(value);
    },
    /** A value as `getSettings` read it becomes the text `encode` would store. */
    serialize: (value: SettingValue): string => entry.serialize(value as T),
    /** Without the checks against the others (`storedSettingRefusal`). */
    parse: (raw: unknown): unknown => entry.parse(raw),
  };
}

const REGISTRY = {
  company_match_threshold: writable(THRESHOLD),
  currencies: writable(CURRENCIES),
  default_currency: writable(DEFAULT_CURRENCY),
  lead_sources: writable(LEAD_SOURCE_OPTIONS),
  company_sizes: writable(COMPANY_SIZE_OPTIONS),
  portal_show_deal_value: writable(PORTAL_SHOW_DEAL_VALUE),
  hidden_columns: writable(HIDDEN_COLUMNS),
  hidden_fields: writable(HIDDEN_FIELDS),
  required_fields: writable(REQUIRED_FIELDS),
  lead_stage_labels: writable(LEAD_STAGE_LABELS),
  lead_noun: writable(LEAD_NOUN),
  opportunity_noun: writable(OPPORTUNITY_NOUN),
  partner_noun: writable(PARTNER_NOUN),
  missed_call_blocklist: writable(MISSED_CALL_BLOCKLIST),
  partner_lead_form: writable(PARTNER_LEAD_FORM),
  referral_alert_email: writable(REFERRAL_ALERT_EMAIL),
  paper_templates: writable(PAPER_TEMPLATES),
  paper_fields: writable(PAPER_FIELDS),
  paper_subject_from_calls: writable(PAPER_SUBJECT_FROM_CALLS),
  calendar_lead_status: writable(CALENDAR_LEAD_STATUS),
  calendar_lead_status_from: writable(CALENDAR_LEAD_STATUS_FROM),
  calendar_lead_status_cap: writable(CALENDAR_LEAD_STATUS_CAP),
  discovery_meeting_title: writable(DISCOVERY_MEETING_TITLE),
  corsac_view_push: writable(CORSAC_VIEW_PUSH),
  corsac_view_push_unowned: writable(CORSAC_VIEW_PUSH_UNOWNED),
  document_open_email: writable(DOCUMENT_OPEN_EMAIL),
  delivery_owner: writable(DELIVERY_OWNER),
  default_pipeline: writable(DEFAULT_PIPELINE),
  quote_tax_pct: writable(QUOTE_TAX_PCT),
  quote_tax_label: writable(QUOTE_TAX_LABEL),
  fiscal_year_start_month: writable(FISCAL_YEAR_START_MONTH),
  date_format: writable(DATE_FORMAT),
  quote_seller_details: writable(QUOTE_SELLER_DETAILS),
  quote_numbering: writable(QUOTE_NUMBERING),
  quote_layout: writable(QUOTE_LAYOUT),
  contact_photo_auto_scrape: writable(CONTACT_PHOTO_AUTO_SCRAPE),
  brand_kit_auto_scrape: writable(BRAND_KIT_AUTO_SCRAPE),
  company_website_from_email: writable(COMPANY_WEBSITE_FROM_EMAIL),
  gravatar_photos: writable(GRAVATAR_PHOTOS),
  brandfetch_client_id: writable(BRANDFETCH_CLIENT_ID),
  logo_dev_key: writable(LOGO_DEV_KEY),
  partner_commission_pool_pct: writable(PARTNER_COMMISSION_POOL_PCT),
  referral_period_months: writable(REFERRAL_PERIOD_MONTHS),
  partner_terms_note: writable(PARTNER_TERMS_NOTE),
  partner_pool_split: writable(PARTNER_POOL_SPLIT),
  prospect_ready_when: writable(PROSPECT_READY),
  pages_off: writable(PAGES_OFF),
  disabled_modules: writable(DISABLED_MODULES),
  outreach_channels: writable(OUTREACH_CHANNEL_LIST),
  overview_cards_off: writable(OVERVIEW_CARDS_OFF),
  overview_cards_order: writable(OVERVIEW_CARDS_ORDER),
  overview_cards_config: writable(OVERVIEW_CARDS_CONFIG),
  record_layout: writable(RECORD_LAYOUT),
  new_lead_alerts: writable(NEW_LEAD_ALERTS),
  reply_task_sources: writable(REPLY_TASK_SOURCES),
  first_response_business_days: writable(FIRST_RESPONSE_BUSINESS_DAYS),
  nurture_auto_enabled: writable(NURTURE_AUTO_ENABLED),
  nurture_after_touches: writable(NURTURE_AFTER_TOUCHES),
  nurture_period_months: writable(NURTURE_PERIOD_MONTHS),
  new_lead_alert_sources: writable(NEW_LEAD_ALERT_SOURCES),
  partner_lead_alerts: writable(PARTNER_LEAD_ALERTS),
  expected_commission_pct: writable(EXPECTED_COMMISSION_PCT),
  connected_call_seconds: writable(CONNECTED_CALL_SECONDS),
  meeting_not_recorded_hours: writable(MEETING_NOT_RECORDED_HOURS),
  rebook_overdue_days: writable(REBOOK_OVERDUE_DAYS),
  task_reminder_minutes: writable(TASK_REMINDER_MINUTES),
  deal_warmth_bands: writable(DEAL_WARMTH_BANDS),
  deal_stuck_days: writable(DEAL_STUCK_DAYS),
  deal_moved_days: writable(DEAL_MOVED_DAYS),
  deal_warmth_score: writable(DEAL_WARMTH_SCORE),
  deal_stage_age_shown_days: writable(DEAL_STAGE_AGE_SHOWN_DAYS),
  winback_due_days: writable(WINBACK_DUE_DAYS_SETTING),
  closed_on_board_days: writable(CLOSED_ON_BOARD_DAYS),
  engagement_bands: writable(ENGAGEMENT_BANDS),
  engagement_score: writable(ENGAGEMENT_SCORE),
  portal_closing_soon_days: writable(PORTAL_CLOSING_SOON_DAYS),
  portal_stalled_days: writable(PORTAL_STALLED_DAYS),
  portal_step_words: writable(PORTAL_STEP_WORDS),
  outreach_credit_days: writable(OUTREACH_CREDIT_DAYS),
  document_view_windows: writable(DOCUMENT_VIEW_WINDOWS),
  paper_stale_days: writable(PAPER_STALE_DAYS),
  outbound_agent_post_formats: writable(OUTBOUND_AGENT_POST_FORMATS),
  confidential_documents_visible_to: writable(CONFIDENTIAL_DOCUMENTS_VISIBLE_TO),
  client_spaces_for: writable(CLIENT_SPACES_FOR_ENTRY),
};

export type SettingKey = keyof typeof REGISTRY;
/** A non-empty tuple, so `set_setting`'s `z.enum` is built from the registry itself. */
export const SETTING_KEYS = Object.keys(REGISTRY) as [SettingKey, ...SettingKey[]];

/** Keys an earlier Fennec had: a setup file may still carry one, and it is left out of what is applied. */
export const RETIRED_SETTING_KEYS: readonly string[] = [
  "document_kinds",
  "decision_topics",
  "coverage_bands",
  "default_dashboard",
  "engagement_quiet_days",
  "meeting_length_minutes",
  "win_rate_good_pct",
  "prediction_model",
  "prediction_temperature",
  "report_tabs_off",
  "winback_trend_months",
  "copilot",
];

/**
 * Settings that do something only while a module is on or an integration is configured. The settings pages
 * hide each section on the same predicates, and `buildServer` leaves them out of `list_settings` and
 * `set_setting`. A section gated on those pages belongs here too.
 */
export const MODULE_SETTINGS: Record<string, readonly SettingKey[]> = {
  documents: ["confidential_documents_visible_to", "client_spaces_for"],
  partners: [
    "portal_show_deal_value",
    "partner_lead_form",
    "referral_alert_email",
    "partner_commission_pool_pct",
    "referral_period_months",
    "partner_terms_note",
    "partner_lead_alerts",
    "partner_pool_split",
    "portal_step_words",
  ],
};
/**
 * The calendar syncs and the Arctic webhook all move a lead, so the key is listed under all three and
 * stays while any one is on.
 */
const CALENDAR_STATUS_SETTINGS: readonly SettingKey[] = [
  "calendar_lead_status",
  "calendar_lead_status_from",
  "calendar_lead_status_cap",
  "discovery_meeting_title",
];
export const INTEGRATION_SETTINGS: Record<string, readonly SettingKey[]> = {
  corsac_paper: ["paper_templates", "paper_fields", "paper_subject_from_calls"],
  corsac_activity: ["corsac_view_push", "corsac_view_push_unowned", "document_open_email"],
  // Only CloudTalk's webhook logs the unanswered inbound calls it filters.
  cloudtalk_webhook: ["missed_call_blocklist"],
  // Only Lusha's prospecting reads it.
  lusha: ["prospect_ready_when"],
  google: CALENDAR_STATUS_SETTINGS,
  microsoft: CALENDAR_STATUS_SETTINGS,
  arctic_webhook: CALENDAR_STATUS_SETTINGS,
};

/**
 * One query for all of them, with the code default wherever the table is silent or the stored text no
 * longer parses.
 */
export async function getSettings(db: DbOrTx): Promise<Settings> {
  const rows = await settingRows(db);
  const settings = settingsFrom(rows);
  // Every request reads settings, so this keeps the server's dates current (`common/date-format.ts`).
  rememberDateFormat(settings.dateFormat);
  // The business clock the instance chose, where the box does not say (`common/time-zone.ts`); where nobody
  // chose here, the company's own from Admin.
  const zone = rows.find((r) => r.key === "business_timezone")?.value;
  const region = rows.find((r) => r.key === "phone_region")?.value;
  const company = zone && region ? null : await workspaceProfile();
  rememberStoredTimeZone(zone ?? company?.timeZone);
  rememberStoredPhoneRegion(region ?? (company?.country && Object.hasOwn(PHONE_REGIONS, company.country) ? company.country : undefined));
  // Asked synchronously by the proxy, the guards and the worker.
  rememberSwitchedOffModules(rows.some((r) => r.key === "disabled_modules") ? settings.disabledModules : undefined);
  // The working week, hours and holidays.
  for (const [key, clock] of Object.entries(CLOCK_KEYS)) {
    if ("calendar" in clock) clock.remember(rows.find((r) => r.key === key)?.value);
  }
  return settings;
}

/**
 * `lead_stage_labels` is read from the lead stage list: a pair for each stage whose word is not its
 * shipped one. The list is read whole and filtered here: a few dozen rows.
 */
async function settingRows(db: DbOrTx): Promise<Array<{ key: string; value: string }>> {
  const [stored, items, rules] = await Promise.all([
    db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings),
    db.select({ list: optionListItems.list, key: optionListItems.key, label: optionListItems.label, role: optionListItems.role, position: optionListItems.position }).from(optionListItems),
    db.select({ event: notificationRules.event, audience: notificationRules.audience, enabled: notificationRules.enabled }).from(notificationRules),
  ]);
  // In list order, the same every time: an UPDATE moves a row on disk.
  items.sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
  let rows = [...stored, ...alertRows(rules)];
  // outreach_channels is read from the outreach channel list's roles.
  const counted = items.filter((i) => i.list === "outreach_channel" && i.role === "outreach" && i.key in OUTREACH_COUNTED_KEYS);
  if (counted.length) {
    const value = counted.map((i) => OUTREACH_COUNTED_KEYS[i.key as keyof typeof OUTREACH_COUNTED_KEYS]).join(",");
    rows = [...rows.filter((r) => r.key !== "outreach_channels"), { key: "outreach_channels", value }];
  }
  const stages = items.filter((i) => i.list === "lead_stage");
  // No list yet is an older database, or a test's table of settings alone: the stored pairs stand.
  if (stages.length === 0) return rows;
  const renamed = stages.filter((i) => i.label !== defaultStageLabel(i.key)).map((i) => `${i.key}=${i.label}`);
  return [...rows.filter((r) => r.key !== "lead_stage_labels"), { key: "lead_stage_labels", value: renamed.join(",") }];
}

/**
 * The two alert settings are other names of the notification rules, read after the stored rows so they
 * win. A rule telling the owner, which the setting has no word for, leaves the stored row.
 */
function alertRows(rules: ReadonlyArray<{ event: string; audience: string; enabled: boolean }>): Array<{ key: string; value: string }> {
  const lead = rules.find((r) => r.event === "new_lead");
  const partner = rules.find((r) => r.event === "partner_lead");
  const partnerWord = partner && (!partner.enabled ? "nobody" : partner.audience !== "owner" ? partner.audience : null);
  return [
    ...(lead ? [{ key: "new_lead_alerts", value: String(lead.enabled) }] : []),
    ...(partnerWord ? [{ key: "partner_lead_alerts", value: partnerWord }] : []),
  ];
}

/**
 * The box's variable wins, else the instance's own row. Read synchronously everywhere, so the row is
 * remembered by each settings read rather than awaited.
 */
const CLOCK_KEYS = {
  business_timezone: {
    variable: "BUSINESS_TIMEZONE",
    parse: (raw: unknown) => {
      const name = String(raw ?? "").trim();
      if (!name || resolveTimeZone(name) !== name) {
        throw new SettingsError(`“${name}” is not a time zone name. Use an IANA name such as Africa/Johannesburg, Europe/London or UTC.`);
      }
      return name;
    },
    remember: rememberStoredTimeZone,
  },
  phone_region: {
    variable: "PHONE_REGION",
    parse: (raw: unknown) => {
      const code = String(raw ?? "").trim().toUpperCase();
      if (!Object.hasOwn(PHONE_REGIONS, code)) {
        throw new SettingsError(`“${String(raw ?? "")}” is not a dialling region. One of: ${Object.keys(PHONE_REGIONS).join(", ")}.`);
      }
      return code;
    },
    remember: rememberStoredPhoneRegion,
  },
  // The box's variable still wins.
  business_week: {
    variable: "BUSINESS_WEEK",
    calendar: true,
    parse: (raw: unknown) => {
      const days = parseBusinessWeek(Array.isArray(raw) ? raw.join(",") : raw);
      if (!days) throw new SettingsError(`“${String(raw ?? "")}” is not a working week. Name the days, e.g. "mon-fri", "sun-thu" or "1,2,3,4,5" (0 is Sunday).`);
      return days.join(",");
    },
    remember: (value: string | undefined) => rememberStoredCalendar("BUSINESS_WEEK", value),
  },
  business_hours: {
    variable: "BUSINESS_HOURS",
    calendar: true,
    parse: (raw: unknown) => {
      const hours = parseBusinessHours(String(raw ?? ""));
      if (!hours) throw new SettingsError(`“${String(raw ?? "")}” is not working hours. Use HH:MM-HH:MM on a 24-hour clock, start before end, e.g. 09:00-18:00.`);
      return `${hours.start}-${hours.end}`;
    },
    remember: (value: string | undefined) => rememberStoredCalendar("BUSINESS_HOURS", value),
  },
  business_holidays: {
    variable: "BUSINESS_HOLIDAYS",
    calendar: true,
    parse: (raw: unknown) => {
      const dates = parseHolidays(Array.isArray(raw) ? raw.join(",") : String(raw ?? ""));
      if (!dates) throw new SettingsError(`“${String(raw ?? "")}” are not holidays. List YYYY-MM-DD dates that exist, e.g. 2026-12-25, 2027-01-01.`);
      return dates.toSorted().join(",");
    },
    remember: (value: string | undefined) => rememberStoredCalendar("BUSINESS_HOLIDAYS", value),
  },
  // The day a week starts on in reports and calendars, apart from the days it works.
  business_week_start: {
    variable: "BUSINESS_WEEK_START",
    calendar: true,
    parse: (raw: unknown) => {
      const day = parseWeekStart(raw);
      if (day === null) throw new SettingsError(`“${String(raw ?? "")}” is not a day. Name one, e.g. "sun" or "mon", or a number (0 is Sunday).`);
      return String(day);
    },
    remember: rememberWeekStart,
  },
} as const;
type ClockKey = keyof typeof CLOCK_KEYS;
const isClockKey = (key: string): key is ClockKey => Object.hasOwn(CLOCK_KEYS, key);

/**
 * null when it can be. The parse a write runs, without the checks against the others, because a file's
 * keys arrive together.
 */
export function storedSettingRefusal(key: string, value: string): string | null {
  try {
    if (isClockKey(key)) CLOCK_KEYS[key].parse(value);
    else if (Object.hasOwn(REGISTRY, key)) REGISTRY[key as SettingKey].parse(value);
    else return `${key} is not a setting.`;
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function setClock(tx: DbOrTx, key: ClockKey, rawValue: unknown, actorUserId: string): Promise<void> {
  const clock = CLOCK_KEYS[key];
  if (process.env[clock.variable]?.trim()) {
    throw new SettingsError(`${key} is set on the box (${clock.variable}), so it is changed there and the service restarted.`);
  }
  const value = clock.parse(rawValue);
  const [before] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  await tx
    .insert(appSettings)
    .values({ key, value, updatedBy: actorUserId })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date(), updatedBy: actorUserId } });
  await writeAudit(tx, {
    actorUserId,
    action: `settings.${key}`,
    entityType: "app_settings",
    entityId: key,
    before: { value: before?.value ?? null },
    after: { value },
  });
  clock.remember(value);
}

/** For a caller that also asks which keys are stored. */
export function settingsFrom(rows: ReadonlyArray<{ key: string; value: string }>): Settings {
  const stored = new Map(rows.map((r) => [r.key, r.value]));

  const read = <T>(key: SettingKey, entry: Entry<T>): T => {
    const raw = stored.get(key);
    if (raw === undefined) return entry.fallback;
    try {
      return entry.parse(raw);
    } catch {
      return entry.fallback;
    }
  };

  const currencies = read("currencies", CURRENCIES);
  const preferred = read("default_currency", DEFAULT_CURRENCY);
  return {
    companyMatchThreshold: read("company_match_threshold", THRESHOLD),
    currencies,
    // Only a hand-edited row gets here. The first configured currency, since the code default may not be on
    // the list at all.
    defaultCurrency: currencies.includes(preferred) ? preferred : (currencies[0] ?? FALLBACK_CURRENCY),
    leadSources: read("lead_sources", LEAD_SOURCE_OPTIONS),
    companySizes: read("company_sizes", COMPANY_SIZE_OPTIONS),
    portalShowDealValue: read("portal_show_deal_value", PORTAL_SHOW_DEAL_VALUE),
    hiddenColumns: read("hidden_columns", HIDDEN_COLUMNS),
    hiddenFields: read("hidden_fields", HIDDEN_FIELDS),
    requiredFields: read("required_fields", REQUIRED_FIELDS),
    leadStageLabels: read("lead_stage_labels", LEAD_STAGE_LABELS),
    leadNoun: read("lead_noun", LEAD_NOUN),
    opportunityNoun: read("opportunity_noun", OPPORTUNITY_NOUN),
    partnerNoun: read("partner_noun", PARTNER_NOUN),
    missedCallBlocklist: read("missed_call_blocklist", MISSED_CALL_BLOCKLIST),
    partnerLeadForm: read("partner_lead_form", PARTNER_LEAD_FORM),
    referralAlertEmail: read("referral_alert_email", REFERRAL_ALERT_EMAIL),
    paperTemplates: read("paper_templates", PAPER_TEMPLATES),
    paperFields: read("paper_fields", PAPER_FIELDS),
    paperSubjectFromCalls: read("paper_subject_from_calls", PAPER_SUBJECT_FROM_CALLS),
    calendarLeadStatus: read("calendar_lead_status", CALENDAR_LEAD_STATUS),
    calendarLeadStatusFrom: read("calendar_lead_status_from", CALENDAR_LEAD_STATUS_FROM),
    calendarLeadStatusCap: read("calendar_lead_status_cap", CALENDAR_LEAD_STATUS_CAP),
    discoveryMeetingTitle: read("discovery_meeting_title", DISCOVERY_MEETING_TITLE),
    corsacViewPush: read("corsac_view_push", CORSAC_VIEW_PUSH),
    corsacViewPushUnowned: read("corsac_view_push_unowned", CORSAC_VIEW_PUSH_UNOWNED),
    documentOpenEmail: read("document_open_email", DOCUMENT_OPEN_EMAIL),
    deliveryOwner: read("delivery_owner", DELIVERY_OWNER),
    defaultPipeline: read("default_pipeline", DEFAULT_PIPELINE),
    quoteTaxPct: read("quote_tax_pct", QUOTE_TAX_PCT),
    quoteTaxLabel: read("quote_tax_label", QUOTE_TAX_LABEL),
    fiscalYearStartMonth: read("fiscal_year_start_month", FISCAL_YEAR_START_MONTH),
    dateFormat: read("date_format", DATE_FORMAT),
    quoteSellerDetails: read("quote_seller_details", QUOTE_SELLER_DETAILS),
    quoteNumbering: read("quote_numbering", QUOTE_NUMBERING),
    quoteLayout: read("quote_layout", QUOTE_LAYOUT),
    contactPhotoAutoScrape: read("contact_photo_auto_scrape", CONTACT_PHOTO_AUTO_SCRAPE),
    brandKitAutoScrape: read("brand_kit_auto_scrape", BRAND_KIT_AUTO_SCRAPE),
    companyWebsiteFromEmail: read("company_website_from_email", COMPANY_WEBSITE_FROM_EMAIL),
    gravatarPhotos: read("gravatar_photos", GRAVATAR_PHOTOS),
    brandfetchClientId: read("brandfetch_client_id", BRANDFETCH_CLIENT_ID),
    logoDevKey: read("logo_dev_key", LOGO_DEV_KEY),
    partnerCommissionPoolPct: read("partner_commission_pool_pct", PARTNER_COMMISSION_POOL_PCT),
    referralPeriodMonths: read("referral_period_months", REFERRAL_PERIOD_MONTHS),
    partnerTermsNote: read("partner_terms_note", PARTNER_TERMS_NOTE),
    partnerPoolSplit: read("partner_pool_split", PARTNER_POOL_SPLIT),
    prospectReadyWhen: read("prospect_ready_when", PROSPECT_READY),
    pagesOff: read("pages_off", PAGES_OFF),
    // No row yet: the box's DISABLED_MODULES, until the first save.
    disabledModules: stored.has("disabled_modules")
      ? read("disabled_modules", DISABLED_MODULES)
      : OPTIONAL_MODULES.filter((m) => environmentModuleNames().includes(m)),
    outreachChannels: read("outreach_channels", OUTREACH_CHANNEL_LIST),
    overviewCardsOff: read("overview_cards_off", OVERVIEW_CARDS_OFF),
    overviewCardsOrder: read("overview_cards_order", OVERVIEW_CARDS_ORDER),
    overviewCardsConfig: read("overview_cards_config", OVERVIEW_CARDS_CONFIG),
    recordLayout: read("record_layout", RECORD_LAYOUT),
    newLeadAlerts: read("new_lead_alerts", NEW_LEAD_ALERTS),
    replyTaskSources: read("reply_task_sources", REPLY_TASK_SOURCES),
    firstResponseBusinessDays: read("first_response_business_days", FIRST_RESPONSE_BUSINESS_DAYS),
    nurtureAutoEnabled: read("nurture_auto_enabled", NURTURE_AUTO_ENABLED),
    nurtureAfterTouches: read("nurture_after_touches", NURTURE_AFTER_TOUCHES),
    nurturePeriodMonths: read("nurture_period_months", NURTURE_PERIOD_MONTHS),
    newLeadAlertSources: read("new_lead_alert_sources", NEW_LEAD_ALERT_SOURCES),
    partnerLeadAlerts: read("partner_lead_alerts", PARTNER_LEAD_ALERTS),
    expectedCommissionPct: read("expected_commission_pct", EXPECTED_COMMISSION_PCT),
    connectedCallSeconds: read("connected_call_seconds", CONNECTED_CALL_SECONDS),
    meetingNotRecordedHours: read("meeting_not_recorded_hours", MEETING_NOT_RECORDED_HOURS),
    rebookOverdueDays: read("rebook_overdue_days", REBOOK_OVERDUE_DAYS),
    taskReminderMinutes: read("task_reminder_minutes", TASK_REMINDER_MINUTES),
    dealWarmthBands: read("deal_warmth_bands", DEAL_WARMTH_BANDS),
    dealStuckDays: read("deal_stuck_days", DEAL_STUCK_DAYS),
    dealMovedDays: read("deal_moved_days", DEAL_MOVED_DAYS),
    dealWarmthScore: read("deal_warmth_score", DEAL_WARMTH_SCORE),
    dealStageAgeShownDays: read("deal_stage_age_shown_days", DEAL_STAGE_AGE_SHOWN_DAYS),
    winbackDueDays: read("winback_due_days", WINBACK_DUE_DAYS_SETTING),
    closedOnBoardDays: read("closed_on_board_days", CLOSED_ON_BOARD_DAYS),
    engagementBands: read("engagement_bands", ENGAGEMENT_BANDS),
    engagementScore: read("engagement_score", ENGAGEMENT_SCORE),
    portalClosingSoonDays: read("portal_closing_soon_days", PORTAL_CLOSING_SOON_DAYS),
    portalStalledDays: read("portal_stalled_days", PORTAL_STALLED_DAYS),
    portalStepWords: read("portal_step_words", PORTAL_STEP_WORDS),
    outreachCreditDays: read("outreach_credit_days", OUTREACH_CREDIT_DAYS),
    documentViewWindows: read("document_view_windows", DOCUMENT_VIEW_WINDOWS),
    paperStaleDays: read("paper_stale_days", PAPER_STALE_DAYS),
    outboundAgentPostFormats: read("outbound_agent_post_formats", OUTBOUND_AGENT_POST_FORMATS),
    confidentialDocumentsVisibleTo: read("confidential_documents_visible_to", CONFIDENTIAL_DOCUMENTS_VISIBLE_TO),
    clientDocumentsIn: clientDocumentsHome(),
    clientSpacesFor: read("client_spaces_for", CLIENT_SPACES_FOR_ENTRY),
  };
}

/** Everything needed to set it without guessing. */
/** null only for a number nobody has set (expected_commission_pct). */
type SettingValue = number | boolean | string | string[] | null;

interface SettingRow {
  key: string;
  label: string;
  value: SettingValue;
  /** Send a new one as `accepts` describes: a list as one comma-separated string. */
  type: "number" | "boolean" | "string" | "string[]";
  /**
   * What the key reads as with no stored row, or one that no longer parses. A fresh install stores its own
   * for the keys `scripts/bootstrap.mjs` writes.
   */
  default: SettingValue;
  /** One sentence describing a valid value. */
  accepts: string;
  /**
   * `workspace` is a row in `app_settings`, written by `set_setting`. `environment` is a variable on the
   * box: visible here, changed by editing the file and restarting.
   */
  source: "workspace" | "environment";
  /** For `environment` rows, the variable to set. */
  variable?: string;
}

/**
 * So `set_setting`'s schema accepts them and `setSetting` can say which variable to set. A test holds this
 * and `environmentSettings` together.
 */
export const ENVIRONMENT_SETTING_KEYS = [
  "business_timezone",
  "business_week",
  "business_hours",
  "business_holidays",
  "business_week_start",
  "phone_region",
  "allowed_email_domains",
] as const;

/**
 * Read-only here and listed on purpose, with the variable to set. Do not move them into the table:
 * `businessTimeZone()` and `phoneRegion()` are read synchronously by pure code, and an async read would
 * reach every date calculation and dedup key. The clock keys may also be a row (`setClock`), remembered by
 * every settings read.
 */
function environmentSettings(): SettingRow[] {
  const hours = businessHours();
  const ignored = ignoredEmailDomains();
  return [
    // With the documents module only, like its settings.
    ...(features.module("documents")
      ? [
          {
            key: "client_documents_in",
            label: "Where client documents live",
            value: clientDocumentsHome(),
            type: "string" as const,
            default: "fennec",
            accepts:
              "Not a setting any more: library while Vulpes Library is connected to this Fennec (LIBRARY_FENNEC_SECRET, LIBRARY_ORIGIN and a sign-in domain on the box), fennec otherwise. In library, each client has its client space in Vulpes, new documents are saved there, and move_documents_to_library moves the ones still here; retired ones, and ones holding what looks like a credential, stay here and are read here by whoever could read them.",
            source: "environment" as const,
            variable: "LIBRARY_FENNEC_SECRET",
          },
        ]
      : []),
    {
      key: "business_timezone",
      label: "Business timezone",
      value: businessTimeZone(),
      type: "string",
      default: FALLBACK_TIME_ZONE,
      accepts:
        "An IANA zone name, e.g. Africa/Johannesburg. Decides task due dates, SLA deadlines, the day nightly jobs bucket by, and the zone every date in the UI is shown in. Where BUSINESS_TIMEZONE is not set on the box, set_setting (or the Overview's banner, or Settings) stores it on the instance; a change moves what is computed afterwards, not dates already stored. UTC until somebody chooses.",
      source: process.env.BUSINESS_TIMEZONE?.trim() ? "environment" : "workspace",
      variable: "BUSINESS_TIMEZONE",
    },
    {
      key: "business_week",
      label: "Working week",
      value: businessWeek().join(","),
      type: "string",
      default: FALLBACK_BUSINESS_WEEK.join(","),
      accepts:
        'The days the business works, as weekday numbers (0 Sunday … 6 Saturday) or names, e.g. "mon-fri" or "sun-thu" for a Sunday to Thursday week; stored as numbers, "0,1,2,3,4". A day off it is closed like a public holiday: no first-response SLA, close-of-business or N-business-day due date falls on it, the working-hours pop-ups wait, and reports average over the days it works and shade the rest. The day a week starts on is business_week_start. Where BUSINESS_WEEK is not set on the box, set_setting (or the Overview\'s business clock, a task\'s due date pencil, or Settings) stores it on the instance; a change moves what is computed afterwards, not dates already stored. Default Monday to Friday.',
      source: process.env.BUSINESS_WEEK?.trim() ? "environment" : "workspace",
      variable: "BUSINESS_WEEK",
    },
    {
      key: "business_hours",
      label: "Working hours",
      value: `${hours.start}-${hours.end}`,
      type: "string",
      default: FALLBACK_BUSINESS_HOURS,
      accepts:
        "HH:MM-HH:MM on a 24-hour clock in the business timezone, start before end (e.g. 09:00-20:00; the days are business_week, public holidays business_holidays). Decides when the missed-call, document-view and signed closing agreement pop-ups wait for the next opening, when the morning task digest goes out (an hour before the start, 00:00 for a start before 01:00; every other pop-up rings when it happens), the close-of-business deadline on missed calls and prepared agreements, and the first-response SLA. Where BUSINESS_HOURS is not set on the box, set_setting (or the Overview's business clock, a task's due date pencil, or Settings) stores it on the instance.",
      source: process.env.BUSINESS_HOURS?.trim() ? "environment" : "workspace",
      variable: "BUSINESS_HOURS",
    },
    {
      key: "business_holidays",
      label: "Public holidays",
      value: businessHolidays(),
      type: "string[]",
      default: [],
      accepts:
        "Comma-separated YYYY-MM-DD dates on the business calendar, e.g. \"2026-12-25, 2027-01-01\". Each is closed like a " +
        "day off the working week: no first-response SLA, close-of-business deadline or N-business-day due date falls on it, " +
        "and the working-hours pop-ups wait for the next opening. Dates do not recur: list each year's. A " +
        "change applies to what is computed afterwards; due dates and sends already scheduled keep theirs. Where " +
        "BUSINESS_HOLIDAYS is not set on the box, set_setting (or the Overview's business clock, a task's due date pencil, or Settings) stores it on the instance; blank is none.",
      source: process.env.BUSINESS_HOLIDAYS?.trim() ? "environment" : "workspace",
      variable: "BUSINESS_HOLIDAYS",
    },
    {
      key: "business_week_start",
      label: "Week starts on",
      value: weekStartDay(),
      type: "number",
      default: FALLBACK_WEEK_START,
      accepts:
        'The day a week starts on, as a weekday number (0 Sunday … 6 Saturday) or a name, e.g. "sun"; stored as the number. ' +
        "Decides where every week begins: this week and last week in every period menu, a report grouped by week, the weekly " +
        "trends and calling targets, the calendar view of a list and the date picker. Which days are worked is business_week. " +
        "Where BUSINESS_WEEK_START is not set on the box, set_setting (or Settings, Business clock) stores it on the instance; " +
        "a change moves what is computed afterwards. Default 1, Monday.",
      source: process.env.BUSINESS_WEEK_START?.trim() ? "environment" : "workspace",
      variable: "BUSINESS_WEEK_START",
    },
    {
      key: "phone_region",
      label: "Dialling region",
      value: phoneRegion().code,
      type: "string",
      default: FALLBACK_PHONE_REGION,
      accepts: `One of: ${Object.keys(PHONE_REGIONS).join(", ")} (US and CA share the North American plan). The country a bare national number is read as; it decides a stored identity, so changing it needs scripts/renormalize-phones.ts afterwards. Re-save missed_call_blocklist BEFORE changing it, so an entry saved without its "+" is rewritten under the region it was typed for. Where PHONE_REGION is not set on the box, set_setting (or the Overview's banner, or Settings) stores it on the instance. NONE until somebody chooses: no number is read as national.`,
      source: process.env.PHONE_REGION?.trim() ? "environment" : "workspace",
      variable: "PHONE_REGION",
    },
    {
      key: "allowed_email_domains",
      label: "Sign-in domains",
      value: allowedEmailDomains(),
      type: "string[]",
      // Empty admits nobody by domain. It is the admission rule of Fennec's own Google and Microsoft doors;
      // Codefox Admin admits on its own grant. A listed public mail domain is dropped, and the sentence names
      // it.
      default: [],
      accepts:
        "Comma-separated email domains, e.g. \"client.com, client.co.za\". A verified Google or " +
        "Microsoft account on one of these becomes a member on first sign-in (Microsoft sign-in also " +
        "admits a directory listed on ENTRA_ALLOWED_TENANTS outright). The same list also decides which mail the mailbox sync " +
        "counts as internal. Public mail domains such as gmail.com and outlook.com never count, " +
        "even listed. Blank admits nobody by domain; invited people, existing members and the " +
        "first owner (SEED_OWNER_EMAIL) still sign in with Google or Microsoft, and no mail counts as internal. " +
        "Off the listed domains those people sign in at their own address only from a Google " +
        "Workspace account or a Gmail address. While CODEFOX_AUTH_ISSUER is set nobody joins by " +
        "domain: Foxden Admin admits on its own grant, and the list still decides internal mail " +
        "and who counts as a colleague." +
        (ignored.length > 0 ? ` Listed but ignored on this instance: ${ignored.join(", ")}.` : ""),
      source: "environment",
      variable: "ALLOWED_EMAIL_DOMAINS",
    },
  ];
}

function valuesByKey(s: Settings): Record<SettingKey, SettingValue> {
  return {
    company_match_threshold: s.companyMatchThreshold,
    currencies: s.currencies,
    default_currency: s.defaultCurrency,
    lead_sources: s.leadSources,
    company_sizes: s.companySizes,
    portal_show_deal_value: s.portalShowDealValue,
    hidden_columns: s.hiddenColumns,
    hidden_fields: s.hiddenFields,
    required_fields: s.requiredFields,
    lead_stage_labels: s.leadStageLabels,
    lead_noun: s.leadNoun,
    opportunity_noun: s.opportunityNoun,
    partner_noun: s.partnerNoun,
    missed_call_blocklist: s.missedCallBlocklist,
    partner_lead_form: s.partnerLeadForm,
    referral_alert_email: s.referralAlertEmail,
    paper_templates: s.paperTemplates,
    paper_fields: s.paperFields,
    paper_subject_from_calls: s.paperSubjectFromCalls,
    calendar_lead_status: s.calendarLeadStatus,
    calendar_lead_status_from: s.calendarLeadStatusFrom,
    calendar_lead_status_cap: s.calendarLeadStatusCap,
    discovery_meeting_title: s.discoveryMeetingTitle,
    corsac_view_push: s.corsacViewPush,
    corsac_view_push_unowned: s.corsacViewPushUnowned,
    document_open_email: s.documentOpenEmail,
    delivery_owner: s.deliveryOwner,
    default_pipeline: s.defaultPipeline,
    quote_tax_pct: s.quoteTaxPct,
    quote_tax_label: s.quoteTaxLabel,
    fiscal_year_start_month: s.fiscalYearStartMonth,
    date_format: s.dateFormat,
    quote_seller_details: s.quoteSellerDetails,
    quote_numbering: QUOTE_NUMBERING.serialize(s.quoteNumbering),
    quote_layout: QUOTE_LAYOUT.serialize(s.quoteLayout),
    brand_kit_auto_scrape: s.brandKitAutoScrape,
    contact_photo_auto_scrape: s.contactPhotoAutoScrape,
    company_website_from_email: s.companyWebsiteFromEmail,
    gravatar_photos: s.gravatarPhotos,
    brandfetch_client_id: s.brandfetchClientId,
    logo_dev_key: s.logoDevKey,
    partner_commission_pool_pct: s.partnerCommissionPoolPct,
    referral_period_months: s.referralPeriodMonths,
    partner_terms_note: s.partnerTermsNote,
    partner_pool_split: s.partnerPoolSplit,
    prospect_ready_when: s.prospectReadyWhen,
    pages_off: s.pagesOff,
    disabled_modules: s.disabledModules,
    outreach_channels: s.outreachChannels,
    overview_cards_off: s.overviewCardsOff,
    overview_cards_order: s.overviewCardsOrder,
    overview_cards_config: s.overviewCardsConfig,
    record_layout: s.recordLayout,
    new_lead_alerts: s.newLeadAlerts,
    reply_task_sources: s.replyTaskSources,
    first_response_business_days: s.firstResponseBusinessDays,
    nurture_auto_enabled: s.nurtureAutoEnabled,
    nurture_after_touches: s.nurtureAfterTouches,
    nurture_period_months: s.nurturePeriodMonths,
    new_lead_alert_sources: s.newLeadAlertSources,
    partner_lead_alerts: s.partnerLeadAlerts,
    expected_commission_pct: s.expectedCommissionPct,
    connected_call_seconds: s.connectedCallSeconds,
    meeting_not_recorded_hours: s.meetingNotRecordedHours,
    rebook_overdue_days: s.rebookOverdueDays,
    task_reminder_minutes: s.taskReminderMinutes.map(String),
    deal_warmth_bands: DEAL_WARMTH_BANDS.serialize(s.dealWarmthBands),
    deal_stuck_days: s.dealStuckDays,
    deal_moved_days: s.dealMovedDays,
    deal_warmth_score: DEAL_WARMTH_SCORE.serialize(s.dealWarmthScore),
    deal_stage_age_shown_days: s.dealStageAgeShownDays,
    winback_due_days: s.winbackDueDays,
    closed_on_board_days: s.closedOnBoardDays,
    engagement_bands: ENGAGEMENT_BANDS.serialize(s.engagementBands),
    engagement_score: ENGAGEMENT_SCORE.serialize(s.engagementScore),
    portal_closing_soon_days: s.portalClosingSoonDays,
    portal_stalled_days: s.portalStalledDays,
    portal_step_words: s.portalStepWords,
    outreach_credit_days: s.outreachCreditDays,
    document_view_windows: DOCUMENT_VIEW_WINDOWS.serialize(s.documentViewWindows),
    paper_stale_days: s.paperStaleDays,
    outbound_agent_post_formats: OUTBOUND_AGENT_POST_FORMATS.serialize(s.outboundAgentPostFormats),
    confidential_documents_visible_to: s.confidentialDocumentsVisibleTo,
    client_spaces_for: s.clientSpacesFor,
  };
}

function reportedDefault(entry: Entry<unknown>): SettingValue {
  const f = entry.fallback;
  return f !== null && typeof f === "object" && !Array.isArray(f) ? (entry.serialize(f) as string) : (f as SettingValue);
}

/** With its rules, for the MCP read tool. */
export async function listSettings(db: DbOrTx): Promise<SettingRow[]> {
  const rows = await settingRows(db);
  const value = valuesByKey(settingsFrom(rows));
  // Saving the lead sources switches their check on, and an unsaved list reads like a saved copy of the
  // default, so the row says which.
  const leadSourcesUnsaved = !leadSourcesSaved(rows);
  const workspace: SettingRow[] = SETTING_KEYS.map((key) => ({
    key,
    label: REGISTRY[key].label,
    value: value[key],
    type: REGISTRY[key].type,
    // A value held as an object (`deal_warmth_bands`) is reported as the text it is sent as.
    default: reportedDefault(REGISTRY[key] as unknown as Entry<unknown>),
    accepts:
      key === "lead_sources" && leadSourcesUnsaved
        ? `${REGISTRY[key].accepts} ${LEAD_SOURCES_UNSAVED}`
        : REGISTRY[key].accepts,
    source: "workspace" as const,
  }));
  return [...workspace, ...environmentSettings()];
}

/**
 * Audited, in the caller's transaction. `rawValue` is whatever the caller has; only the registry entry
 * decides what is acceptable. Admin-gated at every call site, not here.
 */
export async function setSetting(
  tx: DbOrTx,
  key: string,
  rawValue: unknown,
  actorUserId: string,
): Promise<void> {
  // `Object.hasOwn`, not a bare lookup: `REGISTRY["constructor"]` is truthy through the prototype and would
  // crash instead of being refused.
  if (isClockKey(key)) return setClock(tx, key, rawValue, actorUserId);
  const entry = Object.hasOwn(REGISTRY, key)
    ? (REGISTRY[key as SettingKey] as (typeof REGISTRY)[SettingKey])
    : undefined;
  if (!entry) {
    // A real setting this path cannot write: name the variable.
    const fromEnv = environmentSettings().find((row) => row.key === key);
    if (fromEnv) {
      throw new SettingsError(
        `${key} is set on the box, not in the workspace; put ${fromEnv.variable} in the environment file and restart. ${fromEnv.accepts}`,
      );
    }
    throw new SettingsError(`${key} is not a workspace setting. Known settings: ${SETTING_KEYS.join(", ")}.`);
  }
  const before = await getSettings(tx);
  const value = entry.encode(rawValue, before);
  // A slug no pipeline has would be stored and never used. Asked of the table here, because `check` sees
  // only the other settings and the pipelines service imports this module.
  if (key === "default_pipeline" && value) {
    const [named] = await tx
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(eq(pipelines.slug, value))
      .limit(1);
    if (!named) {
      throw new SettingsError(
        `No pipeline has the slug “${value}”. Settings → Pipelines (or list_pipelines) shows each one's slug; leave it blank to let Fennec choose.`,
      );
    }
  }
  // An admin's own field and an opportunity stage are rows, so they are asked of their tables: an archived
  // one would be a rule nothing could meet.
  if (key === "required_fields" && value) {
    for (const { object, key: field, from } of value.split(",").map(requiredRule)) {
      if (!(isObjectKey(object) && OBJECTS[object].fields.some((f) => f.key === field))) {
        const [own] = await tx
          .select({ archivedAt: customFieldDefs.archivedAt })
          .from(customFieldDefs)
          .where(and(eq(customFieldDefs.entity, object), eq(customFieldDefs.key, field)))
          .limit(1);
        if (!own) throw new SettingsError(`“${field}” is not a field of ${object}; list_fields names them.`);
        if (own.archivedAt) throw new SettingsError(`${object}.${field} is archived, so it cannot be required. Restore it first.`);
      }
      if (object === "deal" && from) {
        const [stage] = await tx
          .select({ isLost: pipelineStages.isLost, archivedAt: pipelineStages.archivedAt })
          .from(pipelineStages)
          .where(eq(pipelineStages.id, from))
          .limit(1);
        if (!stage || stage.archivedAt) throw new SettingsError(`No open pipeline stage has the id “${from}”; list_pipelines gives them.`);
        if (stage.isLost) throw new SettingsError("A rule cannot start at a lost stage: a lost opportunity is never asked for anything.");
      }
    }
  }
  // The callers ask Corsac about paper templates before their transaction opens
  // (`refuseUnreadableTemplates`), never in here: a network wait must not hold a transaction open.

  await tx
    .insert(appSettings)
    .values({ key, value, updatedBy: actorUserId })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedAt: new Date(), updatedBy: actorUserId },
    });
  // This process sees the change at once, the others on their next settings read
  // (`common/switched-off-modules.ts`). The alert settings are other names of the notification rules, so
  // they are written there.
  if (key === "disabled_modules") rememberSwitchedOffModules(DISABLED_MODULES.parse(value));
  if (key === "new_lead_alerts") {
    await tx
      .update(notificationRules)
      .set({ enabled: value === "true", updatedAt: new Date(), updatedBy: actorUserId })
      .where(inArray(notificationRules.event, ["new_lead", "repeat_enquiry", "referral"]));
  }
  if (key === "partner_lead_alerts") {
    await tx
      .update(notificationRules)
      .set({ audience: value, enabled: true, updatedAt: new Date(), updatedBy: actorUserId })
      .where(eq(notificationRules.event, "partner_lead"));
  }
  // The words live on the lead stage list: a pair renames the stage there, and a stage left out goes back to
  // its shipped word.
  if (key === "lead_stage_labels") {
    const pairs = new Map(parseStageLabels(value, (message) => { throw new SettingsError(message); }).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
    const stages = await tx.select({ key: optionListItems.key }).from(optionListItems).where(eq(optionListItems.list, "lead_stage"));
    const unknown = [...pairs.keys()].filter((slug) => !stages.some((s) => s.key === slug));
    if (unknown.length) throw new SettingsError(`“${unknown[0]}” is not one of the lead stages: list_lead_stages names them.`);
    for (const { key: slug } of stages) {
      await tx
        .update(optionListItems)
        .set({ label: pairs.get(slug) ?? defaultStageLabel(slug), updatedAt: new Date() })
        .where(and(eq(optionListItems.list, "lead_stage"), eq(optionListItems.key, slug)));
    }
  }
  // outreach_channels is the outreach channel list's "Counts as outreach".
  if (key === "outreach_channels") {
    const picked = new Set(value.split(","));
    for (const [slug, channel] of Object.entries(OUTREACH_COUNTED_KEYS)) {
      await tx
        .update(optionListItems)
        .set({ role: picked.has(channel) ? "outreach" : null, updatedAt: new Date() })
        .where(and(eq(optionListItems.list, "outreach_channel"), eq(optionListItems.key, slug)));
    }
  }
  if (key === "lead_sources") await tx.delete(appSettings).where(eq(appSettings.key, LEAD_SOURCES_UNSAVED_MARK));
  if (key === "paper_templates") await tx.delete(appSettings).where(eq(appSettings.key, PAPER_TEMPLATES_REPORTED_MARK));
  // Stamps the moment it was switched on, if nobody set one. The sync window reaches fourteen days back, so
  // without this the first tick would rewrite two weeks of lead history, which switching off does not undo.
  // Here so no caller can forget it.
  if (key === "calendar_lead_status" && value === "true") {
    const [floor] = await tx
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, "calendar_lead_status_from"))
      .limit(1);
    if (!floor?.value) {
      await setSetting(tx, "calendar_lead_status_from", new Date().toISOString(), actorUserId);
    }
  }
  // Off forgets that moment, so switching on again stamps a new one, or every booking made meanwhile would
  // move its lead. Only on a real change from on to off: re-saving the unticked box must not wipe a date
  // somebody typed.
  if (key === "calendar_lead_status" && value === "false" && before.calendarLeadStatus) {
    await setSetting(tx, "calendar_lead_status_from", "", actorUserId);
  }
  // Companies that now qualify are announced to Library, which keeps one space per company, so announcing
  // twice changes nothing. Imported here, not at the top: the library module reads these settings.
  if (key === "client_spaces_for") {
    const { announceExistingClients } = await import("@/modules/library/events");
    await announceExistingClients(tx);
  }
  // `before` is what the instance read until now, the code default included, in the same stored form as
  // `after`, so the row alone says how to put it back.
  await writeAudit(tx, {
    actorUserId,
    action: `settings.${key}`,
    entityType: "app_settings",
    entityId: key,
    before: { value: entry.serialize(valuesByKey(before)[key as SettingKey]) },
    after: { value },
  });
}

/**
 * Every caller that can save paper_templates or paper_fields must call this before its transaction opens:
 * Corsac can take up to 15 s a question. Only an outright no refuses; an outage never blocks a save.
 * partner_lead_form is asked of Pampas the same way. Any other key returns at once. Imported inside,
 * because those modules read these settings.
 */
export async function refuseUnreadableTemplates(db: DbOrTx, key: string, rawValue: unknown): Promise<void> {
  if (key === "partner_lead_form") {
    const { partnerFormRefusal } = await import("@/modules/portal/intake");
    const refusal = await partnerFormRefusal(PARTNER_LEAD_FORM.parse(rawValue));
    if (refusal) throw new SettingsError(refusal);
    return;
  }
  if (key !== "paper_templates" && key !== "paper_fields") return;
  const before = await getSettings(db);
  const value = REGISTRY[key].encode(rawValue, before);
  const { paperSettingRefusal } = await import("@/modules/paper/templates");
  const refusal = await paperSettingRefusal(
    key,
    value.split(",").filter(Boolean),
    key === "paper_templates" ? before.paperTemplates : before.paperFields,
  );
  if (refusal) throw new SettingsError(refusal);
}

export { offeredOption, leadSourceRefusal, leadSourceRowsRefusal, savedLeadSources, resolveLeadSource, intakeLeadSource, resolveCurrency } from "./lead-source-resolution";
