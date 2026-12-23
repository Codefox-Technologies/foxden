/**
 * The one HTML escape. It covers element content AND a quoted attribute value (either quote), so it is safe in
 * both. A product never writes another.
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
