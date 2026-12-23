import { csvLine } from "@codefox/shared/files/csv.ts";
import { periodRange, compareRange } from "@/lib/analytics/period";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { PgDialect } from "drizzle-orm/pg-core";
import { pgClient, type Db, type DbOrTx } from "@/lib/db/client";
import { columnOf, datasetOf } from "./datasets";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { answerColumns, answerQuestion, bounded, countStatement, isTimedOut, listStatement, namesPeople, needsRevenueEye, type Question } from "./query";
import type { Refused } from "@/lib/access/manage";
import { openReport, questionOf } from "./reports";
import { questionLine } from "./view";
import { REPORT_LIMITS, REPORT_REFUSE, REPORT_WORDS } from "./words";

/**
 * A saved report as a CSV, streamed a page at a time and every cell formula-guarded (`csvLine`). A list stops at the
 * read cap and says so on its last line. It is read with the person's own rights: a report that can name people is a
 * manager's to export, anything else anyone's who may open it. The activity entry holds the report's id and the row
 * count only.
 */

const PAGE = 200;
const dialect = new PgDialect();

/** Why this person may not export this question, or null. */
export const exportRefusal = (by: Pick<User, "role">, q: Question): string | null => (namesPeople(q) && !canManage(by) ? REPORT_REFUSE.exportPeople : null);

const cell = (v: unknown) => (v === null || v === undefined ? "" : v);

/**
 * The file's lines, each ending in CRLF. `onDone` is told how many data rows it held, and whether the cap stopped it,
 * once the last line is out.
 */
export async function* reportCsvLines(
  dbx: DbOrTx,
  name: string,
  q: Question,
  opts: { viewer: User; now?: Date; cap?: number; onDone?: (rows: number, capped: boolean) => Promise<void>; /** A first line of its own (a mailed link's: no filter values). */ line?: string },
): AsyncGenerator<string> {
  const entry = datasetOf(q.dataset)!;
  // The person's own rights now: a question that needs the revenue eye is never read without it.
  if (needsRevenueEye(q) && !(await mayReadRevenue(dbx, opts.viewer))) throw new Error(REPORT_REFUSE.revenue);
  const d = entry.prepare ? await entry.prepare(dbx, q) : entry;
  const now = opts.now ?? new Date();
  const cap = opts.cap ?? REPORT_LIMITS.read;
  const range = periodRange(q.period, now);
  const before = compareRange(range, q.compare);
  yield `${csvLine([(opts.line ?? questionLine(name, q, range)) + (before ? ` Compared with ${before.from} to ${before.to}.` : "")])}\r\n`;
  const columns = answerColumns(q);

  if (!q.groupBy.length) {
    yield `${csvLine(columns.map((c) => c.label))}\r\n`;
    const cols = q.columns.map((c) => columnOf(d, c)!);
    let rows = 0;
    let capped = false;
    // One statement read through one cursor, a page at a time: paging by key ran the whole list again for every page. The
    // connection's setting is put back before it goes back.
    const conn = await pgClient().reserve();
    try {
      await conn`SELECT set_config('statement_timeout', ${String(REPORT_LIMITS.seconds * 1000)}, false)`;
      const { sql: text, params } = dialect.sqlToQuery(listStatement(q, range, null, d, cap + 1));
      for await (const page of conn.unsafe<Array<Record<string, unknown>>>(text, params as never[]).cursor(PAGE)) {
        const shown = page.slice(0, cap - rows);
        if (shown.length) yield shown.map((r) => `${csvLine(cols.map((_, i) => cell(r[`c${i}`])))}\r\n`).join("");
        rows += shown.length;
        if (shown.length < page.length) {
          capped = true;
          break;
        }
      }
    } catch (e) {
      if (!isTimedOut(e)) throw e;
      yield `${csvLine([REPORT_REFUSE.slow])}\r\n`;
      return;
    } finally {
      await conn`RESET statement_timeout`.catch(() => {});
      conn.release();
    }
    const counts = await bounded(dbx, async (tx) => ({
      n: Number([...(await tx.execute<{ n: string }>(countStatement(q, range, d)))][0]?.n ?? 0),
      m: before ? Number([...(await tx.execute<{ n: string }>(countStatement(q, before, d)))][0]?.n ?? 0) : 0,
    }));
    if ("error" in counts) {
      yield `${csvLine([counts.error])}\r\n`;
      return;
    }
    yield `${csvLine([REPORT_WORDS.total, counts.n])}\r\n`;
    if (before) yield `${csvLine([REPORT_WORDS.before(REPORT_WORDS.total), counts.m])}\r\n`;
    if (capped) yield `${csvLine([REPORT_WORDS.capped(cap)])}\r\n`;
    if (opts.onDone) await opts.onDone(rows, capped);
    return;
  }

  const a = await answerQuestion(dbx, q, { now, viewer: opts.viewer });
  if ("error" in a) {
    // A cut is said on the file's last line, as the cap is; anything else was refused before the first line.
    if (a.error !== REPORT_REFUSE.slow) throw new Error(a.error);
    yield `${csvLine([a.error])}\r\n`;
    return;
  }
  const measures = columns.filter((c) => c.role === "measure");
  yield `${csvLine([...columns.map((c) => c.label), ...(before ? measures.map((m) => REPORT_WORDS.before(m.label)) : [])])}\r\n`;
  const line = (cells: unknown[], was: Array<number | null> | undefined) => `${csvLine([...cells.map(cell), ...(before ? (was ?? measures.map(() => null)).map(cell) : [])])}\r\n`;
  const named = (cells: unknown[], word: string) => [word, ...cells.slice(1)];
  let out = "";
  for (const r of a.rows) out += line(r.cells, r.before);
  for (const o of a.other) out += line(named(o.cells, REPORT_WORDS.other(o.groups)), o.before);
  for (const t of a.totals) out += line(named(t.cells, REPORT_WORDS.total), t.before);
  if (a.money) out += `${csvLine([REPORT_WORDS.money])}\r\n`;
  yield out;
  if (opts.onDone) await opts.onDone(a.rows.length, false);
}

/** The export is recorded once the last line is out. */
export async function openReportExport(
  db: Db,
  by: User,
  reportId: string,
  over: Parameters<typeof questionOf>[1],
  opts: { now?: Date; cap?: number } = {},
): Promise<Refused | { lines: AsyncGenerator<string>; filename: string }> {
  const r = await openReport(db, by, reportId);
  if ("error" in r) return r;
  const q = questionOf(r, over);
  if ("error" in q) return q;
  const no = exportRefusal(by, q);
  if (no) return { error: no };
  if (needsRevenueEye(q) && !(await mayReadRevenue(db, by))) return { error: REPORT_REFUSE.revenue };
  const slug = r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  return { lines: reportCsvLines(db, r.name, q, { ...opts, viewer: by, onDone: (rows) => recordReportExport(db, by, r.id, rows, q) }), filename: `${slug}-${day}.csv` };
}

export async function recordReportExport(db: Db, by: User, reportId: string, rows: number, q: Question): Promise<void> {
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "saved_report.exported", targetType: "report", targetId: reportId, meta: { rows, names_people: namesPeople(q) } });
}
