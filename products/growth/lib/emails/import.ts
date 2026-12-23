import { blockId, htmlWidthOf, LIMITS, type Block, type EmailDocument } from "@/lib/design/document";
import { cleanHtml } from "@/lib/design/html";
import { MARKDOWN_NOTES, markdownToBlocks } from "@/lib/design/markdown";
import { IMPORT_WORDS } from "./words";

export function addMarkdown(doc: EmailDocument, source: string, at: number): { doc: EmailDocument; added: Block[]; notes: string[] } {
  const { blocks, notes } = markdownToBlocks(source);
  const added = blocks.slice(0, Math.max(0, LIMITS.blocks - doc.blocks.length));
  if (blocks.length > added.length) notes.push(MARKDOWN_NOTES.tooMany(blocks.length - added.length));
  const index = doc.blocks.length === 0 ? 0 : Math.min(Math.max(0, at), doc.blocks.length);
  return { doc: { ...doc, blocks: [...doc.blocks.slice(0, index), ...added, ...doc.blocks.slice(index)] }, added, notes };
}

export function wholeHtmlEmail(doc: EmailDocument, source: string): { doc: EmailDocument; block: Block; confirm: string | null } {
  const cleaned = cleanHtml(source, { contentWidth: htmlWidthOf(doc.settings.width) });
  const block: Block = { type: "html", id: blockId(), html: cleaned.html, text: cleaned.text, links: cleaned.links };
  return { doc: { ...doc, blocks: [block] }, block, confirm: doc.blocks.length ? IMPORT_WORDS.replaces(doc.blocks.length) : null };
}
