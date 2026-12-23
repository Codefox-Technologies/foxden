import { POST_LIMITS, type PostBlock, type PostDocument, type PostHead, type PostSettings } from "@/lib/blog/document";
import type { PageDocument } from "@/lib/pages/document";
import type { PostState } from "@/lib/blog/words";

/**
 * Pure functions; nothing here knows React. The head and settings are changed like any block, so Undo
 * steps through every change alike.
 */

export function findPostBlock(doc: PostDocument, id: string | null): { block: PostBlock; index: number } | null {
  if (!id) return null;
  const index = doc.blocks.findIndex((b) => b.id === id);
  return index < 0 ? null : { block: doc.blocks[index]!, index };
}

export function insertPostBlock(doc: PostDocument, index: number, block: PostBlock): PostDocument {
  const at = Math.max(0, Math.min(index, doc.blocks.length));
  return { ...doc, blocks: [...doc.blocks.slice(0, at), block, ...doc.blocks.slice(at)] };
}

/** At the end, when that one is gone. */
export function insertPostBlockAfter(doc: PostDocument, afterId: string | null, block: PostBlock): PostDocument {
  const found = findPostBlock(doc, afterId);
  return insertPostBlock(doc, found ? found.index + 1 : doc.blocks.length, block);
}

export function removePostBlock(doc: PostDocument, id: string): PostDocument {
  return findPostBlock(doc, id) ? { ...doc, blocks: doc.blocks.filter((b) => b.id !== id) } : doc;
}

/** Unchanged at either end. */
export function movePostBlock(doc: PostDocument, id: string, by: -1 | 1): PostDocument {
  const found = findPostBlock(doc, id);
  const to = found ? found.index + by : -1;
  if (!found || to < 0 || to >= doc.blocks.length) return doc;
  const blocks = [...doc.blocks];
  blocks.splice(found.index, 1);
  blocks.splice(to, 0, found.block);
  return { ...doc, blocks };
}

export const blockBefore = (doc: PostDocument, id: string): PostBlock | null => {
  const found = findPostBlock(doc, id);
  return found && found.index > 0 ? doc.blocks[found.index - 1]! : null;
};

/** Words are cut to their limits, as a field's own length would. */
export function setPostHead(doc: PostDocument, patch: Partial<PostHead>): PostDocument {
  const head = { ...doc.head, ...patch };
  head.headline = head.headline.replace(/\s*\n\s*/g, " ").slice(0, POST_LIMITS.headline);
  head.standfirst = head.standfirst.replace(/\s*\n\s*/g, " ").slice(0, POST_LIMITS.standfirst);
  return { ...doc, head };
}

export function setPostSettings(doc: PostDocument, patch: Partial<PostSettings>): PostDocument {
  return { ...doc, settings: { ...doc.settings, ...patch } };
}

/**
 * The page editor's canvas and inspector work on the post's blocks as a page's (`postAsPage`). The same
 * post when its blocks did not change.
 */
export function withPageBlocks(doc: PostDocument, page: Pick<PageDocument, "blocks">): PostDocument {
  return page.blocks === doc.blocks ? doc : { ...doc, blocks: page.blocks as PostBlock[] };
}

export function primaryAction(state: PostState | undefined, publishAt: string): { kind: "publish" | "schedule" | "changes"; label: string } {
  if (publishAt) return { kind: "schedule", label: "Schedule" };
  if (state === "live" || state === "changed") return { kind: "changes", label: "Publish changes" };
  return { kind: "publish", label: "Publish" };
}
