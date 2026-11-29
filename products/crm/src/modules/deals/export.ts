/**
 * CSV export for deals — the read-side complement to the board/table view.
 * Reuses the RFC-4180 `toCsv` serializer from the contacts export (a field is
 * quoted only when it contains a comma, double-quote, CR or LF; embedded quotes
 * are doubled; rows are CRLF-joined so Excel opens them cleanly).
 */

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
  // A `date` column, so already "YYYY-MM-DD" — unlike createdAt there is no
  // time to serialize away, and calling toISOString() on it would throw.
  expectedClose: string | null;
  /** Read back by the import (FNC-527): which pipeline, who the contact is, when it closed. */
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
    // Appended rather than slotted beside Created: this file was never a mirror
    // of the board's column order, so moving eight columns to pretend otherwise
    // would break every saved spreadsheet for nothing.
    d.expectedClose ?? "",
    // Appended for the same reason, and so the file imports straight back in.
    d.pipelineName ?? "",
    d.contactEmail ?? "",
    d.contactPhone ?? "",
    d.wonAt ? businessDateString(d.wonAt) : d.lostAt ? businessDateString(d.lostAt) : "",
  ]);
  return toCsv(...withCustomColumns(headers, rows, custom, deals.map((d) => d.customFields), names));
}
