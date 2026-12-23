import { businessIsoString } from "@/common/business-days";
import { formatCentimes } from "@/common/money";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";
import type { PartnerRow } from "./repository";

export function partnersToCsv(rows: PartnerRow[], custom: readonly CustomField[] = [], names?: RelationNames): string {
  const headers = [
    // "Partnership name", not "Partner": the import matches this header, so a re-imported export would
    // otherwise name each new partner after its company.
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
    // New columns go after the ones a file always had, so an older sheet's columns stay put.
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
