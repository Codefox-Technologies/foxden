/**
 * A campaign, a journey's email, a post or a page holding a placeholder cannot go until it is filled. Pure and
 * client-safe. A placeholder is `[...]` of 1 to 200 characters holding a letter and no digit (`[1/3]` and `[2026]`
 * are not), outside a link: a bracket in an address, in `[words](address)`, or in a link's words is left alone.
 */
const LINKED = /\[[^\]\n]*\]\([^)\s]*\)|\b(?:https?:\/\/|mailto:|tel:|www\.)\S+/gi;
const BRACKETED = /\[([^[\]\n]{1,200})\]/g;

export function placeholdersIn(text: string): string[] {
  const found: string[] = [];
  for (const m of text.replace(LINKED, " ").matchAll(BRACKETED)) {
    const inner = m[1]!;
    if (!/\p{L}/u.test(inner) || /\p{Nd}/u.test(inner)) continue;
    const placeholder = `[${inner}]`;
    if (!found.includes(placeholder)) found.push(placeholder);
  }
  return found;
}

/** The keys whose strings a reader reads: never an address, an id or a colour. */
const WORD_KEYS = new Set(["text", "label", "attribution", "heading", "alt", "title", "description", "preheader"]);

const isLinked = (node: Record<string, unknown>) => Array.isArray(node.marks) && node.marks.some((m) => (m as { type?: unknown } | null)?.type === "link");

/** Leaves out a link's own words and every attribute (`attrs`: a merge field's fallback, a link's address). */
export function placeholdersInDocument(document: unknown): string[] {
  const words: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return void node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "text" && isLinked(record)) return;
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === "string") {
        if (WORD_KEYS.has(key)) words.push(value);
      } else if (key !== "attrs") walk(value);
    }
  };
  walk(document);
  return placeholdersIn(words.join("\n"));
}
