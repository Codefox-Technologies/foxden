/**
 * Plan 03 P6: lists, leads and preview dialling — the shapes the API sends and the words the screens say. Client-safe:
 * no server imports (Settings → Lists, the console's Preview card and the engine read the same codes and sentences).
 *
 * **A list's life** (SQL 0047 is normative):
 *
 *   uploaded ──(the worker reads its header and first rows)──▶ mapping ──(an admin maps the columns)──▶ queued
 *   queued ──(the worker: parse, validate, dedupe, scrub)──▶ processing ──▶ ready (dialable) | failed
 *   any but processing ──(an admin archives it)──▶ archived (never dialable again)
 *
 * The request only streams the file to disk and records the list; everything that reads the file is the worker's.
 * A list is dialable only once its scrub has finished (`ready`), and every call from it is checked again by the
 * lawful-call admission at the dial, at the agent's join and at the fence — the scrub at load is the admission's own
 * number and basis rules, without the clock.
 */
import { inCountry } from "@/lib/outbound/rule-words";

export type ListState = "uploaded" | "mapping" | "queued" | "processing" | "ready" | "failed" | "archived";
export type ListPurpose = "reply" | "service" | "sales";
/**
 * What a sales list's calls rest on (a list declares it; the admission still decides each call):
 *  - `evidence`: the ledger — consent recorded on a call, or an existing customer the registry has cleared. A file's
 *    reference column can add existing customers (never consent: consent is only ever heard on a recorded call);
 *  - `own-b2b`: D9 — Codefox's own B2B sales calls, for the one client the Settings → Calling setting names.
 */
export type SalesBasis = "evidence" | "own-b2b";
/** `list`: a number twice in this file keeps its first row. `client`: also a number already on one of this client's open leads. */
export type DedupeMode = "list" | "client";
export type FileFormat = "csv" | "tsv" | "xlsx";

/** The columns a list maps. Every value is a 0-based column index into the file's header row. */
export interface ListMapping {
  /** A full name, or first + last, or (for a business) the company — at least one of the three is required per row. */
  name?: number | null;
  firstName?: number | null;
  lastName?: number | null;
  company?: number | null;
  email?: number | null;
  /** The existing-customer reference (account, invoice, contract number): the only evidence a file can carry. */
  reference?: number | null;
  /** 1–3 phone columns, in the order they are tried; `label` is what the agent sees ("Mobile", "Office"). */
  phones: { column: number; label?: string | null }[];
  /** Other columns shown on the Preview card as they are, under their header (at most 8). */
  extra?: number[];
}

/** `PUT /api/admin/lists/[id]/mapping` — sent once, from `mapping`; the list becomes `queued`. */
export interface MappingPut {
  purpose: ListPurpose;
  /** Required for `sales`, absent otherwise. `own-b2b` only for the client D9 names, while D9 is on here. */
  salesBasis?: SalesBasis | null;
  dedupe: DedupeMode;
  /** The client the list's calls are made for (its lines), and the line to call from (null: each number's own — `dialLine`). */
  clientId: string;
  numberId?: string | null;
  /** Record each row's reference as an existing customer of the client (needs `mapping.reference`). Access-logged. */
  importCustomers: boolean;
  mapping: ListMapping;
  /** Save this mapping as a template under a name (replaces a template of the same name). */
  saveTemplate?: string | null;
}

/** Why a row was rejected (one per row: the furthest any of its numbers got), or why one of its numbers is inactive.
 * `not_za` keeps its stored name (0048's check, the MCP filter): since 0100 it is a sales list's number outside the home country. */
export type RowReason =
  | "missing_name" | "invalid_number" | "country_not_allowed" | "not_za" | "own_number" | "duplicate" | "suppressed"
  | "no_basis" | "empty";

