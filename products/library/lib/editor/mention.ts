/**
 * A mention in a page's own text (design §6.1, §9): an inline node the editor draws as
 * `@Name`, stored as the same ordinary link a comment's mention is, `[@Name](mailto:address)`
 * (lib/comments/mentions.ts). So the markdown round-trips by construction: the codec reads exactly that
 * link as a mention (`mentionOf`, lib/editor/markdown/parse.ts) and writes a mention back as exactly that
 * link (lib/editor/markdown/serialize.ts). Any other link to an address (`[Ada](mailto:…)`, one with a
 * title, one whose words carry a mark, an autolink) stays a link.
 *
 * Its name and address are kept as written, so an imported doc is written back byte for byte; people are
 * matched by address ignoring case (lib/notifications/fanout/text-mention.ts).
 */
import { Node } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";

/** A mention's two attributes: what follows the @, and the address after `mailto:`. */
export interface MentionAttrs {
  name: string;
  email: string;
}

/** What follows the @, as `mentionLink` writes it (lib/comments/mentions.ts): no brackets, one line. */
const NAME = /^[^[\]\n]{1,120}$/;
/** The address a mention's link holds, as a comment's mention reads it. */
const ADDRESS = /^[^()\s<>]{3,320}$/;
const MAILTO = "mailto:";

/**
 * The mention a link is, or null: a link to `mailto:<address>` with no title whose words are `@` and a name
 * alone. `auto` is markdown-it's mark of an autolink (`<…>` or a bare address), never a mention.
 */
export function mentionOf(link: { href: string | null; title: string | null; auto?: boolean }, words: string): MentionAttrs | null {
  if (link.auto || link.title || !link.href?.startsWith(MAILTO) || !words.startsWith("@")) return null;
  const name = words.slice(1);
  const email = link.href.slice(MAILTO.length);
  return NAME.test(name) && ADDRESS.test(email) ? { name, email } : null;
}

/** The address a mention's link holds, as `mailto:` and the address. */
export const mentionHref = (email: string) => MAILTO + email;

/** A name with what the link cannot hold taken out: brackets and line breaks, past 120 characters. */
export const holdableName = (name: string) => name.replace(/[[\]\n]/g, " ").slice(0, 120);

/** The mention of a person the editor inserts, written as `mentionLink` writes a comment's (lib/comments/mentions.ts). */
export function mentionFor(person: { name: string; email: string }): MentionAttrs {
  return { name: holdableName(person.name).trim() || person.email.slice(0, 120), email: person.email.toLowerCase() };
}

export const Mention = Node.create({
  name: "mention",
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  addAttributes: () => ({
    name: { default: "", parseHTML: (el) => el.getAttribute("data-mention-name") ?? "" },
    email: { default: "", parseHTML: (el) => el.getAttribute("data-mention") ?? "" },
  }),
  parseHTML: () => [{ tag: "span[data-mention]" }],
  renderHTML: ({ node }) => [
    "span",
    { "data-mention": node.attrs.email, "data-mention-name": node.attrs.name, class: "lib-mention" },
    `@${node.attrs.name}`,
  ],
  renderText: ({ node }) => `@${node.attrs.name}`,
  // Its words count as the block's text (`textContent`), as the link's did: a purge finds them, and a
  // suggestion's place tells two blocks apart by them.
  extendNodeSchema: (extension) => (extension.name === "mention" ? { leafText: (node: PMNode) => `@${node.attrs.name}` } : {}),
});

/** One person a doc mentions: their address as written, their name, and each textblock that names them, as read. */
export interface DocMention extends MentionAttrs {
  count: number;
  passages: string[];
}

/**
 * Every person a doc mentions, by address ignoring case, in the order first mentioned, with how many times
 * and the words of each textblock that names them (mentions as `@Name`, breaks as spaces).
 */
export function mentionsInDoc(doc: PMNode): Map<string, DocMention> {
  const out = new Map<string, DocMention>();
  doc.descendants((block) => {
    if (!block.isTextblock) return true;
    let words = "";
    const here: MentionAttrs[] = [];
    block.forEach((child) => {
      if (child.isText) words += child.text!;
      else if (child.type.name === "mention") {
        words += `@${child.attrs.name}`;
        here.push(child.attrs as MentionAttrs);
      } else words += child.type.name === "pageLink" ? (child.attrs.label ?? child.attrs.target) : " ";
    });
    const passage = words.replace(/\s+/g, " ").trim();
    for (const m of here) {
      const key = m.email.toLowerCase();
      const seen = out.get(key) ?? { name: m.name, email: m.email, count: 0, passages: [] };
      seen.count++;
      if (!seen.passages.includes(passage)) seen.passages.push(passage);
      out.set(key, seen);
    }
    return false;
  });
  return out;
}
