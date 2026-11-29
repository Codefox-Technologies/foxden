/**
 * CSV export for tasks — the read-side complement to the tasks list.
 * Reuses the RFC-4180 `toCsv` serializer from the contacts export (a field is
 * quoted only when it contains a comma, double-quote, CR or LF; embedded quotes
 * are doubled; rows are CRLF-joined so Excel opens them cleanly).
 */

import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";

interface ExportableTask {
  title: string;
  contactName: string | null;
  dealTitle: string | null;
  ownerName: string | null;
  dueAt: Date | null;
  slaKind: string | null;
  completedAt: Date | null;
  /** Read back by the import (FNC-528). */
  kind?: string | null;
  companyName?: string | null;
}

/** open / overdue / done — same derivation the list page and filters use. */
function taskStatus(t: {
  completedAt: Date | null;
  dueAt: Date | null;
}): "open" | "overdue" | "done" {
  if (t.completedAt) return "done";
  if (t.dueAt && t.dueAt.getTime() < Date.now()) return "overdue";
  return "open";
}

export function tasksToCsv(tasks: ExportableTask[]): string {
  // Kind, Company and Done on appended (FNC-528) so the file imports straight back in.
  const headers = ["Title", "Contact", "Deal", "Owner", "Due", "SLA", "Status", "Kind", "Company", "Done on"];
  const rows = tasks.map((t) => [
    t.title,
    t.contactName ?? "",
    t.dealTitle ?? "",
    t.ownerName ?? "",
    t.dueAt ? businessIsoString(t.dueAt) : "",
    t.slaKind ?? "",
    taskStatus(t),
    t.kind ?? "",
    t.companyName ?? "",
    t.completedAt ? businessIsoString(t.completedAt) : "",
  ]);
  return toCsv(headers, rows);
}