export const ROW_REASON_WORDS: Record<RowReason, string> = {
  missing_name: "No name: map a name, first and last name, or company column, or fill it in.",
  invalid_number: "No number we can dial.",
  country_not_allowed: "The number’s country isn’t one calls may go to (Settings → Calling).",
  not_za: "Not in the home country: sales calls go to home-country numbers only (Settings → Calling).",
  own_number: "That’s one of our own numbers.",
  duplicate: "Duplicate number.",
  suppressed: "On the do-not-call list.",
  no_basis: "No basis for this kind of call.",
  empty: "Empty row.",
};
/** The short name of each reason, for a filter chip or a count ("Do not call: 12"). */
export const ROW_REASON_NAMES: Record<RowReason, string> = {
  missing_name: "Missing name", invalid_number: "Invalid number", country_not_allowed: "Country", not_za: "Not home country",
  own_number: "Our own number", duplicate: "Duplicate", suppressed: "Do not call", no_basis: "No basis", empty: "Empty",
};

/** 0100: `not_za`'s words for a row, naming the home country. */
export const notHomeWords = (home: string) => `Not a number in ${inCountry(home)}: sales calls go to numbers there only.`;

/** One list as `GET /api/admin/lists` sends it. */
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
  /** Leads still to call (new, or held by an agent now), once ready. */
  remaining: number | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  readyAt: string | null;
}

export interface ListTemplate { id: string; name: string; mapping: ListMapping; headers: string[]; createdAt: string }

/** `GET /api/admin/lists` */
export interface ListsResponse {
  lists: ListSummary[];
  templates: ListTemplate[];
  /** For the mapping form: the clients, each with its lines; whether D9 can back a sales list, and for which client. */
  clients: { id: string; name: string; lines: { id: string; label: string | null; number: string }[] }[];
  ownB2b: { allowed: boolean; clientId: string | null; on: boolean };
  /** Settings → Calling's purposes per team: a list of a kind nobody may make can be loaded, but says so. */
  purposes: { agent: ListPurpose[]; lead: ListPurpose[] };
  /** The upload's limits. */
  limits: { maxBytes: number; maxRows: number };
}

/** `GET /api/admin/lists/[id]` */
export interface ListDetail extends ListSummary {
  /** The header row and the first rows (at most 5), once the worker has read them (`mapping` onwards). */
  headers: string[] | null;
  sample: string[][] | null;
  /** The template whose headers match this file's, if any — the mapping form starts from it. */
  suggestedTemplateId: string | null;
  /** A mapping guessed from the header names when no template matches. */
  suggestedMapping: ListMapping | null;
  mapping: ListMapping | null;
  numberId: string | null;
  importCustomers: boolean;
  /** Rejected rows by reason, and numbers made inactive on rows that were kept. */
  rejectedBy: Partial<Record<RowReason, number>>;
  inactiveNumbersBy: Partial<Record<RowReason, number>>;
  /** Existing-customer records this list added to the ledger. */
  customersRecorded: number;
}

/** One row of the per-row report (`GET /api/admin/lists/[id]/rows?filter=all|accepted|rejected&reason=&page=`). */
export interface ReportRow {
  /** The row's number in the file, counting the header as row 1 (as a spreadsheet shows it). */
  row: number;
  status: "accepted" | "rejected";
  reason: RowReason | null;
  /** Every number's own verdict, in words ("082 123 4567: on the do-not-call list"). */
  detail: string | null;
  name: string | null;
  numbers: { display: string; active: boolean; reason: RowReason | null }[];
  /** Kept with a note (a dropped second number, a leading 0 Excel removed). */
  warnings: string[];
}
export interface ReportPage { rows: ReportRow[]; page: number; pages: number; total: number }

/** `POST /api/admin/lists` (the raw file as the body) answers 201 with the list; these are its refusals (400/413/415). */
export type UploadRefusal = "too_large" | "empty" | "unsupported_format" | "old_excel" | "name_required";
export const UPLOAD_WORDS: Record<UploadRefusal, string> = {
  too_large: "That file is too large. Lists can be up to 50 MB.",
  empty: "That file is empty.",
  unsupported_format: "Upload a CSV, TSV or Excel (.xlsx) file.",
  old_excel: "That’s an old Excel file (.xls). Save it as .xlsx or CSV and upload it again.",
  name_required: "Give the list a name.",
};

