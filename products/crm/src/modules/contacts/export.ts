/**
 * CSV export for contacts — the read-side complement to the import wizard.
 * Serialization is RFC-4180: a field is quoted only when it contains a comma,
 * double-quote, CR or LF, and embedded quotes are doubled. Rows are CRLF-joined
 * so Excel opens them cleanly.
 */

import { csvLine } from "@codefox/shared/files/csv.ts";
import { businessIsoString } from "@/common/business-days";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";

export function toCsv(headers: string[], rows: string[][]): string {
  // Quoting is not enough on its own: Excel and Sheets EXECUTE a field that
  // opens with = + - @ tab or CR. The values here arrive from the website
  // contact form, LinkedIn scrapes and Lusha, all attacker-reachable, so every
  // cell goes through the suite's one guard (`@codefox/shared/files/csv.ts`):
  // a leading apostrophe pins it as text, except an E.164 phone number, which
  // holds no letter and so can call or reference nothing.
  return [headers, ...rows].map((cols) => csvLine(cols)).join("\r\n");
}

interface ExportableContact {
  firstName: string;
  lastName: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  directPhone: string | null;
  hqPhone: string | null;
  linkedinUrl: string | null;
  companyName: string | null;
  source: string | null;
  preferredLanguage: string | null;
  createdAt: Date;
  customFields?: Record<string, unknown>;
}

export function contactsToCsv(contacts: ExportableContact[], custom: readonly CustomField[] = [], names?: RelationNames): string {
  const headers = [
    "First name",
    "Last name",
    "Job title",
    "Email",
    "Mobile",
    "Direct phone",
    "HQ phone",
    "LinkedIn",
    "Company",
    "Source",
    "Language",
    "Created",
  ];
  const rows = contacts.map((c) => [
    c.firstName ?? "",
    c.lastName ?? "",
    c.jobTitle ?? "",
    c.email ?? "",
    c.phone ?? "",
    c.directPhone ?? "",
    c.hqPhone ?? "",
    c.linkedinUrl ?? "",
    c.companyName ?? "",
    c.source ?? "",
    c.preferredLanguage ?? "",
    businessIsoString(c.createdAt),
  ]);
  return toCsv(...withCustomColumns(headers, rows, custom, contacts.map((c) => c.customFields), names));
}
