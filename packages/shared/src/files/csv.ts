/**
 * One CSV reader and one cell writer. A cell that opens with `=`, `+`, `-` or `@` runs as a formula in a
 * spreadsheet, even behind a tab or CR, and exported values come from outsiders. {@link csvCell} puts a `'` in
 * front, which every spreadsheet shows as text.
 * The one exemption is `+` or `-` followed only by digits and phone punctuation: it can name no function or cell,
 * and guarding it would put an apostrophe through every phone column. `=` and `@` are never exempt.
 */

/** Characters that start a formula when they lead a cell. */
const FORMULA_LEADER = /^[=+\-@\t\r]/;
/** `+` or `-` then only digits and phone punctuation: a number, which cannot reference or call anything. */
const PLAIN_NUMBER = /^[+-][\d\s().-]*$/;

/** True when a spreadsheet would run this text as a formula. */
export function isCsvFormula(text: string): boolean {
  return FORMULA_LEADER.test(text) && !PLAIN_NUMBER.test(text);
}

/** A leading `'` in front of a formula, else unchanged. */
export function guardCsvFormula(text: string): string {
  return isCsvFormula(text) ? `'${text}` : text;
}

/**
 * Undo {@link guardCsvFormula}, so an export re-imported is not one apostrophe longer each time. Only an
 * apostrophe in front of a formula leader goes; `'tis` is kept.
 */
export function unguardCsvFormula(text: string): string {
  return /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;
}

export interface CsvCellOptions {
  /** `needed` (the default) quotes only a cell holding a quote, the delimiter, CR or LF. */
  quote?: "needed" | "always";
  /** The separator the cell is written for; default `,`. */
  delimiter?: string;
}

/** null and undefined are empty, an object is its JSON; then the formula guard, then RFC 4180 quoting. */
export function csvCell(value: unknown, opts: CsvCellOptions = {}): string {
  const raw = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const text = guardCsvFormula(raw);
  const delimiter = opts.delimiter ?? ",";
  const quote = opts.quote === "always" || /["\r\n]/.test(text) || text.includes(delimiter);
  return quote ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A row of cells joined by the delimiter, no line ending. */
export function csvLine(values: readonly unknown[], opts: CsvCellOptions = {}): string {
  return values.map((v) => csvCell(v, opts)).join(opts.delimiter ?? ",");
}

export interface ParseCsvOptions {
  /**
   * `auto`: whichever of `,` and `;` the first line holds more of, for a locale whose list separator is `;`. Default
   * `,`.
   */
  delimiter?: "," | ";" | "\t" | "auto";
  /** Keep a line with nothing in it as a row (a preview drawing the file as it is). Default: dropped. */
  keepBlankRows?: boolean;
}

/**
 * RFC 4180 rows. A quote opens a quoted field only at the very start of one, so a stray inch mark (`Needs 6"
 * clearance`) cannot swallow every row after it. Cells are returned as written: no trimming, and no formula guard
 * undone ({@link unguardCsvFormula}).
 */
export function parseCsv(text: string, opts: ParseCsvOptions = {}): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let delimiter: string = opts.delimiter ?? ",";
  if (delimiter === "auto") {
    const firstLine = src.slice(0, src.indexOf("\n") + 1 || src.length);
    delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  }
  const keep = (row: string[]) => opts.keepBlankRows || row.some((f) => f.trim() !== "");

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      if (keep(row)) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (keep(row)) rows.push(row);
  }
  return rows;
}
