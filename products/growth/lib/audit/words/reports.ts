import type { AreaWords } from "@/lib/audit/words";

/**
 * A saved report's keys are `saved_report.*`; `report.*` are analytics' Results mails'. Each entry names the report
 * by id only.
 */
export const reportsWords: AreaWords = {
  "saved_report.added": () => "saved a report",
  "saved_report.changed": () => "changed a saved report",
  "saved_report.duplicated": () => "duplicated a saved report",
  "saved_report.archived": () => "archived a saved report",
  "board.added": () => "made a board",
  "board.changed": () => "changed a board",
  "board.archived": () => "archived a board",
  "saved_report.exported": (e) => `exported a saved report${e.meta.names_people ? " that names people" : ""} (${Number(e.meta.rows ?? 0)} rows)`,
};
