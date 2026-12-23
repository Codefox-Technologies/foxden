/**
 * Client-safe: no server imports. A list is dialable only once its scrub has finished (`ready`), and every call from
 * it is checked again by the admission.
 */
import { inCountry } from "@/lib/outbound/rule-words";

export type ListState = "uploaded" | "mapping" | "queued" | "processing" | "ready" | "failed" | "archived";
export type ListPurpose = "reply" | "service" | "sales";
/**
 * `evidence`: consent recorded on a call, or an existing customer the registry has cleared; a file can add customers,
 * never consent. `own-b2b`: the owner's own B2B sales calls, for the one client the setting names.
 */
export type SalesBasis = "evidence" | "own-b2b";
export type DedupeMode = "list" | "client";
export type FileFormat = "csv" | "tsv" | "xlsx";

export interface ListMapping {
  name?: number | null;
  firstName?: number | null;
  lastName?: number | null;
  company?: number | null;
  email?: number | null;
  /** The existing-customer reference (account, invoice, contract number): the only evidence a file can carry. */
  reference?: number | null;
  phones: { column: number; label?: string | null }[];
  /** Other columns shown on the Preview card as they are, under their header (at most 8). */
  extra?: number[];
}

export interface MappingPut {
  purpose: ListPurpose;
  /**
   * Required for `sales`, absent otherwise. `own-b2b` only for the client the own-B2B setting names, while it is on
   * here.
   */
  salesBasis?: SalesBasis | null;
  dedupe: DedupeMode;
  clientId: string;
  numberId?: string | null;
  /** Record each row's reference as an existing customer of the client (needs `mapping.reference`). Access-logged. */
  importCustomers: boolean;
  mapping: ListMapping;
  saveTemplate?: string | null;
}

/**
 * `not_za` keeps its stored name (a database check, the MCP filter): it is a sales list's number outside the home
 * country.
 */
export type RowReason =
  | "missing_name" | "invalid_number" | "country_not_allowed" | "not_za" | "own_number" | "duplicate" | "suppressed"
  | "no_basis" | "empty";

export const ROW_REASON_WORDS: Record<RowReason, string> = {
  missing_name: "No name: choose a name, first and last name, or company column, or fill the name in.",
  invalid_number: "Not a number that can be called.",
  country_not_allowed: "The number is in a country your team can’t call (Settings › Calling rules).",
  not_za: "Not in your home country: sales calls go only to numbers there (Settings › Calling rules).",
  own_number: "That is one of your own numbers.",
  duplicate: "The number is on another row already.",
  suppressed: "On the do-not-call list.",
  no_basis: "Nothing allows this kind of call to this person, for example no recorded agreement for a sales call.",
  empty: "Empty row.",
};
export const ROW_REASON_NAMES: Record<RowReason, string> = {
  missing_name: "No name", invalid_number: "Number can’t be called", country_not_allowed: "Country not allowed", not_za: "Outside your home country",
  own_number: "One of your numbers", duplicate: "Number twice", suppressed: "On the do-not-call list", no_basis: "Not allowed for this reason", empty: "Empty row",
};

export const notHomeWords = (home: string) => `Not a number in ${inCountry(home)}: sales calls go to numbers there only.`;

export interface ListSummary {
  id: string;
  name: string;
  state: ListState;
  fileName: string;
  format: FileFormat;
  bytes: number;
  clientId: string | null;
  clientLabel: string | null;
  purpose: ListPurpose | null;
  salesBasis: SalesBasis | null;
  dedupe: DedupeMode | null;
  /** Data rows in the file (null until the worker has counted them), how many it has read, and the outcome. */
  rows: { total: number | null; done: number; accepted: number; rejected: number };
  remaining: number | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  readyAt: string | null;
}

interface ListTemplate { id: string; name: string; mapping: ListMapping; headers: string[]; createdAt: string }

export interface ListsResponse {
  lists: ListSummary[];
  templates: ListTemplate[];
  clients: { id: string; name: string; lines: { id: string; label: string | null; number: string }[] }[];
  ownB2b: { allowed: boolean; clientId: string | null; on: boolean };
  purposes: { agent: ListPurpose[]; lead: ListPurpose[] };
  limits: { maxBytes: number; maxRows: number };
}

