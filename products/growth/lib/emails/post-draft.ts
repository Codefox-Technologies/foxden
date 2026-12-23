import { blankDocument, blockId, checkDocument, LIMITS, type Block, type EmailDocument } from "@/lib/design/document";
import type { LivePost } from "@/lib/blog/posts";
import { CAMPAIGN_LIMITS } from "@/lib/campaigns/words";

/**
 * A blog post or a feed's item as a draft campaign's email: by default what the source itself publishes; `short`
 * brings the title, a summary cut to 300 characters and the link. Every word is plain text in Growth's blocks, so
 * every check applies when a person sends it. Nothing here sends.
 */

export type DraftContent = "full" | "short";

export const FEED_DRAFT_WORDS = {
  readIt: "Read it on the blog",
  readMore: "Read the whole post",
  summaryMax: 300,
} as const;

/** The blocks a post may hold that an email draws too; a form or a guide on the page stays on the page. */
const EMAIL_KINDS = new Set(["text", "heading", "image", "quote", "button", "divider", "spacer"]);

const plainText = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }] });

function cut(words: string, max: number): string {
  const s = words.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const at = s.lastIndexOf(" ", max - 1);
  return `${s.slice(0, at > max / 2 ? at : max - 1).trimEnd()}…`;
}

function textsOf(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === "text") return [n.text ?? ""];
  return (n.content ?? []).flatMap(textsOf);
}

/** One block the email reads as it stands, with an id of its own; null when the email would refuse it. */
function emailBlock(raw: Record<string, unknown>): Block | null {
  const candidate = { ...raw, id: blockId() };
  const read = checkDocument({ ...blankDocument(), blocks: [candidate] });
  const block = read.document?.blocks[0];
  return block && !read.problems.some((p) => p.level === "fix") ? block : null;
}

export interface MadeDraft {
  name: string;
  subject: string;
  previewLine: string;
  document: EmailDocument;
  leftOut: LeftOut[];
}

export type LeftOut = "form" | "guide" | "picture" | "button" | "part";
const LEFT_WORDS: Record<LeftOut, [string, string]> = {
  form: ["a form", "forms"],
  guide: ["a guide", "guides"],
  picture: ["a picture at an address an email cannot use", "pictures at addresses an email cannot use"],
  button: ["a button to an address an email cannot link to", "buttons to addresses an email cannot link to"],
  part: ["a part the email cannot draw", "parts the email cannot draw"],
};

/** "Left out: 2 parts the email cannot carry (a form, a picture at an address an email cannot use)." or null. */
export function leftOutWords(kinds: readonly string[]): string | null {
  const known = kinds.filter((k): k is LeftOut => Object.hasOwn(LEFT_WORDS, k));
  if (!known.length) return null;
  const counts = new Map<LeftOut, number>();
  for (const k of known) counts.set(k, (counts.get(k) ?? 0) + 1);
  const parts = [...counts].map(([k, n]) => (n === 1 ? LEFT_WORDS[k][0] : `${n} ${LEFT_WORDS[k][1]}`));
  return `Left out: ${known.length === 1 ? "1 part" : `${known.length} parts`} of the post the email cannot carry (${parts.join(", ")}).`;
}

export function postDraft(post: LivePost, content: DraftContent = "full"): MadeDraft {
  const summary = post.standfirst || post.document.blocks.flatMap((b) => (b.type === "text" ? textsOf(b.content) : [])).join(" ");
  const blocks: Array<Block | null> = [];
  const leftOut: LeftOut[] = [];
  const kindOf = (type: string): LeftOut => (type === "form" ? "form" : type === "guide" ? "guide" : type === "image" ? "picture" : type === "button" ? "button" : "part");
  // The cover links to the post; where the post's address is not one an email may link to, the cover stands alone.
  if (content === "full" && post.cover) {
    const cover = { type: "image", src: post.cover.src, alt: post.cover.alt, width: 100, align: "center" };
    const drawn = emailBlock({ ...cover, href: post.url }) ?? emailBlock({ ...cover, href: "" });
    if (drawn) blocks.push(drawn);
    else leftOut.push("picture");
  }
  blocks.push(emailBlock({ type: "heading", align: "left", level: 1, content: [{ type: "text", text: post.headline || "A post from the blog" }] }));
  if (content === "short") {
    if (summary.trim()) blocks.push(emailBlock({ type: "text", align: "left", content: plainText(cut(summary, FEED_DRAFT_WORDS.summaryMax)) }));
    blocks.push(emailBlock({ type: "button", label: FEED_DRAFT_WORDS.readMore, href: post.url, align: "left" }));
  } else {
    if (post.standfirst) blocks.push(emailBlock({ type: "text", align: "left", content: plainText(post.standfirst) }));
    for (const b of post.document.blocks) {
      const made = EMAIL_KINDS.has(b.type) ? emailBlock(b as unknown as Record<string, unknown>) : null;
      if (made) blocks.push(made);
      else leftOut.push(kindOf(b.type));
    }
    blocks.push(emailBlock({ type: "button", label: FEED_DRAFT_WORDS.readIt, href: post.url, align: "left" }));
  }
  const base = blankDocument();
  const previewLine = cut(summary, LIMITS.preheader);
  return {
    name: cut(post.headline || "A post from the blog", CAMPAIGN_LIMITS.name),
    subject: cut(post.headline, CAMPAIGN_LIMITS.subject),
    previewLine,
    document: { ...base, settings: { ...base.settings, preheader: previewLine }, blocks: blocks.filter((b): b is Block => b !== null) },
    leftOut,
  };
}
