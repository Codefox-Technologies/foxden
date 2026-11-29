/**
 * The gardener's one text change that needs no AI beside a renamed link (B3): a page's plain mention
 * of an orphan's name made a link to it, `[[Title]]`, or `[[Title|as written]]` where the words differ, so the
 * sentence reads as it did. Pure: nothing here knows which pages exist.
 *
 * Only what is certain is linked, by the rule a write's own mentions follow (lib/links/mentions.ts' `certainMatches`):
 * the name written whole, in ordinary text, inside one run of text with no link and no code on it; never in a heading,
 * a code block, raw markdown or the front matter; and only the first mention of each name in the page. A block it does
 * not link is written back byte for byte and one it links reads the same (`writeBack`); a doc the codec would not give
 * back as it is (`rewritable`), or whose linked text would not read back as linked, is left as it is.
 */
import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { markdownToDoc } from "@/lib/doc/codec";
import { certainMatches, rewritable, writeBack } from "@/lib/links/mentions";
import { linkable } from "@/lib/links/parse";

export interface MentionTarget {
  /** The page's title, what the link names. */
  title: string;
  /** Every name it goes by that is worth linking (its title among them). */
  names: string[];
}

const SKIP = new Set(["heading", "codeBlock", "rawBlock", "frontmatter", "markdownSource"]);

/** `markdown` with the first mention of each target linked, and the titles it linked; null when it linked none. */
export function linkMentions(markdown: string, targets: MentionTarget[]): { markdown: string; linked: string[] } | null {
  const doc = markdownToDoc(markdown);
  if (!rewritable({ markdown, doc })) return null;
  const wanted = targets.filter((t) => linkable(t.title));
  const found: Array<{ from: number; to: number; title: string; text: string; node: Node }> = [];
  const done = new Set<string>();
  doc.descendants((node, pos) => {
    if (found.length === wanted.length) return false;
    if (SKIP.has(node.type.name)) return false;
    if (!node.isTextblock) return true;
    for (const m of certainMatches(node, wanted.filter((t) => !done.has(t.title)).flatMap((t) => t.names.map((name) => ({ key: t, name }))))) {
      if (done.has(m.key.title)) continue;
      found.push({ from: pos + 1 + m.from, to: pos + 1 + m.to, title: m.key.title, text: m.text, node: m.node });
      done.add(m.key.title);
    }
    return false;
  });
  if (!found.length) return null;
  const tr = new Transform(doc);
  const link = doc.type.schema.nodes.pageLink!;
  for (const f of [...found].sort((a, b) => b.from - a.from)) {
    tr.replaceWith(f.from, f.to, link.create({ target: f.title, label: f.text === f.title ? null : f.text }, null, f.node.marks));
  }
  const written = writeBack(markdown, tr.doc);
  return written === null ? null : { markdown: written, linked: found.map((f) => f.title) };
}
