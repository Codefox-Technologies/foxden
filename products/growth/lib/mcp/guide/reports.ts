import { HEAD } from "@/lib/brand/head";

/**
 * The line is at most 100 characters, and the index has little room left, so keep it as short as it is; the guide
 * at most 1,500, starting "Reports: ", and names only tools that exist.
 */
export const REPORTS_LINE = "saved reports over every table, and CSVs by email";
export const REPORTS_GUIDE =
  "Reports: list_datasets names what can be asked (each dataset's columns, groupings, measures and what one row is); run_report answers a question once, get_report reads a saved one. " +
  "One dataset a report, up to two groupings (the second within the first), measures with a grouping only; at most 200 groups, the rest one Other row that says how many, and a totals row over everything. A list pages by next. " +
  "add_report saves one (yours, or everyone's), update_report changes it with get_report's fingerprint, archive_report puts it away. " +
  "create_results_share and create_results_report carry reports by report_ids; adding one waits for a person. " +
  `A report reads ${HEAD.name}'s own tables live and copies nothing; it may name people inside ${HEAD.name}, never on a share or in a mail. The revenue datasets are for people who can see revenue.`;
export const REPORTS_TITLE = "";
