/**
 * Lusha API v3 shapes — only the fields the CRM maps onto a contact.
 * The live contract was probed against api.lusha.com/v3 (see
 * docs/2026-08-11-lusha-crm-work-log.md); the API returns more than this,
 * but we deliberately model only what we consume.
 */

/** The lookup key we send to find a person. One variant must be satisfied. */
export type LushaPersonQuery =
  | { email: string }
  | { linkedinUrl: string }
  | { firstName: string; lastName: string; companyDomain: string }
  | { firstName: string; lastName: string; companyName: string };

export interface LushaEmail {
  email?: string;
  type?: string; // "work" | "personal" | …
  confidence?: string; // "A+" | "A" | …
  /** Where this data point came from once Data Waterfall ran: "lusha", or a provider id ("wiza"). Absent when it did not run. */
  dataSource?: string;
  /** Credits for this one data point; present only when an outside provider delivered it. */
  credits?: number;
}

export interface LushaPhone {
  number?: string;
  type?: string; // "mobile" | "direct" | "did" | "work" | "hq" | …
  doNotCall?: boolean;
  countryIso2?: string;
  dataSource?: string;
  credits?: number;
}

/** A requested data point Data Waterfall could not resolve (NOT_FOUND, or BILLING_FAILED when credits ran out). */
export interface LushaMissingDataPoint {
  type?: string; // "email" | "phone"
  status?: string;
}

export interface LushaContact {
  id?: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  jobTitle?: { title?: string; departments?: string[]; seniority?: string } | null;
  company?: { name?: string; domain?: string; industry?: string } | null;
  location?: { country?: string; city?: string; state?: string } | null;
  socialLinks?: { linkedin?: string; xUrl?: string } | null;
  emails?: LushaEmail[];
  phones?: LushaPhone[];
  missingDataPoints?: LushaMissingDataPoint[];
}

/** A per-result miss (contact not in Lusha's DB) — no credits charged. */
export interface LushaResultError {
  error: { code: string; message: string };
}

export interface LushaEnrichResponse {
  requestId: string;
  results: Array<LushaContact | LushaResultError>;
  billing?: { creditsCharged?: number; resultsReturned?: number };
  /** Data Waterfall's outcome (completed, partial, halted, OUT_OF_CREDITS, PARTIAL_OUT_OF_CREDITS); absent when it did not run. */
  status?: string;
  /** Why a requested field is empty when the waterfall did not run (WATERFALL_NOT_CONFIGURED, _NOT_IN_PLAN, _DISABLED). */
  statusReason?: string;
}

// ── Prospecting (discovery) — the search → reveal flow, a separate Lusha API
// (base `api.lusha.com/prospecting`, no `/v3`). Search returns masked candidates
// and charges a small per-page fee; reveal spends the per-datapoint credits. ──

/**
 * ICP filters for a prospecting search. At least one contact filter is required.
 * `seniority` is Lusha's numeric code list (e.g. 9 = c-suite); the rest are
 * free-text lists Lusha matches. `companySizes` are headcount ranges.
 */
export interface LushaProspectFilters {
  jobTitles?: string[];
  seniority?: number[];
  departments?: string[];
  locations?: string[]; // country names — sent as [{ country }]
  industries?: string[]; // company mainIndustries
  companySizes?: Array<{ min: number; max: number }>;
  companyDomains?: string[];
}

/**
 * A masked candidate from search — name/title/company only, NO email or phone
 * revealed (cheap). The `has*` flags say what a reveal would return, so the UI
 * can skip candidates with no reachable data before spending reveal credits.
 */
export interface LushaCandidate {
  contactId: string;
  name?: string;
  jobTitle?: string;
  companyName?: string;
  fqdn?: string;
  hasEmails?: boolean;
  hasWorkEmail?: boolean;
  hasMobilePhone?: boolean;
  hasPhones?: boolean;
}

/** Raw search response (`POST /prospecting/contact/search`). */
export interface LushaSearchResponse {
  requestId: string;
  currentPage: number;
  pageLength: number;
  totalResults: number;
  data: LushaCandidate[];
  billing?: { creditsCharged?: number; resultsReturned?: number };
}

/**
 * The revealed person shape from prospecting enrich — note it DIFFERS from
 * search-and-enrich: `emailAddresses`/`phoneNumbers` (not emails/phones), a
 * plain-string `jobTitle`, and company fields under `company`. Normalized into a
 * `LushaContact` before mapping (see client `normalizeRevealed`).
 */
export interface LushaRevealedPerson {
  personId?: number;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  jobTitle?: string;
  location?: { country?: string; city?: string; state?: string } | null;
  emailAddresses?: Array<{ email?: string; emailType?: string; emailConfidence?: string; dataSource?: string }>;
  phoneNumbers?: Array<{ number?: string; phoneType?: string; doNotCall?: boolean; dataSource?: string }>;
  socialLinks?: { linkedin?: string; xUrl?: string } | null;
  companyName?: string;
  company?: { mainIndustry?: string; subIndustry?: string; employees?: string; fqdn?: string } | null;
}

/** Raw reveal response (`POST /prospecting/contact/enrich`). */
export interface LushaRevealResponse {
  requestId: string;
  contacts: Array<{ id: string; isSuccess?: boolean; error?: unknown; data?: LushaRevealedPerson }>;
  creditsCharged?: number;
}

/** The company fields we map onto a CRM company (Lusha returns far more). */
export interface LushaCompany {
  name?: string;
  domain?: string;
  homepageUrl?: string;
  industry?: string;
  subIndustry?: string;
  employeeCount?: { exact?: number; min?: number; max?: number } | null;
  location?: { country?: string; city?: string; state?: string } | null;
  socialLinks?: { linkedin?: string } | null;
  phones?: Array<{ number?: string }>;
}

export interface LushaCompanyResponse {
  requestId: string;
  results: Array<LushaCompany | LushaResultError>;
  billing?: { creditsCharged?: number; resultsReturned?: number };
}

/** Why a Lusha enrichment did not fill anything — shared by the contact and company enrichers. */
export type LushaFailureReason =
  | "no_identity"
  | "not_found"
  | "not_configured"
  | "rate_limited"
  | "auth"
  | "error";
