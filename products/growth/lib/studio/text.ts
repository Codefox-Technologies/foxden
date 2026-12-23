import type { EmailDocument } from "@/lib/design/document";

/**
 * Every string a block holds under these keys, whatever its kind, so a block an area adds is read too. Links, merge
 * fields and pictures are not words a reader reads here.
 */
const WORD_KEYS = new Set(["text", "label", "attribution"]);

function collect(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const n of node) collect(n, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string") {
      if (WORD_KEYS.has(key) && value.trim()) out.push(value);
    } else if (key !== "attrs") collect(value, out);
  }
}

export function blockWords(block: unknown): string {
  const out: string[] = [];
  collect(block, out);
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/** Index 0 is block 1. */
export function documentWords(doc: Pick<EmailDocument, "blocks">): string[] {
  return doc.blocks.map((b) => blockWords(b));
}

export function emailText(doc: EmailDocument, subject = ""): string {
  return [subject, doc.settings.preheader ?? "", ...documentWords(doc)].filter(Boolean).join("\n");
}

/** Its plain text leaves them out: what a draft that starts from this email may link to again. */
export function emailLinks(doc: Pick<EmailDocument, "blocks">): string[] {
  const out = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return void node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "href" && typeof value === "string" && /^https:\/\//i.test(value)) out.add(value);
      else walk(value);
    }
  };
  walk(doc.blocks);
  return [...out];
}

/** A customer's words, and the name they are quoted by, never reach the model. */
export const withoutQuotes = (doc: EmailDocument): EmailDocument => ({ ...doc, blocks: doc.blocks.filter((b) => !(b.type === "quote" && "testimonialId" in b && b.testimonialId)) });