// ---------------------------------------------------------------------------------------------------------------------
// The agent's Preview card.

/** `GET /api/agent/preview` (her held lead, no claim) and `POST /api/agent/preview { listId? }` (her held lead, else the next). */
export interface PreviewResponse {
  /** The lists she may call from now (ready, of a kind her team may make), with what is left on each. */
  lists: { id: string; name: string; purpose: ListPurpose; remaining: number }[];
  lead: PreviewLead | null;
  /** Why there is no lead: every list is finished, or none is ready for her. */
  empty: "no_lists" | "list_done" | null;
}

export interface PreviewLead {
  id: string;
  listId: string;
  listName: string;
  purpose: ListPurpose;
  /** The row's number in the file it came from. */
  row: number;
  name: string;
  company: string | null;
  email: string | null;
  reference: string | null;
  /** The list's extra columns, as header + value. */
  fields: { label: string; value: string }[];
  numbers: PreviewNumber[];
  /** The calls already made to this lead's numbers by this client (any source), newest first, at most 10. */
  attempts: { at: string; e164: string; display: string; result: string | null;
    /** Its wrap-up's outcome, else the system's own; stage 8b-2: `outcomeLabel` is the wrap-up's words in its set (null otherwise). */
    outcome: string | null; outcomeLabel?: string | null; agentName: string | null; source: string; interactionId: string }[];
  heldSince: string;
  /** She has placed a call from this hold already: "Next lead" closes it (Skip would put it back). */
  calledThisHold: boolean;
  /** Her call from this lead is still live. */
  onCall: boolean;
  /** The line it will be called from: its first active number's (each number has its own — `PreviewNumber.line`). */
  line: { label: string | null; number: string } | null;
  /** Plan 03 P7: the campaign its list is in — its ring time, and where the retry rules left the lead: the number to try next
   * (null = any; the card pre-selects it) and when it may be called again (null = now). Null on a list in no campaign. */
  campaign?: { id: string; name: string; ringSeconds: number; nextNumberId: string | null; nextEligibleAt: string | null } | null;
}

export interface PreviewNumber {
  id: string;
  display: string;
  e164: string;
  kind: "mobile" | "landline" | "other" | "unknown";
  label: string | null;
  active: boolean;
  /** Why it isn't dialable from this list (set at load). */
  inactiveReason: RowReason | null;
  /** The callee's IANA zone, and where it came from (their country, or the line's zone when the country has several). */
  zone: string;
  zoneSource: "number" | "line";
  /** The admission read now for this number (nothing recorded): "Calling permitted now", or the rules that refuse it,
   * first one the reason (`lib/outbound/rule-words.ts` `RULE_WORDS` has the sentence). Null for an inactive number. */
  admission: { verdict: "admitted" | "refused"; reasons: string[] } | null;
  /** The line this number would be called from (the caller ID chain's, else by its country and price — `dialLine`); absent
   * from an older server. */
  line?: { label: string | null; number: string } | null;
}

/** `POST /api/agent/preview/skip { leadId }`: Skip (back to the list, behind the rest) or, after a call, Next lead (closed). On a
 * campaign's list (plan 03 P7) "closed" means her hold is over: the lead itself rests for a retry, closes, or is held for a person. */
export type SkipResult = { status: "skipped" | "closed" } | { status: "refused"; reason: "not_yours" | "on_call" | "not_found" };

/** `POST /api/leads/[id]/call { agentSessionId, generation, numberId }` — the dial's 200, or 409 with one of these
 * (or the dial pad's own refusals: `admission_refused` + rule, `bounds`, `busy`, …). */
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
/** Upload limits. */
export const LIST_MAX_BYTES = 50 * 1024 * 1024;
export const LIST_MAX_ROWS = 100_000;
