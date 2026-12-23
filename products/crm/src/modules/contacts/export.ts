/** RFC-4180, CRLF-joined so Excel opens it cleanly. */

import { csvLine } from "@codefox/shared/files/csv.ts";
import { businessIsoString } from "@/common/business-days";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";

export function toCsv(headers: string[], rows: string[][]): string {
  // Excel and Sheets EXECUTE a field that opens with = + - @ tab or CR, and these values are
  // attacker-reachable, so every cell goes through the suite's guard (`@codefox/shared/files/csv.ts`): a
  // leading apostrophe pins it as text, except an E.164 phone number.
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
