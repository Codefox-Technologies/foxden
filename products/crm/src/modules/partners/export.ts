import { businessIsoString } from "@/common/business-days";
import { formatCentimes } from "@/common/money";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";
import type { PartnerRow } from "./repository";

/** Serialize the Partners list (as listed) to RFC-4180 CSV; the partner's own fields are the last columns (K2). */
export function partnersToCsv(rows: PartnerRow[], custom: readonly CustomField[] = [], names?: RelationNames): string {
  const headers = [
    // "Partnership name", not "Partner": the header the partners IMPORT matches
    // (/partnership[_ ]?name|partner[_ ]?name/) and the one `partners-example.csv`
    // ships. Exporting "Partner" meant the round trip everyone actually uses —
    // export, edit in Excel, re-import — found no name column and named each new
    // partner after its company instead, reported as a clean success.
    "Partnership name",
    "Kind",
    "Contact",
    "Company",
    "Email",
    "Status",
    "Commission %",
    "Agreement signed",
    "Signed on",
    "Nature of partnership",
    "Region",
    "Start date",
    "Payment reference",
    "Payment notes",
    "Owner",
    "Since",
    // How they are paid (K3), after the columns a file always had, so an older sheet's columns stay put.
    "Paid by",
    "Fixed amount per won deal",
  ];
  const body = rows.map((r) => [
    r.partner.name,
    r.partner.kind,
    r.contactName,
    r.companyName ?? "",
    r.email ?? "",
    r.partner.status,
    r.partner.commissionPct ?? "",
    r.partner.agreementSigned ? "yes" : "no",
    r.partner.agreementSignedAt ?? "",
    r.partner.partnershipNature ?? "",
    r.partner.location ?? "",
    r.partner.startDate ?? "",
    r.partner.paymentReference ?? "",
    r.partner.paymentNotes ?? "",
    r.ownerName ?? "",
    businessIsoString(r.partner.createdAt),
    r.partner.commissionKind,
    r.partner.commissionKind === "fixed" && r.partner.commissionFixedCentimes != null && r.partner.commissionFixedCurrency
      ? formatCentimes(r.partner.commissionFixedCentimes, r.partner.commissionFixedCurrency)
      : "",
  ]);
  return toCsv(...withCustomColumns(headers, body, custom, rows.map((r) => r.partner.customFields), names));
}
