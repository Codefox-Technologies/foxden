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
