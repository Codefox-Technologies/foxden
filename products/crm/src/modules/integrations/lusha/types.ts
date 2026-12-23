/** Only the fields the CRM reads; the API returns more. */

/** One variant must be satisfied. */
export type LushaPersonQuery =
  | { email: string }
  | { linkedinUrl: string }
  | { firstName: string; lastName: string; companyDomain: string }
  | { firstName: string; lastName: string; companyName: string };

interface LushaEmail {
  email?: string;
  type?: string; // "work" | "private" | "unknown", and "personal" in older answers
  confidence?: string; // "A+" | "A" | …
  /** "lusha", or a provider id ("wiza"). Absent when Data Waterfall did not run. */
  dataSource?: string;
  /** Present only when an outside provider delivered it. */
  credits?: number;
}

interface LushaPhone {
  number?: string;
  type?: string; // "mobile" | "direct" | "did" | "work" | "hq" | …
  doNotCall?: boolean;
  countryIso2?: string;
  dataSource?: string;
  credits?: number;
}

/** NOT_FOUND, or BILLING_FAILED when credits ran out. */
interface LushaMissingDataPoint {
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

/** Not in Lusha's database: no credits charged. */
interface LushaResultError {
  error: { code: string; message: string };
}

export interface LushaEnrichResponse {
  requestId: string;
  results: Array<LushaContact | LushaResultError>;
  billing?: { creditsCharged?: number; resultsReturned?: number };
  /**
   * Data Waterfall's outcome (completed, partial, halted, OUT_OF_CREDITS, PARTIAL_OUT_OF_CREDITS); absent
   * when it did not run.
   */
  status?: string;
  /**
   * Why a requested field is empty when the waterfall did not run (WATERFALL_NOT_CONFIGURED, _NOT_IN_PLAN,
   * _DISABLED).
   */
  statusReason?: string;
}

// Prospecting: a search returns people without their emails and phones for a small fee per page; a reveal
// spends credits per data point.

/**
 * At least one filter is required. `seniority` is Lusha's numeric code list (9 is c-suite);
 * `companySizes` are headcount ranges.
 */
export interface LushaProspectFilters {
  jobTitles?: string[];
  seniority?: number[];
  departments?: string[];
  locations?: string[]; // countries the person is in, sent as [{ country }]
  industries?: string[]; // company mainIndustries
  companySizes?: Array<{ min: number; max: number }>;
  companyDomains?: string[];
  companyLocations?: string[]; // countries the company is in, sent as [{ country }]
  /** 1 to 20. */
  maxPerCompany?: number;
  /** Only people Lusha holds a mobile for. The one way to know it before a reveal. */
  onlyWithMobile?: boolean;
  /** Only people Lusha holds a work email for. */
  onlyWithWorkEmail?: boolean;
}

/**
 * No email or phone. The `has*` flags say what a reveal would return, before credits are spent; an absent
 * one is not known. Lusha says that somebody has a phone, never that it is a mobile, so `hasMobilePhone` is
 * true only in a search that asked for mobiles, and false only where there is no phone at all.
 * `hasWorkEmail` works the same way.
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

/** One person of `POST /v3/contacts/prospecting`. `id` is an opaque string. */
export interface LushaPreview {
  id?: string;
  firstName?: string;
  lastName?: string;
  jobTitle?: { title?: string } | null;
  company?: { name?: string; domain?: string } | null;
  /** The fields Lusha holds, "emails" and "phones" among them. */
  has?: string[];
  canReveal?: Array<{ field?: string; credits?: number; source?: string; availability?: string }>;
  error?: { code?: string; message?: string };
}

export interface LushaSearchResponse {
  requestId?: string;
  pagination?: { page?: number; size?: number; total?: number };
  results?: LushaPreview[];
  billing?: { creditsCharged?: number; resultsReturned?: number };
}

/** `POST /v3/contacts/enrich`: `error` stands in for the profile of a person it could not reveal. */
export interface LushaRevealResponse {
  results?: Array<LushaContact & { error?: { code?: string; message?: string } }>;
  billing?: { creditsCharged?: number; resultsReturned?: number };
}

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

export type LushaFailureReason =
  | "no_identity"
  | "not_found"
  | "not_configured"
  | "rate_limited"
  | "auth"
  | "error";
