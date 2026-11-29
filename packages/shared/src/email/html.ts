/**
 * The one HTML escape for text a person typed that lands in a mail body or a server-built page.
 *
 * It escapes the five characters that matter in element content AND in a quoted attribute value (either
 * quote), so one function is safe in both places. Fourteen copies of this existed across the suite before
 * it lived here, and they disagreed: some left `'` alone, which is a broken `href='...'` waiting to happen.
 * A product never writes another.
 */

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}
