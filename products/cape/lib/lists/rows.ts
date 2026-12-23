import { normaliseDialled } from "@/lib/outbound/number";
import type { ListMapping } from "./types";
import type { TableRow } from "./parse";

/**
 * Excel drops a leading 0: with South Africa as the home country, a numeric cell of nine digits not starting with 0
 * gets it back, and the row says so. A text cell is never changed. A number Excel shortened to `2.78E+10` has lost
 * its digits and is refused.
 */
export interface RowNumber {
  raw: string; label: string | null; position: number;
  dialled: { e164: string; country: string | null; kind: "mobile" | "landline" | "other" | "unknown"; display: string } | null;
  problem: "invalid" | "scientific" | null;
}
export interface MappedRow {
  row: number;
  cells: string[];
  name: string | null;
  company: string | null;
  email: string | null;
  reference: string | null;
  fields: { label: string; value: string }[];
  numbers: RowNumber[];
  warnings: string[];
}

const cell = (r: TableRow, i: number | null | undefined): string => (i === null || i === undefined ? "" : (r.cells[i] ?? "").trim());
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const SCIENTIFIC = /^[+-]?\d(?:[.,]\d+)?E\+?\d+$/i;

export function mapRow(r: TableRow, m: ListMapping, headers: string[], home = "ZA"): MappedRow {
  const first = cell(r, m.firstName), last = cell(r, m.lastName), full = cell(r, m.name), company = cell(r, m.company);
  const name = full || [first, last].filter(Boolean).join(" ") || company;
  const warnings: string[] = [];
  const numbers: RowNumber[] = [];
  const seen = new Set<string>();
  m.phones.forEach((p, i) => {
    let raw = cell(r, p.column);
    if (!raw) return;
    const label = (p.label ?? headers[p.column] ?? "").trim() || null;
    if (SCIENTIFIC.test(raw)) { numbers.push({ raw, label, position: i + 1, dialled: null, problem: "scientific" }); return; }
    if (home === "ZA" && r.numeric?.[p.column] && /^[1-9]\d{8}$/.test(raw)) {
      raw = `0${raw}`;
      warnings.push(`${label ?? "Phone"}: the leading 0 Excel dropped was put back (${raw}).`);
    }
    const n = normaliseDialled(raw, home);
    if (!n.ok) { numbers.push({ raw, label, position: i + 1, dialled: null, problem: "invalid" }); return; }
    if (seen.has(n.e164)) return;
    seen.add(n.e164);
    numbers.push({ raw, label, position: i + 1, dialled: { e164: n.e164, country: n.country, kind: n.kind, display: n.display }, problem: null });
  });
  const fields = (m.extra ?? []).slice(0, 8).map(i => ({ label: clip(headers[i] ?? `Column ${columnName(i)}`, 80), value: clip(cell(r, i), 500) })).filter(f => f.value);
  return { row: r.row, cells: r.cells, name: name ? clip(name, 200) : null, company: company ? clip(company, 200) : null,
    email: cell(r, m.email) ? clip(cell(r, m.email), 200) : null, reference: cell(r, m.reference) ? clip(cell(r, m.reference), 200) : null,
    fields, numbers, warnings };
}

function columnName(i: number): string {
  let s = "", n = i + 1;
  while (n > 0) { const k = (n - 1) % 26; s = String.fromCharCode(65 + k) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export function headerNames(cells: string[]): string[] {
  return cells.map((h, i) => clip(h.trim(), 80) || `Column ${columnName(i)}`);
}

export function sameHeaders(a: string[], b: string[]): boolean {
  const norm = (h: string[]) => h.map(x => x.trim().toLowerCase().replace(/\s+/g, " "));
  const x = norm(a), y = norm(b);
  return x.length === y.length && x.every((h, i) => h === y[i]);
}

export function suggestMapping(headers: string[]): ListMapping {
  const find = (re: RegExp, taken: Set<number>) => headers.findIndex((h, i) => !taken.has(i) && re.test(h.trim()));
  const taken = new Set<number>();
  const pick = (re: RegExp): number | null => { const i = find(re, taken); if (i < 0) return null; taken.add(i); return i; };
  const firstName = pick(/^(first|given|fore)[ _-]?names?$|^voornaam$/i);
  const lastName = pick(/^(last|family|sur)[ _-]?names?$|^surname$|^van$|^achternaam$/i);
  const name = pick(/^(full[ _-]?)?name$|^contact([ _-]?(name|person))?$|^naam$|^person$/i);
  const company = pick(/^(company|business|organi[sz]ation|account|firm|employer)([ _-]?name)?$|^maatskappy$/i);
  const email = pick(/^e-?mail([ _-]?address)?$/i);
  const reference = pick(/^(customer|client|account|member|policy|contract)[ _-]?(ref(erence)?|no\.?|number|id)$|^ref(erence)?$/i);
  const phones: ListMapping["phones"] = [];
  for (let k = 0; k < 3; k++) {
    const i = pick(/phone|tel(ephone)?|mobile|cell|^number$|^contact[ _-]?(no|number)$|^telefoon|^selfoon|^whatsapp$|^(office|work|home|landline|direct|switchboard)([ _-]?(no|number|tel))?$/i);
    if (i === null) break;
    phones.push({ column: i, label: headers[i] });
  }
  return { name, firstName, lastName, company, email, reference, phones, extra: [] };
}
