import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { resultsReports } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { answerQuestion, type Answer, type Cell } from "./query";
import { openReport, questionOf } from "./reports";
import { partFp, reportPerson, rideOf } from "./riders";
import { REPORT_REFUSE, REPORT_WORDS, RIDE_WORDS } from "./words";

/**
 * The saved reports a Results mail carries, each as its releaser may read it now, its top five rows. A report is left
 * out with a note while it changed since the mail was released or now names people; silently when it is archived,
 * gone or no longer the releaser's to open.
 */

const MAIL_ROWS = 5;

type Mail = typeof resultsReports.$inferSelect;
export interface MailedReport {
  id: string;
  name: string;
  rows: Array<readonly [string, string]>;
  total: string | null;
  /** Only for a reader who may see revenue. */
  manager: boolean;
}

const cellText = (c: Cell) => (c === null ? "none" : typeof c === "number" ? c.toLocaleString("en-GB") : String(c));

export function mailRows(a: Pick<Answer, "columns" | "rows" | "totals">): { rows: Array<readonly [string, string]>; total: string | null } {
  const groups = a.columns.filter((c) => c.role === "group" || c.role === "column");
  const figures = a.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.role === "measure" || c.role === "currency");
  const label = (cells: Cell[]) => groups.map((_, i) => cellText(cells[i] ?? null)).join(", ") || REPORT_WORDS.total;
  const value = (cells: Cell[]) => figures.map(({ c, i }) => (c.role === "currency" ? cellText(cells[i] ?? null) : `${c.label} ${cellText(cells[i] ?? null)}`)).join(", ");
  const grouped = a.columns.some((c) => c.role === "group");
  const rows = a.rows.slice(0, MAIL_ROWS).map((r) => (grouped ? ([label(r.cells), value(r.cells)] as const) : ([cellText(r.cells[0] ?? null), r.cells.slice(1).map(cellText).join(", ")] as const)));
  const totals = a.totals.map((t) => (grouped ? value(t.cells) : `Count ${cellText(t.cells[0] ?? null)}`));
  return { rows, total: totals.length ? `${REPORT_WORDS.total}: ${totals.join("; ")}` : null };
}

/** A preview passes `viewer`: it is answered with the previewing person's own rights, whoever released the mail. */
export async function mailedReports(dbx: DbOrTx, mail: Mail, period: { from: string; to: string }, now = new Date(), viewer?: User): Promise<{ reports: MailedReport[]; notes: string[] }> {
  const out = { reports: [] as MailedReport[], notes: [] as string[] };
  if (!mail.reportIds.length || (!viewer && !mail.releasedBy)) return out;
  const by = viewer ?? await reportPerson(dbx, mail.releasedBy);
  if (!by) return out;
  let named = false;
  for (const id of mail.reportIds) {
    const part = mail.parts[id];
    if (!part || (part.manager && !canManage(by))) continue;
    const r = await openReport(dbx, by, id);
    if ("error" in r || r.state !== "live") continue;
    if (partFp(r) !== part.fp) {
      out.notes.push(RIDE_WORDS.changed);
      continue;
    }
    if (rideOf(r).names) {
      out.notes.push(RIDE_WORDS.names);
      named = true;
      continue;
    }
    const q = questionOf(r, { from: period.from, to: period.to });
    if ("error" in q) continue;
    const a = await answerQuestion(dbx, q, { now, viewer: by });
    if ("error" in a) {
      if (a.error === REPORT_REFUSE.slow) out.notes.push(a.error);
      continue;
    }
    out.reports.push({ id, name: r.name, ...mailRows(a), manager: part.manager });
  }
  if (named)
    await tellManagers(dbx, {
      topic: "trouble",
      tone: "warning",
      title: RIDE_WORDS.toldMail(mail.name),
      body: RIDE_WORDS.toldMailBody,
      href: `/results/reports/mails/${mail.id}`,
      groupKey: `results_report_names:${mail.id}:${now.toISOString().slice(0, 10)}`,
    });
  return out;
}
