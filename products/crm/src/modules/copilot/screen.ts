import { PAGES, pageOfPath } from "@/modules/settings/pages";

/**
 * What the person is looking at, as the CRM Copilot's panel reports it, and
 * the record a page is about, read off its address.
 *
 * Pure and client-safe: the panel parses the path it is on, and the turn route
 * parses the same shape again from what the browser sent, because that is a
 * trust boundary (a page title is whatever the page's heading said).
 */

/** The record kinds a Fennec address can name, by their id's prefix. */
export const RECORD_PREFIXES = {
  lead: "lead",
  dl: "deal",
  cnt: "contact",
  cmp: "company",
  prt: "partner",
  plead: "partnerLead",
  dsh: "dashboard",
} as const;

export type RecordType = (typeof RECORD_PREFIXES)[keyof typeof RECORD_PREFIXES];

/** The id shape `newId` makes: a known prefix, an underscore, then letters and digits. */
const ID = /^([a-z]+)_[A-Za-z0-9]{1,60}$/;

/**
 * The record a path is about: the last segment that is a record id, e.g.
 * `/leads/lead_9f2k` → lead, `/dashboard/dsh_1/records` → dashboard. A list,
 * a settings page or an id of an unknown kind is about no record.
 */
export function recordOfPath(path: string): { recordType: RecordType; recordId: string } | null {
  const segments = (path.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  for (const segment of [...segments].reverse()) {
    const prefix = ID.exec(segment)?.[1];
    if (prefix && Object.hasOwn(RECORD_PREFIXES, prefix)) {
      return { recordType: RECORD_PREFIXES[prefix as keyof typeof RECORD_PREFIXES], recordId: segment };
    }
  }
  return null;
}

/** One page the person was on. */
export interface ScreenPage {
  /** The path with its query, e.g. `/leads?status=new`. */
  path: string;
  /** The page's heading, as the page drew it. */
  title: string;
  recordType: RecordType | null;
  recordId: string | null;
}

export interface VisitedPage extends ScreenPage {
  /** When they arrived, ISO. */
  at: string;
}

/** How many visited pages the panel keeps and the server reads. */
export const VISITED_MAX = 15;

/** A page as the browser describes it, from its path and its heading. */
export function screenPage(path: string, title: string): ScreenPage {
  const record = recordOfPath(path);
  return {
    path: path.slice(0, 300),
    title: title.replace(/\s+/g, " ").trim().slice(0, 120),
    recordType: record?.recordType ?? null,
    recordId: record?.recordId ?? null,
  };
}

/** The page's name from the PAGES registry ("Leads", "Opportunities"), "Settings" under /settings. */
export function pageName(path: string): string {
  const key = pageOfPath(path);
  if (key) return PAGES.find((p) => p.key === key)?.name ?? key;
  return path.startsWith("/settings") ? "Settings" : "Fennec";
}

/** "Lead", "Opportunity": a record kind as a person says it, for the prompt and the chip. */
export const RECORD_WORDS: Record<RecordType, string> = {
  lead: "Lead",
  deal: "Opportunity",
  contact: "Contact",
  company: "Company",
  partner: "Partner",
  partnerLead: "Partnership lead",
  dashboard: "Dashboard",
};

/**
 * The read tool that loads a record of each kind, and the argument it takes,
 * so "this lead" is answered from the record itself without a round trip.
 */
export const RECORD_READERS: Record<RecordType, { tool: string; arg: string }> = {
  lead: { tool: "get_lead", arg: "id" },
  deal: { tool: "get_deal", arg: "id" },
  contact: { tool: "get_contact", arg: "id" },
  company: { tool: "get_company", arg: "id" },
  partner: { tool: "get_partner", arg: "id" },
  partnerLead: { tool: "get_partner_lead", arg: "id" },
  dashboard: { tool: "get_dashboard", arg: "dashboardId" },
};

/** Where a record of each kind lives in the app, for links the copilot writes. */
const RECORD_PATHS: Record<RecordType, string> = {
  lead: "/leads",
  deal: "/deals",
  contact: "/contacts",
  company: "/companies",
  partner: "/partners",
  partnerLead: "/partner-leads",
  dashboard: "/dashboard",
};

/** The app path for a record id, or null for an id of no known kind. */
export function recordHref(id: string): string | null {
  const prefix = ID.exec(id)?.[1];
  if (!prefix || !Object.hasOwn(RECORD_PREFIXES, prefix)) return null;
  return `${RECORD_PATHS[RECORD_PREFIXES[prefix as keyof typeof RECORD_PREFIXES]]}/${id}`;
}
