import { parseCsv, unguardCsvFormula } from "@codefox/shared/files/csv.ts";
import type { ConsentBasis, ConsentKind, ImportFile, SuppressionReason } from "@/lib/db/schema";
import { cleanTag, splitTags } from "./contacts";
import { isEmail, normalizeEmail } from "./email";
import { figure, LIMITS, REASON_COPY } from "./words";
import { csvEntries, isZip, ZipRefused } from "./zip";
import { HEAD } from "@/lib/brand/head";
import { codeOf } from "@/lib/languages/codes";

/** No database and no store, so the screens, the tools and the worker read a file one way. */

export const IMPORT_LIMITS = {
  /** All the files together, once unzipped. */
  bytes: 40 * 1024 * 1024,
  rows: 250_000,
  files: 10,
  page: 500,
  problems: 1000,
  preview: 5,
} as const;

/** A topic's column is `topic:<id>`. */
export const BASE_FIELDS = ["email", "first_name", "last_name", "full_name", "company", "language", "tags", "do_not_mail", "attribute", "skip"] as const;
export type BaseField = (typeof BASE_FIELDS)[number];
export type Field = BaseField | `topic:${string}`;

export const FIELD_LABELS: Readonly<Record<BaseField, string>> = {
  email: "Email address",
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  company: "Company",
  language: "Language",
  tags: "Tags",
  do_not_mail: "Do not mail",
  attribute: "Keep as an attribute",
  skip: "Leave out",
};

export const isField = (v: unknown, topicIds: ReadonlySet<string>): v is Field =>
  typeof v === "string" && ((BASE_FIELDS as readonly string[]).includes(v) || (v.startsWith("topic:") && topicIds.has(v.slice(6))));

const MAILCHIMP_SYSTEM = new Set([
  "MEMBER_RATING",
  "OPTIN_TIME",
  "OPTIN_IP",
  "CONFIRM_TIME",
  "CONFIRM_IP",
  "LATITUDE",
  "LONGITUDE",
  "GMTOFF",
  "DSTOFF",
  "TIMEZONE",
  "CC",
  "REGION",
  "LAST_CHANGED",
  "LEID",
  "EUID",
  "NOTES",
  "TAGS",
  "UNSUB_TIME",
  "UNSUB_CAMPAIGN_TITLE",
  "UNSUB_CAMPAIGN_ID",
  "UNSUB_REASON",
  "UNSUB_REASON_OTHER",
  "CLEAN_TIME",
  "CLEAN_CAMPAIGN_TITLE",
  "CLEAN_CAMPAIGN_ID",
]);
const MAILCHIMP_MARKERS = ["MEMBER_RATING", "OPTIN_TIME", "CONFIRM_TIME", "LEID", "EUID", "LAST_CHANGED"];

export function isMailchimp(headers: readonly string[]): boolean {
  return headers.includes("Email Address") && MAILCHIMP_MARKERS.some((m) => headers.includes(m));
}

export function mailchimpPart(name: string, headers: readonly string[]): NonNullable<ImportFile["part"]> {
  const n = name.toLowerCase();
  if (/unsubscribed/.test(n)) return "unsubscribed";
  if (/cleaned/.test(n)) return "cleaned";
  if (/non[-_ ]?subscribed/.test(n)) return "nonsubscribed";
  if (/subscribed/.test(n)) return "subscribed";
  if (headers.includes("UNSUB_TIME")) return "unsubscribed";
  if (headers.includes("CLEAN_TIME")) return "cleaned";
  return "subscribed";
}

/** `topics` lets an export's `Topic: X` back in. */
export function guessField(heading: string, topics: ReadonlyArray<{ id: string; name: string }> = []): Field {
  const h = heading.trim().toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ");
  const topic = /^topic:\s*(.+)$/.exec(h);
  if (topic) {
    const found = topics.find((t) => t.name.trim().toLowerCase() === topic[1]!.trim());
    return found ? `topic:${found.id}` : "skip";
  }
  if (/^(do not mail|do-not-mail|suppressed|suppression|opted out|opt[ -]?out)$/.test(h)) return "do_not_mail";
  if (/^(first name|firstname|given name|forename|fname|prénom|prenom)$/.test(h)) return "first_name";
  if (/^(last name|lastname|surname|family name|lname|nom)$/.test(h)) return "last_name";
  if (/^(name|full name|fullname|contact|contact name|nom complet)$/.test(h)) return "full_name";
  if (/e-?mail|courriel/.test(h)) return "email";
  if (/^(tags?|labels?)$/.test(h)) return "tags";
  if (/^(language|lang|langue|preferred language|locale)$/.test(h)) return "language";
  if (/(company|organi[sz]ation|business name|employer|société|societe|entreprise)/.test(h) && !/(size|type|industry)/.test(h)) return "company";
  // About the record itself, which a person cannot set by importing it.
  if (/^(source|added|updated|archived|created|created at|updated at|added on)$/.test(h)) return "skip";
  // Worked out from what people do, never set by an import.
  if (/^score( threshold|:.*)?$/.test(h)) return "skip";
  return "attribute";
}

