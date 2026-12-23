import { normaliseOrigin } from "@/lib/embed/origins";

/**
 * `normaliseOrigin` (lib/embed/origins.ts) stays the only rule: the server applies it again on PATCH, and
 * nothing here widens it.
 * Its own module because the component imports `next/link`, which does not load in the node test environment.
 */

export type OriginRow = { id: string; text: string };

let seq = 0;
/** Ids only have to outlive the page, which is all React wants them for. */
export const originRow = (text = ""): OriginRow => ({ id: `origin-${++seq}`, text });
export const originRows = (values: readonly string[]): OriginRow[] => values.map((value) => originRow(value));

/** A pasted list, however it was kept: lines, a spreadsheet column, commas, semicolons. */
export const splitOrigins = (text: string): string[] => text.split(/[\s,;]+/).filter(Boolean);

/** Exactly one of the two is set: the origin this entry will be stored as, or why it cannot be. */
type OriginReading = { origin: string; problem: string };

const NOT_AN_ORIGIN = "Enter an origin such as https://www.example.com.";

export function readOrigin(text: string): OriginReading {
  const raw = text.trim();
  if (!raw) return { origin: "", problem: NOT_AN_ORIGIN };
  // An entry with no scheme is read as https; one that carries a scheme keeps it, or `ftp://example.com` would
  // become `https://ftp`.
  const readings = raw.includes("://") ? [raw, bareOrigin(raw)] : [`https://${raw}`, bareOrigin(`https://${raw}`)];
  // The last refusal, not the first: it belongs to the most reduced reading, which is the
  // one that would have been saved. `http://example.com/page` is refused for its scheme,
  // which is the thing the operator has to change, not for its path.
  let problem = "";
  for (const reading of readings) {
    if (!reading) continue;
    try {
      return { origin: normaliseOrigin(reading), problem: "" };
    } catch (error) {
      problem = refusal(reading, error);
    }
  }
  return { origin: "", problem: problem || NOT_AN_ORIGIN };
}

/** The server refuses these too, but names only the first it meets. */
export function originProblems(rows: readonly OriginRow[], max: number): Record<string, string> {
  const problems: Record<string, string> = {};
  const kept = new Set<string>();
  for (const row of rows) {
    if (!row.text.trim()) continue;
    const { origin, problem } = readOrigin(row.text);
    if (problem) problems[row.id] = problem;
    else if (kept.has(origin)) problems[row.id] = "Already listed above.";
    else if (kept.size >= max) problems[row.id] = `Past this instance's limit of ${max} origins.`;
    else kept.add(origin);
  }
  return problems;
}

/** What the save sends: canonical, de-duplicated, empty rows dropped. */
export function originsToSave(rows: readonly OriginRow[]): string[] {
  const saved: string[] = [];
  for (const row of rows) {
    if (!row.text.trim()) continue;
    const { origin } = readOrigin(row.text);
    if (origin && !saved.includes(origin)) saved.push(origin);
  }
  return saved;
}

/** `new URL().origin`, keeping a leftmost `*.` the URL parser would not take. */
function bareOrigin(text: string): string {
  const wildcard = /^(https?:\/\/)\*\.(.+)$/i.exec(text);
  try {
    const url = new URL(wildcard ? `${wildcard[1]}${wildcard[2]}` : text);
    // An opaque origin ("null", for a scheme the parser does not special-case) is not a
    // second reading of anything: dropping it leaves the first refusal, which named the
    // scheme.
    if (url.origin === "null") return "";
    return wildcard ? `${url.protocol}//*.${url.host}` : url.origin;
  } catch {
    return "";
  }
}

/** `normaliseOrigin` says "<entry>: <why>"; the row already shows the entry. */
function refusal(entry: string, error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const prefix = `${entry}: `;
  const why = message.startsWith(prefix) ? message.slice(prefix.length) : message;
  return why ? why[0]!.toUpperCase() + why.slice(1) : "";
}
