/**
 * The company import's columns and their words, apart from the import itself: the import wizard is a client component, and
 * `./csv` reaches the database, the job queue and, through them, server-only modules a browser bundle cannot
 * hold (a build fails on them).
 */
export type CompanyCsvField = "name" | "website" | "phone" | "notes" | "skip";

export const COMPANY_CSV_FIELD_LABELS: Record<CompanyCsvField, string> = {
  name: "Name",
  website: "Website",
  phone: "Phone",
  notes: "Notes",
  skip: "(ignore)",
};
