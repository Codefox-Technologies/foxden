import { normaliseOrigin } from "@/lib/embed/origins";

/**
 * The allowed-origins editor's reading of what an operator typed.
 *
 * The widget took its list as a newline-separated `<textarea>`: the format was the
 * operator's to get right, nothing was checked until the whole form was saved, and the
 * one thing operators actually do — paste the list of sites they already keep somewhere —
 * arrived as one unparseable line. The list is rows now, and this is the pure half of it:
 * splitting a paste, reducing a pasted URL to its origin, and the sentence beside a row
 * that cannot be saved.
 *
 * `normaliseOrigin` (lib/embed/origins.ts) stays the only rule in the product — the
 * server re-applies it on PATCH — and nothing here widens it. `http://example.com/page`
 * reduces to `http://example.com`, which it still refuses; a scheme that is already
 * written is never replaced, so `ftp://example.com` comes back as the rule's refusal
 * rather than as some other host.
 *
 * Its own module beside the component, the way `staff-roles.ts` sits beside
 * `StaffSettings.tsx`: the component's import chain reaches `next/link`, which does not
 * load under `environment: "node"`, so a decision left in the `.tsx` is one no test can
 * call.
 */

export type OriginRow = { id: string; text: string };

let seq = 0;
/** Ids only have to outlive the page, which is all React wants them for. */
export const originRow = (text = ""): OriginRow => ({ id: `origin-${++seq}`, text });
export const originRows = (values: readonly string[]): OriginRow[] => values.map((value) => originRow(value));

/** A pasted list, however it was kept: lines, a spreadsheet column, commas, semicolons. */
export const splitOrigins = (text: string): string[] => text.split(/[\s,;]+/).filter(Boolean);

/** Exactly one of the two is set: the origin this entry will be stored as, or why it cannot be. */
export type OriginReading = { origin: string; problem: string };

const NOT_AN_ORIGIN = "Enter an origin such as https://www.example.com.";

export function readOrigin(text: string): OriginReading {
  const raw = text.trim();
  if (!raw) return { origin: "", problem: NOT_AN_ORIGIN };
  // Two readings, in order: what was typed, then what was typed reduced to its origin —
  // so an address copied out of a browser bar is not an error to edit by hand. An entry
  // with no scheme is read as https, the only scheme the rule allows off loopback; one
  // that carries a scheme keeps it, or `ftp://example.com` would become `https://ftp`.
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

/**
 * The sentence beside each row that cannot be saved, by row id: the rule's own refusal, a
 * duplicate the save would silently drop, or one origin past this instance's limit. The
 * server answers all three too, but only about the first one it meets and only after the
 * whole form has gone — so the row that is wrong is the row that says so.
 */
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
