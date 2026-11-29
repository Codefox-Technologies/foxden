/**
 * Reader fields (design §10, founder): a room home, and any doc in a room, may name who is reading
 * it, filled at view from the invitee. The stored version is never edited per reader.
 *
 * - **An artifact** asks with `data-reader-field="first_name"` and is handed the values by `postMessage`
 *   as it opens (components/artifacts/ArtifactFrame.tsx): every reader is served the
 *   same bytes.
 * - **A doc** writes `{first name}`, `{last name}`, `{name}`, `{company}` or `{email}` in its text; the
 *   room fills each in the delivered copy of that one view (lib/outsiders/render.ts's JSON), never in the
 *   version. A field with no value is taken out; a name it does not know stays as written. A share link's page
 *   has no reader, so it takes them all out (`NO_READER`).
 */
export interface ReaderFields {
  first_name: string;
  last_name: string;
  name: string;
  company: string;
  email: string;
}

export function readerFields(invitee: { name: string; email: string; company: string | null }, fallbackCompany: string | null): ReaderFields {
  const parts = invitee.name.trim().split(/\s+/);
  return {
    first_name: parts[0] ?? "",
    last_name: parts.length > 1 ? parts.slice(1).join(" ") : "",
    name: invitee.name.trim(),
    company: invitee.company ?? fallbackCompany ?? "",
    email: invitee.email,
  };
}

const PLACEHOLDER = /\{(first name|last name|name|company|email)\}/gi;
const KEY: Record<string, keyof ReaderFields> = { "first name": "first_name", "last name": "last_name", name: "name", company: "company", email: "email" };

/**
 * The text with each `{field}` filled. A field with no value is taken out with the space before it, so a reader nobody
 * named (a share link's, someone previewing the room) or one with no company reads "Hello, this is our proposal",
 * never "Hello {first name}, this is" (readiness L20). A name it does not know (`{deal}`) is not a field, and stays.
 */
export const fillText = (text: string, fields: ReaderFields) =>
  text.replace(new RegExp(`([ \\t]*)${PLACEHOLDER.source}`, "gi"), (_m, space: string, k: string) => {
    const value = fields[KEY[k.toLowerCase()]!];
    return value ? `${space}${value}` : "";
  });

/** No reader at all: what a share link's page fills a doc with, so every field is taken out. */
export const NO_READER: ReaderFields = { first_name: "", last_name: "", name: "", company: "", email: "" };

/**
 * A welcome message with each `{field}` filled, for the card a room opens with. Unlike a doc's text, a field with no
 * value is taken out with the space before it, so a reader nobody named (someone previewing the room, or arriving by
 * its link before they say who they are) reads "Hi, here is the proposal", never "Hi {first name}, here is".
 */
export const fillNote = (text: string, fields: ReaderFields) =>
  text
    .replace(new RegExp(`[ \\t]*${PLACEHOLDER.source}`, "gi"), (m, k: string) => {
      const value = fields[KEY[k.toLowerCase()]!];
      return value ? `${/^[ \t]/.test(m) ? " " : ""}${value}` : "";
    })
    .replace(/^[ \t,]+/gm, "");

/** A delivered doc's JSON with its text nodes filled (a copy; the input is left alone). */
export function fillDoc(doc: unknown, fields: ReaderFields): unknown {
  if (Array.isArray(doc)) return doc.map((d) => fillDoc(d, fields));
  if (!doc || typeof doc !== "object") return doc;
  const node = doc as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) out[k] = k === "text" && node.type === "text" && typeof v === "string" ? fillText(v, fields) : k === "content" ? fillDoc(v, fields) : v;
  return out;
}