export function mailchimpMapping(headers: readonly string[]): Record<string, Field> {
  const out: Record<string, Field> = {};
  for (const h of headers) {
    if (h === "Email Address") out[h] = "email";
    else if (h === "First Name") out[h] = "first_name";
    else if (h === "Last Name") out[h] = "last_name";
    else if (h === "TAGS") out[h] = "tags";
    else if (/^language$/i.test(h)) out[h] = "language";
    else if (/^(company|company name|organization|organisation)$/i.test(h)) out[h] = "company";
    else if (MAILCHIMP_SYSTEM.has(h) || !h.trim()) out[h] = "skip";
    else out[h] = "attribute";
  }
  return out;
}

export interface ReadList {
  name: string;
  text: string;
  headers: string[];
  rows: string[][];
}

/** UTF-8, else the Windows code page a spreadsheet on Windows saves in. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function parseList(text: string): { headers: string[]; rows: string[][] } {
  const all = parseCsv(text, { delimiter: "auto" }).map((r) => r.map(unguardCsvFormula));
  const [head = [], ...rows] = all;
  return { headers: head.map((h) => h.trim()), rows };
}

export function readUploads(files: ReadonlyArray<{ name: string; bytes: Uint8Array }>): ReadList[] | { error: string } {
  if (files.length === 0) return { error: "Choose a CSV file, or Mailchimp's export (its zip, or the CSV files in it)." };
  const csvs: Array<{ name: string; bytes: Uint8Array }> = [];
  let total = 0;
  try {
    for (const f of files) {
      if (isZip(f.bytes)) {
        const inside = csvEntries(Buffer.from(f.bytes), IMPORT_LIMITS.bytes - total);
        if (inside.length === 0) return { error: `${f.name} holds no CSV file.` };
        for (const e of inside) {
          total += e.bytes.length;
          csvs.push(e);
        }
      } else if (/\.(csv|txt)$/i.test(f.name) || !/\.[a-z0-9]{2,5}$/i.test(f.name)) {
        total += f.bytes.length;
        csvs.push(f);
      } else {
        return { error: `${f.name} is not a CSV file or a zip of them: save a spreadsheet as CSV first.` };
      }
      if (total > IMPORT_LIMITS.bytes) return { error: `An import takes at most ${IMPORT_LIMITS.bytes / (1024 * 1024)} MB of files: split the list.` };
    }
  } catch (err) {
    if (err instanceof ZipRefused) return { error: err.message };
    throw err;
  }
  if (csvs.length > IMPORT_LIMITS.files) return { error: `An import takes at most ${IMPORT_LIMITS.files} files.` };
  const out: ReadList[] = [];
  let rows = 0;
  for (const f of csvs) {
    const text = decodeText(f.bytes);
    const parsed = parseList(text);
    if (parsed.headers.length === 0 || parsed.headers.every((h) => !h)) return { error: `${f.name} is empty.` };
    rows += parsed.rows.length;
    if (rows > IMPORT_LIMITS.rows) return { error: `An import takes at most ${figure(IMPORT_LIMITS.rows)} rows: split the list.` };
    out.push({ name: f.name, text, ...parsed });
  }
  return out;
}

export interface Candidate {
  email: string;
  normalizedEmail: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  /** Never guessed. */
  language: string | null;
  tags: string[];
  attributes: Record<string, string>;
  /** `explicit`: the row's own column said it, rather than the import's one topic for everyone in it. */
  topics: Array<{ topicId: string; kind: ConsentKind; basis: ConsentBasis; evidence: Record<string, string>; explicit?: boolean }>;
  suppress: { reason: SuppressionReason; note: string | null } | null;
}

export type RowReason = "no_email" | "bad_email" | "too_long";

export const ROW_REASON_COPY: Readonly<Record<RowReason, string>> = {
  no_email: "No email address",
  bad_email: "Not an email address",
  too_long: `A value is longer than ${HEAD.name} keeps`,
};

/** A do-not-mail cell as the reason it names, or null for an address that may be mailed. */
export function readDoNotMail(cell: string): SuppressionReason | null {
  const v = cell.trim().toLowerCase();
  if (!v || /^(no|n|false|0)$/.test(v)) return null;
  for (const [reason, words] of Object.entries(REASON_COPY) as Array<[SuppressionReason, string]>) {
    if (v === reason || v === words.toLowerCase()) return reason;
  }
  return "manual";
}

