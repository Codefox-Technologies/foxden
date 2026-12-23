/**
 * Apart from the import itself: the wizard is a client component, and `./csv` reaches the database and
 * server-only modules, which fail a browser bundle.
 */
export type CompanyCsvField = "name" | "website" | "phone" | "notes" | "skip";

export const COMPANY_CSV_FIELD_LABELS: Record<CompanyCsvField, string> = {
  name: "Name",
  website: "Website",
  phone: "Phone",
  notes: "Notes",
  skip: "(ignore)",
};
