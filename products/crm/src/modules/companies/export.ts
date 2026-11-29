/**
 * CSV export for companies — reuses the RFC-4180 `toCsv` serializer from the
 * contacts export (a field is quoted only when it contains a comma, quote, CR
 * or LF; embedded quotes doubled; rows CRLF-joined so Excel opens them cleanly).
 */

import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";

interface ExportableCompany {
  name: string;
  website: string | null;
  phone: string | null;
  contactCount: number;
  openDeals: number;
  createdAt: Date;
  customFields?: Record<string, unknown>;
}

export function companiesToCsv(companies: ExportableCompany[], custom: readonly CustomField[] = [], names?: RelationNames): string {
  const headers = ["Name", "Website", "Phone", "Contacts count", "Open deals", "Added"];
  const rows = companies.map((c) => [
    c.name,
    c.website ?? "",
    c.phone ?? "",
    String(c.contactCount),
    String(c.openDeals),
    businessIsoString(c.createdAt),
  ]);
  return toCsv(...withCustomColumns(headers, rows, custom, companies.map((c) => c.customFields), names));
}