export interface ListDetail extends ListSummary {
  headers: string[] | null;
  sample: string[][] | null;
  suggestedTemplateId: string | null;
  suggestedMapping: ListMapping | null;
  mapping: ListMapping | null;
  numberId: string | null;
  importCustomers: boolean;
  rejectedBy: Partial<Record<RowReason, number>>;
  inactiveNumbersBy: Partial<Record<RowReason, number>>;
  customersRecorded: number;
}

export interface ReportRow {
  row: number;
  status: "accepted" | "rejected";
  reason: RowReason | null;
  detail: string | null;
  name: string | null;
  numbers: { display: string; active: boolean; reason: RowReason | null }[];
  warnings: string[];
}
export interface ReportPage { rows: ReportRow[]; page: number; pages: number; total: number }

export type UploadRefusal = "too_large" | "empty" | "unsupported_format" | "old_excel" | "name_required";
export const UPLOAD_WORDS: Record<UploadRefusal, string> = {
  too_large: "That file is too large. Lists can be up to 50 MB.",
  empty: "That file is empty.",
  unsupported_format: "Upload a CSV, TSV or Excel (.xlsx) file.",
  old_excel: "That’s an old Excel file (.xls). Save it as .xlsx or CSV and upload it again.",
  name_required: "Give the list a name.",
};

export interface PreviewResponse {
  lists: { id: string; name: string; purpose: ListPurpose; remaining: number }[];
  lead: PreviewLead | null;
  empty: "no_lists" | "list_done" | null;
}

export interface PreviewLead {
  id: string;
  listId: string;
  listName: string;
  purpose: ListPurpose;
  row: number;
  name: string;
  company: string | null;
  email: string | null;
  reference: string | null;
  fields: { label: string; value: string }[];
  numbers: PreviewNumber[];
  attempts: { at: string; e164: string; display: string; result: string | null;
    outcome: string | null; outcomeLabel?: string | null; agentName: string | null; source: string; interactionId: string }[];
  heldSince: string;
  calledThisHold: boolean;
  onCall: boolean;
  line: { label: string | null; number: string } | null;
  campaign?: { id: string; name: string; ringSeconds: number; nextNumberId: string | null; nextEligibleAt: string | null } | null;
}

export interface PreviewNumber {
  id: string;
  display: string;
  e164: string;
  kind: "mobile" | "landline" | "other" | "unknown";
  label: string | null;
  active: boolean;
  inactiveReason: RowReason | null;
  zone: string;
  zoneSource: "number" | "line";
  /** Nothing is recorded by this read. */
  admission: { verdict: "admitted" | "refused"; reasons: string[] } | null;
  /**
   * The line this number would be called from (the caller ID chain's, else by its country and price, `dialLine`);
   * absent from an older server.
   */
  line?: { label: string | null; number: string } | null;
}

/**
 * On a campaign's list "closed" means the agent's hold is over: the lead itself rests for a retry, closes, or is held
 * for a person.
 */
export type SkipResult = { status: "skipped" | "closed" } | { status: "refused"; reason: "not_yours" | "on_call" | "not_found" };

export type LeadCallRefusal = "lead_not_found" | "not_yours" | "list_not_ready" | "number_inactive";
export function leadRefusalText(code: string | undefined): string | null {
  if (code === "not_yours") return "This lead isn’t yours to call any more. Take the next one.";
  if (code === "list_not_ready") return "This list isn’t ready to call (it was archived, or is still being checked).";
  if (code === "number_inactive") return "That number can’t be called from this list.";
  if (code === "lead_not_found") return "That lead is gone.";
  return null;
}

/** How long a lead stays held by an agent with no call live before anyone else may take it. */
export const PREVIEW_HOLD_MINUTES = 15;
export const LIST_MAX_BYTES = 50 * 1024 * 1024;
export const LIST_MAX_ROWS = 100_000;