export function readTopicCell(cell: string): { kind: ConsentKind; basis: ConsentBasis } | null {
  const v = cell.trim().toLowerCase();
  if (/^(subscribed|yes|y|true|1)$/.test(v)) return { kind: "subscribed", basis: "consent" };
  if (v === "subscribed as a customer") return { kind: "subscribed", basis: "customer" };
  if (v === "unsubscribed") return { kind: "unsubscribed", basis: "consent" };
  if (v === "pending" || v === "waiting to confirm") return { kind: "pending", basis: "consent" };
  return null;
}

export interface RowContext {
  headers: readonly string[];
  mapping: Readonly<Record<string, string>>;
  part?: ImportFile["part"];
  topicId: string | null;
  /** Kept on each consent event: the import, the file, and the member's own words. */
  evidence: Record<string, string>;
}

export function readRow(row: readonly string[], ctx: RowContext): Candidate | RowReason {
  const c: Candidate = { email: "", normalizedEmail: "", firstName: null, lastName: null, company: null, language: null, tags: [], attributes: {}, topics: [], suppress: null };
  let full: string | null = null;
  const cellOf = (name: string): string => {
    const i = ctx.headers.indexOf(name);
    return i >= 0 ? (row[i] ?? "").trim() : "";
  };
  for (let i = 0; i < ctx.headers.length; i++) {
    const heading = ctx.headers[i]!;
    const field = ctx.mapping[heading] ?? "skip";
    const value = (row[i] ?? "").trim();
    if (!value || field === "skip") continue;
    switch (field) {
      case "email":
        if (!c.email) c.email = value;
        break;
      case "first_name":
        c.firstName = value;
        break;
      case "last_name":
        c.lastName = value;
        break;
      case "full_name":
        full = value;
        break;
      case "company":
        c.company = value;
        break;
      case "language":
        // A language Growth does not know is left out, never guessed.
        c.language = codeOf(value) ?? c.language;
        break;
      case "tags":
        c.tags.push(...splitTags(value));
        break;
      case "do_not_mail": {
        const reason = readDoNotMail(value);
        if (reason) c.suppress = { reason, note: null };
        break;
      }
      case "attribute":
        if (heading.trim()) c.attributes[heading.trim()] = value;
        break;
      default:
        if (field.startsWith("topic:")) {
          const read = readTopicCell(value);
          if (read) c.topics.push({ topicId: field.slice(6), ...read, evidence: { ...ctx.evidence }, explicit: true });
        }
    }
  }
  if (full && !c.firstName && !c.lastName) {
    const [first, ...rest] = full.split(/\s+/);
    c.firstName = first ?? null;
    c.lastName = rest.join(" ") || null;
  }
  if (!c.email) return "no_email";
  if (!isEmail(c.email)) return "bad_email";
  c.normalizedEmail = normalizeEmail(c.email);
  c.tags = [...new Set(c.tags.map(cleanTag).filter(Boolean))].sort();
  if (
    (c.firstName?.length ?? 0) > LIMITS.name ||
    (c.lastName?.length ?? 0) > LIMITS.name ||
    (c.company?.length ?? 0) > LIMITS.company ||
    c.tags.some((t) => t.length > LIMITS.tag) ||
    c.tags.length > LIMITS.tags ||
    Object.keys(c.attributes).length > LIMITS.attributes ||
    Object.entries(c.attributes).some(([k, v]) => k.length > LIMITS.attributeKey || v.length > LIMITS.attributeValue)
  ) {
    return "too_long";
  }

  // A Mailchimp file says what each row's state is by which file it is in.
  if (ctx.part === "unsubscribed") {
    c.suppress = { reason: "unsubscribed", note: "Unsubscribed in Mailchimp" };
    if (ctx.topicId) c.topics.push({ topicId: ctx.topicId, kind: "unsubscribed", basis: "consent", evidence: { ...ctx.evidence, ...times(cellOf, ["UNSUB_TIME"]) } });
  } else if (ctx.part === "cleaned") {
    c.suppress = { reason: "bounced", note: "Cleaned in Mailchimp" };
  } else if ((ctx.part === undefined || ctx.part === "subscribed") && ctx.topicId && !c.topics.some((t) => t.topicId === ctx.topicId)) {
    // Unless the row's own column for it says otherwise.
    c.topics.unshift({ topicId: ctx.topicId, kind: "subscribed", basis: "consent", evidence: { ...ctx.evidence, ...times(cellOf, ["OPTIN_TIME", "CONFIRM_TIME"]) } });
  }
  return c;
}

function times(cellOf: (name: string) => string, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = cellOf(n);
    if (v) out[n.toLowerCase()] = v;
  }
  return out;
}
