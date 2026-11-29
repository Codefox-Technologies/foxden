/**
 * A page's text in the sections hybrid search embeds (design §13.1, 0052): a doc by its headings, each section under
 * its heading path ("Pricing > Discounts"), and a section too long for one vector cut at paragraph ends; a file's or
 * an interactive page's extracted text the same way, with no headings. Each section is hashed over exactly what is
 * embedded, so a version that changes one section sends only that section to the model (lib/search/embed.ts).
 *
 * Pure: no database, no model. The title is not embedded (it is the keyword half's strongest field), so renaming a
 * page re-embeds nothing.
 */
import { createHash } from "node:crypto";

export interface Chunk {
  ordinal: number;
  /** The heading path it sits under, "" before the first heading. */
  heading: string;
  /** What is embedded: the heading path, then the section's text. */
  input: string;
  /** The first characters of its text, for a snippet. */
  excerpt: string;
  /** SHA-256 of `input`. */
  hash: string;
}

/** About 400 tokens: long enough to carry a section's meaning, short enough that one vector still says it. */
export const CHUNK_CHARS = 1600;
/** The most sections one page sends: a 10 MB file is searched by meaning through its first quarter million characters. */
export const MAX_CHUNKS = 160;
const EXCERPT_CHARS = 240;

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;

/** `[[Target|label]]` reads as its label and `[[Target]]` as its target; the rest of the markdown is left alone. */
function plain(text: string): string {
  return text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1");
}

/** A section's text in pieces of at most `CHUNK_CHARS`: paragraphs together while they fit, a long one cut at a space. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (const para of text.split(/\n[ \t]*\n/)) {
    let p = para.trim();
    if (!p) continue;
    if (current && current.length + 2 + p.length > CHUNK_CHARS) push();
    while (p.length > CHUNK_CHARS) {
      push();
      const cut = p.lastIndexOf(" ", CHUNK_CHARS);
      const at = cut > CHUNK_CHARS / 2 ? cut : CHUNK_CHARS;
      out.push(p.slice(0, at).trim());
      p = p.slice(at).trim();
    }
    current = current ? `${current}\n\n${p}` : p;
  }
  push();
  return out;
}

function chunk(sections: Array<{ heading: string; text: string }>): Chunk[] {
  const out: Chunk[] = [];
  for (const s of sections) {
    for (const text of pieces(plain(s.text))) {
      if (out.length >= MAX_CHUNKS) return out;
      const input = s.heading ? `${s.heading}\n\n${text}` : text;
      out.push({
        ordinal: out.length,
        heading: s.heading,
        input,
        excerpt: text.replace(/\s+/g, " ").slice(0, EXCERPT_CHARS),
        hash: createHash("sha256").update(input).digest("hex"),
      });
    }
  }
  return out;
}

/** A doc's sections by heading. Front matter is left out; a `#` inside a code fence is not a heading. */
export function chunkDoc(markdown: string): Chunk[] {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");
  const sections: Array<{ heading: string; text: string }> = [];
  const path: string[] = [];
  let lines: string[] = [];
  let fenced = false;
  const close = () => {
    sections.push({ heading: path.filter(Boolean).join(" > "), text: lines.join("\n") });
    lines = [];
  };
  for (const line of body.split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    const m = fenced ? null : HEADING.exec(line);
    if (!m) {
      lines.push(line);
      continue;
    }
    close();
    const level = m[1]!.length;
    path.length = level - 1;
    path[level - 1] = plain(m[2]!);
  }
  close();
  return chunk(sections);
}

/** A file's or an interactive page's extracted text: no headings, cut by paragraphs. */
export function chunkText(text: string): Chunk[] {
  return chunk([{ heading: "", text }]);
}
