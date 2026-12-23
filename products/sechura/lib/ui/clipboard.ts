import type { FieldDef, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { currencyDigits } from "@/components/fields/format";
import type { Person, TeamRef } from "./directory";

/**
 * Client-safe. A copied cell is its display text in the forms the paste parser (lib/io/cells) reads back,
 * so a copy pasted within Sechura is lossless. A value the reader can't see is null: it copies as an empty
 * cell.
 */
export const LIST_SEPARATOR = "; ";

export function cellText(defs: ObjectTypeDef, key: string, field: FieldDef | null, row: RecordRow, people: readonly Person[], teams: readonly TeamRef[]): string {
  if (!field) {
    switch (key) {
      case "title": return row.title;
      case "number": return row.displayId;
      case "created_at": return new Date(row.createdAt).toISOString();
      case "updated_at": return new Date(row.updatedAt).toISOString();
      default: return "";
    }
  }
  const v = row.values[field.key];
  if (field.type === "checkbox") return v ? "TRUE" : "FALSE";
  if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return "";
  if (field.type === "currency" || field.options.resultType === "currency")
    return String((v as number) / 10 ** currencyDigits(field.options.currency ?? "GBP"));
  const choice = (id: unknown) => field.options.choices?.find((c) => c.id === id)?.label ?? "";
  const person = (id: unknown) => people.find((p) => p.id === id)?.name ?? "";
  switch (field.type) {
    case "status": return defs.stages.get(field.id)?.find((s) => s.key === v)?.label ?? String(v);
    case "select": return choice(v);
    case "multi_select": case "tags": return (v as unknown[]).map(choice).filter(Boolean).join(LIST_SEPARATOR);
    case "person": return person(v);
    case "people": return (v as unknown[]).map(person).filter(Boolean).join(LIST_SEPARATOR);
    case "team": return teams.find((t) => t.id === v)?.name ?? "";
    case "date_range": { const r = v as { start: string; end: string }; return `${r.start}/${r.end}`; }
    case "location": { const l = v as { lat: number; lng: number }; return `${l.lat}, ${l.lng}`; }
    default: return typeof v === "object" ? "" : String(v);
  }
}

/**
 * A spreadsheet would run it as a formula on paste, so it gets a leading '. The CSV export's guard
 * (lib/io/csv.ts), kept client-safe here; the paste parser takes it off.
 */
const FORMULA_START = /^[=+\-@\t]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
export const guardCell = (s: string) => (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s) ? `'${s}` : s);

/** A cell with a tab, line break or quote is quoted. */
export function toTsv(grid: readonly (readonly string[])[]): string {
  const q = (raw: string) => { const s = guardCell(raw); return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return grid.map((r) => r.map(q).join("\t")).join("\n");
}

/** Quoted cells may hold tabs and line breaks. A trailing line break is ignored. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let i = 0;
  let quoted = false;
  const t = text.replace(/\r\n?/g, "\n");
  while (i < t.length) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === "") { quoted = true; i++; continue; }
    if (ch === "\t") { row.push(cell); cell = ""; i++; continue; }
    if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; continue; }
    cell += ch; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** So a spreadsheet keeps the cells. */
export function toHtmlTable(grid: readonly (readonly string[])[]): string {
  return `<table>${grid.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(guardCell(c)).replace(/\n/g, "<br>")}</td>`).join("")}</tr>`).join("")}</table>`;
}

/**
 * Its first table, through `DOMParser`, which never runs scripts or loads images. Null when there is no
 * table.
 */
export function parseHtmlTable(html: string, parser: { parseFromString(s: string, type: "text/html"): Document }): string[][] | null {
  const doc = parser.parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const out: string[][] = [];
  for (const tr of Array.from(table.querySelectorAll("tr"))) {
    const cells: string[] = [];
    for (const td of Array.from(tr.querySelectorAll("td, th"))) {
      for (const br of Array.from(td.querySelectorAll("br"))) br.replaceWith("\n");
      const text = (td.textContent ?? "").replace(/ /g, " ").trim();
      const span = Math.min(50, Number(td.getAttribute("colspan") ?? 1) || 1);
      cells.push(text, ...Array(span - 1).fill(""));
    }
    out.push(cells);
  }
  return out;
}
