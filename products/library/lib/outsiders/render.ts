/**
 * A delivered doc (design §8.4): its version's markdown, read only, as the codec reads it, with what
 * could take a reader anywhere else taken out. The result is ProseMirror JSON in the codec's schema,
 * which the browser draws with the schema's own DOM rules (components/shares/DeliveredBody.tsx), so
 * nothing in a version is ever parsed as HTML.
 *
 * - A link (a web link, an autolink, a `[[page link]]`) is its words, as plain text: a delivered page
 *   leads nowhere, and never names a page the reader cannot open. A mention is its `@Name`, never the
 *   person's address.
 * - An image is drawn only when it is one of this version's own (`hashes`, the boundary's), at the
 *   share's own image path. Any other, another site's included, is its description in brackets and is
 *   never loaded: loading it would tell that site who read the page and when (§16.8).
 * - The frontmatter (the page's properties, its typed links) is left out.
 * - Raw HTML stays what the codec makes of it everywhere: source, shown as text.
 */
import { markdownToDoc, schema } from "@/lib/doc/codec";
import { pageLinkText } from "@/lib/editor/extensions";

interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: JsonNode[];
  text?: string;
}

const IMAGE = /^\/api\/pages\/[A-Za-z0-9_]+\/images\/([0-9a-f]{64})$/;

const text = (value: string, marks?: JsonNode["marks"]): JsonNode | null => (value ? { type: "text", text: value, ...(marks?.length ? { marks } : {}) } : null);

function clean(node: JsonNode, imageSrc: (hash: string) => string | null): JsonNode | null {
  if (node.type === "frontmatter") return null;
  if (node.type === "pageLink") return text(pageLinkText(String(node.attrs?.target ?? ""), (node.attrs?.label as string | null | undefined) ?? null));
  if (node.type === "mention") return text(`@${String(node.attrs?.name ?? "")}`, node.marks);
  if (node.type === "image") {
    const hash = IMAGE.exec(String(node.attrs?.src ?? ""))?.[1];
    const src = hash ? imageSrc(hash) : null;
    if (src) return { ...node, attrs: { ...node.attrs, src } };
    const alt = String(node.attrs?.alt ?? "").trim();
    return text(`[${alt || "Image"}]`);
  }
  const marks = node.marks?.filter((m) => m.type !== "link");
  const out: JsonNode = { ...node, ...(node.marks ? { marks } : {}) };
  if (out.marks && !out.marks.length) delete out.marks;
  if (node.content) out.content = node.content.map((c) => clean(c, imageSrc)).filter((c): c is JsonNode => c !== null);
  return out;
}

/** The version's text as a delivered doc: JSON the browser draws. `imageSrc` names an image of this version, or null for one it may not show. */
export function deliveredDoc(markdown: string, imageSrc: (hash: string) => string | null): unknown {
  const json = clean(markdownToDoc(markdown).toJSON() as JsonNode, imageSrc)!;
  // A doc whose every block was its frontmatter still needs one block.
  if (!json.content?.length) json.content = [{ type: "paragraph" }];
  // Built through the schema, so a shape the codec would refuse never reaches a reader.
  const doc = schema.nodeFromJSON(json);
  doc.check();
  // Plain objects: ProseMirror's attrs have no prototype, which React will not hand a client component.
  return JSON.parse(JSON.stringify(doc.toJSON())) as unknown;
}
