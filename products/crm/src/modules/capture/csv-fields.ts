/**
 * The contacts import's columns and their words, apart from the import itself: the import wizard is a client component, and
 * `./csv` reaches the database, the job queue and, through them, server-only modules a browser bundle cannot
 * hold (a build fails on them).
 */
export type CsvField =
  | "firstName"
  | "lastName"
  | "fullName"
  | "email"
  | "phone"
  | "hqPhone"
  | "directPhone"
  | "jobTitle"
  | "linkedinUrl"
  | "companyName"
  | "leadSource"
  | "vertical"
  | "companySize"
  | "location"
  | "notes"
  | "doNotCall"
  | "skip";

export const CSV_FIELD_LABELS: Record<CsvField, string> = {
  firstName: "First name",
  lastName: "Last name",
  fullName: "Full name",
  email: "Email",
  phone: "Phone (mobile)",
  hqPhone: "Phone (HQ)",
  directPhone: "Phone (direct)",
  jobTitle: "Job title",
  linkedinUrl: "LinkedIn URL",
  companyName: "Company",
  leadSource: "Lead source",
  vertical: "Vertical",
  companySize: "Company size",
  location: "Region / location",
  notes: "Notes",
  doNotCall: "Do not call",
  skip: "(ignore)",
};
