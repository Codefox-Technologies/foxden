import type { ReactNode } from "react";
import { dayWords } from "@/lib/time/words";
import { FluidDelta } from "@/packages/brand/react/FluidCharts";
import { hasServiceMark, ServiceMark, type ServiceMarkId } from "@/packages/brand/react/ServiceMark";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import type { Answer, AnswerColumn, AnswerRow, Cell } from "@/lib/reports/query";
import { groupWords, REPORT_WORDS, valueWords } from "@/lib/reports/words";

const num = (v: number) => v.toLocaleString("en-GB");
const money = (v: number) => (v / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * An empty group is named for its column, as the chart above it names it ("No platform"); any other
 * empty cell is "None".
 */
function cellWords(c: Pick<AnswerColumn, "type"> & { id?: string; label?: string; role?: AnswerColumn["role"] }, v: Cell): ReactNode {
  if ((v === null || v === "") && c.role === "group" && c.label) return <span className="growth-muted">{groupWords(c as { label: string }, v)}</span>;
  if (v === null || v === "") return <span className="growth-muted">None</span>;
  if (c.type === "count" || c.type === "number") return num(Number(v));
  if (c.type === "money") return money(Number(v));
  if (c.type === "day" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dayWords(v);
  if (c.type === "bool") return v ? "Yes" : "No";
  return valueWords(c.id, String(v));
}

const MARKED_COLUMNS = new Set(["network", "platform", "source"]);
export function markOf(c: { id?: string }, v: Cell): ServiceMarkId | null {
  if (!c.id || !MARKED_COLUMNS.has(c.id) || typeof v !== "string") return null;
  // An ad platform "google" is Google Ads; a source "google" is Google itself.
  const id = c.id === "platform" && v === "google" ? "google_ads" : v;
  return hasServiceMark(id) ? id : null;
}

const change = (now: Cell, was: number | null): number | null => {
  if (was === null || was === 0 || typeof now !== "number") return null;
  return Math.round(((now - was) / was) * 1000) / 10;
};

export function ReportTable({ answer, caption, footer }: { answer: Pick<Answer, "columns" | "rows" | "other" | "totals" | "compareRange">; caption: string; footer?: ReactNode }) {
  const cols = answer.columns;
  const measureAt = cols.map((c, i) => (c.role === "measure" ? cols.slice(0, i).filter((x) => x.role === "measure").length : -1));
  const listed = !cols.some((c) => c.role === "measure");
  const compared = answer.compareRange !== null;
  const row = (r: AnswerRow, key: string, word: string | null) => (
    <Tr key={key}>
      {cols.map((c, i) => {
        const v = r.cells[i] ?? null;
        const first = i === 0 && word !== null;
        const m = measureAt[i]!;
        const was = m >= 0 && r.before ? (r.before[m] ?? null) : null;
        return (
          <Td key={c.id} label={c.label} numeric={c.role === "measure"}>
            {first ? <strong>{word}</strong> : word !== null && c.role === "group" ? null : word !== null && c.role === "measure" ? <strong>{cellWords(c, v)}</strong> : markOf(c, v) ? (
              <span className="growth-report-marked">
                <ServiceMark service={markOf(c, v)!} />
                {cellWords(c, v)}
              </span>
            ) : c.id && MARKED_COLUMNS.has(c.id) ? (
              // A value with no mark of its own keeps the mark's room, so every name starts in line.
              <span className="growth-report-marked">
                <span className="growth-report-nomark" aria-hidden="true" />
                {cellWords(c, v)}
              </span>
            ) : (
              cellWords(c, v)
            )}
            {compared && m >= 0 ? (
              <span className="growth-report-before">
                {" "}
                <span className="growth-muted">{was === null ? "(none before)" : `(${c.type === "money" ? money(was) : num(was)} before)`}</span> <FluidDelta value={change(v, was)} suffix="%" />
              </span>
            ) : null}
          </Td>
        );
      })}
    </Tr>
  );
  return (
    <Table caption={caption} embedded stack="line" footer={footer}>
      <THead>
        <Tr>
          {cols.map((c) => (
            <Th key={c.id} numeric={c.role === "measure"}>
              {c.label}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {answer.rows.map((r, i) => row(r, `r${i}`, null))}
        {answer.other.map((o, i) => row(o, `o${i}`, REPORT_WORDS.other(o.groups)))}
        {listed
          ? null
          : answer.totals.map((t, i) => row(t, `t${i}`, REPORT_WORDS.total))}
      </TBody>
    </Table>
  );
}
