import { businessDateString, businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";

interface ExportableDeal {
  title: string;
  stageName: string;
  status: string;
  valueCentimes: bigint | null;
  currency: string;
  contactName: string;
  companyName: string | null;
  source: string;
  ownerName: string | null;
  createdAt: Date;
  // A `date` column, already "YYYY-MM-DD": calling toISOString() on it would throw.
  expectedClose: string | null;
  pipelineName?: string;
  contactEmail?: string | null;
  contactPhone?: string | null;
  wonAt?: Date | null;
  lostAt?: Date | null;
  customFields?: Record<string, unknown>;
}

export function dealsToCsv(deals: ExportableDeal[], custom: readonly CustomField[] = [], names?: RelationNames): string {
  const headers = [
    "Title",
    "Stage",
    "Status",
    "Value",
    "Currency",
    "Contact",
    "Company",
    "Source",
    "Owner",
    "Created",
    "Close date",
    "Pipeline",
    "Contact email",
    "Contact phone",
    "Closed on",
  ];
  const rows = deals.map((d) => [
    d.title,
    d.stageName,
    d.status,
    d.valueCentimes != null ? (Number(d.valueCentimes) / 100).toFixed(2) : "",
    d.currency,
    d.contactName,
    d.companyName ?? "",
    d.source,
    d.ownerName ?? "",
    businessIsoString(d.createdAt),
    // New columns are appended, never slotted in: moving one would break saved spreadsheets.
    d.expectedClose ?? "",
    // Appended for the same reason, and so the file imports straight back in.
    d.pipelineName ?? "",
    d.contactEmail ?? "",
    d.contactPhone ?? "",
    d.wonAt ? businessDateString(d.wonAt) : d.lostAt ? businessDateString(d.lostAt) : "",
  ]);
  return toCsv(...withCustomColumns(headers, rows, custom, deals.map((d) => d.customFields), names));
}
