import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";
import type { LeadRow } from "./repository";

/**
 * Serialize the leads bucket (as listed) to RFC-4180 CSV.
 *
 * The columns follow the list's own order, because this file is a snapshot of
 * that screen and a spreadsheet whose columns run in a different order than the
 * table they came from is its own small lie.
 *
 * **Job title** and **Region** were on the screen and missing here until
 * 3 September, when Bastian asked for exactly those two and explicitly declined
 * Last touch (then called Last contacted), which is the expensive one: it is a correlated lookup per
 * row, and the export runs at a 50,000-row limit, so the route still passes
 * `withLastContacted: false`.
 *
 * Both new headers are ones `guessMapping` already recognises ("Job title" ->
 * jobTitle, "Region" -> location), so an export can be edited and fed back
 * through the leads importer without a human re-mapping the columns.
 *
 * The one header that must NOT be recognised is the source column. It carries
 * the `contact_source` enum, but `guessMapping` reads a bare "Source" as the
 * free-text acquisition channel (`leads.lead_source`) and the leads importer
 * auto-maps with no human step — so a re-imported row put "website" or "manual"
 * in a column that means "ZoomInfo" or "Sales Navigator". The enum is hard-set
 * to "import" on the way in regardless, so the header says "Source (system)",
 * falls through to `skip`, and round-trips as the read-only thing it is.
 *
 * Direct/HQ phone and LinkedIn are the exception to the snapshot rule above:
 * they are not on the screen, so they sit with Email and Phone rather than on
 * the end. `listLeads` already joins all three and the importer reads all three
 * back — `public/leads-example.csv` advertises them as importable — so the
 * export was handing back less than the CRM's own import template. For an
 * unconverted lead they appeared in no export at all, because the contacts
 * export is hard-scoped to converted people.
 *
 * **Lead source** is the channel the team picks on every lead from its own
 * configured list, and it was in no export at all; "Lead source" is the header
 * `guessMapping` reads back into it. **Status** is written the way the lead
 * list names the stage (`stage`), not as the stored slug.
 */
export function leadsToCsv(
  rows: LeadRow[],
  stage: (slug: string) => string = (slug) => slug,
  /** The leads' own fields, appended under their labels (Corwin). */
  custom: readonly CustomField[] = [],
  /** A relation's records, so its cell names the record (Corwin). */
  names?: RelationNames,
  /** What a lead source is called on screen (`leadSourceLabel`); the importer reads the name back by its slug. */
  sourceName: (value: string) => string = (value) => value,
  /** What the channel a lead came in by is called on screen (the list's Channel column): "Manual", not "manual". */
  channelName: (value: string) => string = (value) => value,
): string {
  const headers = [
    "Name",
    "Job title",
    "Company",
    "Email",
    "Phone",
    "Direct phone",
    "HQ phone",
    "LinkedIn",
    "Lead source",
    "Source (system)",
    "Status",
    "Region",
    "Owner",
    "Deal",
    "Received",
  ];
  const body = rows.map((r) => [
    r.contactName,
    r.jobTitle ?? "",
    r.companyName ?? "",
    r.email ?? "",
    r.phone ?? "",
    r.directPhone ?? "",
    r.hqPhone ?? "",
    r.linkedinUrl ?? "",
    r.lead.leadSource ? sourceName(r.lead.leadSource) : "",
    channelName(r.lead.source),
    stage(r.lead.status),
    r.lead.location ?? "",
    r.ownerName ?? "",
    r.dealTitle ?? "",
    businessIsoString(r.lead.createdAt),
  ]);
  return toCsv(...withCustomColumns(headers, body, custom, rows.map((r) => r.lead.customFields), names));
}
