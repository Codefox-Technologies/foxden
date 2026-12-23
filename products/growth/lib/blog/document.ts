import { z } from "zod/v3";
import { blockId, OWN_IMAGE, type InlineNode, type ListNode, type Paragraph, type Problem } from "@/lib/design/document";
import { HEAD } from "@/lib/brand/head";
import {
  blockProblems,
  newPageBlock,
  PAGE_BLOCK_KINDS,
  PAGE_BLOCK_LABEL,
  PAGE_LIMITS,
  pageBlockSchemas,
  pageTexts,
  plainWords,
  quoteFieldsOf,
  type PageBlock,
  type PageBlockType,
  type PageDocument,
  type PageFacts,
} from "@/lib/pages/document";

/**
 * This file is the contract: a field is added, never renamed or removed, and a change that needs either is a new
 * `version`. There is no custom code anywhere. Client-safe.
 */

export { quoteFieldsOf };

export const POST_VERSION = 1;

export const POST_LIMITS = {
  blocks: 120,
  bytes: 300_000,
  headline: 140,
  standfirst: 300,
  alt: PAGE_LIMITS.alt,
  caption: PAGE_LIMITS.caption,
  bylineName: 80,
  bylineAbout: 200,
  categories: 3,
  title: 70,
  description: 160,
  href: PAGE_LIMITS.href,
  /** Where search results cut a title. */
  titleShown: 60,
  descriptionLeast: 70,
  /** Google's Article guidance. */
  cardWidth: 1200,
  coverPixels: 50_000,
} as const;

/** In the palette's order. */
export const POST_BLOCK_TYPES = ["text", "heading", "image", "quote", "button", "form", "guide", "divider", "spacer"] as const satisfies readonly PageBlockType[];
export type PostBlockType = (typeof POST_BLOCK_TYPES)[number];
type PostBlockSchema = (typeof pageBlockSchemas)[PostBlockType];

const postBlock = z.discriminatedUnion("type", POST_BLOCK_TYPES.map((t) => pageBlockSchemas[t]) as unknown as [PostBlockSchema, ...PostBlockSchema[]]);
export type PostBlock = z.infer<typeof postBlock>;

const POST_WORDS: Partial<Record<PostBlockType, { label?: string; about: string }>> = {
  heading: { about: "A section heading, or a smaller one under it. The headline is the post's own." },
  image: { label: "Picture", about: "A picture from your images, with alt text, an optional caption and a link." },
  form: { about: "One of your subscribe forms, drawn in the blog's look. Each sign-up becomes a contact." },
  divider: { about: "A thin line between parts of the post." },
};
export const POST_BLOCK_KINDS: ReadonlyArray<{ type: PostBlockType; label: string; about: string }> = POST_BLOCK_TYPES.map((type) => {
  const page = PAGE_BLOCK_KINDS.find((k) => k.type === type)!;
  return { type, label: POST_WORDS[type]?.label ?? page.label, about: POST_WORDS[type]?.about ?? page.about };
});

const objectOrEmpty = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const ownImage = z
  .string()
  .max(POST_LIMITS.href)
  .refine((s) => s === "" || OWN_IMAGE.test(s), "outside_picture")
  .default("");
const CATEGORY_ID = /^bct_[0-9A-Za-z]{16}$/;

const head = z.object({
  /** A draft may have none yet. */
  headline: z.string().trim().max(POST_LIMITS.headline).default(""),
  /** The description when the settings name none. */
  standfirst: z.string().trim().max(POST_LIMITS.standfirst).default(""),
  /** The link card when the settings name none. */
  cover: z.preprocess(
    objectOrEmpty,
    z.object({ src: ownImage, alt: z.string().trim().max(POST_LIMITS.alt).default(""), caption: z.string().trim().max(POST_LIMITS.caption).default("") }),
  ),
  byline: z.preprocess(
    objectOrEmpty,
    z.object({ name: z.string().trim().max(POST_LIMITS.bylineName).default(""), about: z.string().trim().max(POST_LIMITS.bylineAbout).default(""), picture: ownImage }),
  ),
  /** The first is its section. */
  categoryIds: z
    .array(z.string().regex(CATEGORY_ID, "bad_category"))
    .max(POST_LIMITS.categories, "too_many_categories")
    .refine((ids) => new Set(ids).size === ids.length, "same_category")
    .default([]),
});

const settings = z.object({
  title: z.string().trim().max(POST_LIMITS.title).default(""),
  /** "" uses the standfirst. */
  description: z.string().trim().max(POST_LIMITS.description).default(""),
  /** "" uses the cover. */
  image: ownImage,
  index: z.boolean().default(true),
});

export const postDocumentSchema = z.object({
  version: z.literal(POST_VERSION, { errorMap: () => ({ message: "bad_version" }) }),
  head: z.preprocess(objectOrEmpty, head),
  blocks: z.array(postBlock).max(POST_LIMITS.blocks, "too_many_blocks").default([]),
  settings: z.preprocess(objectOrEmpty, settings),
});

export type PostHead = z.infer<typeof head>;
export type PostSettings = z.infer<typeof settings>;
export type PostDocument = z.infer<typeof postDocumentSchema>;

export function newPostBlock(type: PostBlockType, newId: () => string = blockId): PostBlock {
  return newPageBlock(type, newId) as PostBlock;
}

export function newPostDocument(input: { headline?: string; standfirst?: string; blocks?: readonly PostBlock[] } = {}): PostDocument {
  return postDocumentSchema.parse({
    version: POST_VERSION,
    head: { headline: input.headline ?? "", standfirst: input.standfirst ?? "" },
    blocks: input.blocks ?? [newPostBlock("text")],
  });
}

export function postTexts(doc: PostDocument): string[] {
  const h = doc.head;
  const own = [h.headline, h.standfirst, h.cover.alt, h.cover.caption, h.byline.name, h.byline.about];
  const page = pageTexts({ blocks: doc.blocks, settings: { title: doc.settings.title, description: doc.settings.description } } as unknown as PageDocument);
  return [...own, ...page].filter((t) => t.trim() !== "");
}

export interface PostFacts extends PageFacts {
  categories: ReadonlyMap<string, { name: string; archived: boolean }>;
  images?: ReadonlyMap<string, { width: number; height: number }>;
  privacyLink: boolean;
}

const kindWord = (t: unknown) => (typeof t === "string" && t in PAGE_BLOCK_LABEL ? PAGE_BLOCK_LABEL[t as PageBlockType].toLowerCase() : "block");
const blockName = (b: { type: string }, index: number) => `The ${kindWord(b.type)} (block ${index + 1})`;

const HEAD_WORDS: Readonly<Record<string, string>> = {
  "head.headline": "The headline",
  "head.standfirst": "The standfirst",
  "head.cover.src": "The cover picture",
  "head.cover.alt": "The cover's alt text",
  "head.cover.caption": "The cover's caption",
  "head.byline.name": "The byline's name",
  "head.byline.about": "The byline's line about the writer",
  "head.byline.picture": "The byline's picture",
  "settings.title": "The search title",
  "settings.description": "The description",
  "settings.image": "The link card picture",
};

function placeOf(path: ReadonlyArray<string | number>, input: unknown): { words: string; blockId?: string } {
  if (path[0] === "blocks" && typeof path[1] === "number") {
    const top = ((input as { blocks?: unknown[] }).blocks ?? [])[path[1]] as { id?: unknown; type?: unknown } | undefined;
    return { words: `The ${kindWord(top?.type)} (block ${path[1] + 1})`, blockId: typeof top?.id === "string" ? top.id : undefined };
  }
  const key = path.filter((p) => typeof p === "string").join(".");
  return { words: HEAD_WORDS[key] ?? (path[0] === "settings" ? "The post's settings" : "The post") };
}

const KNOWN = POST_BLOCK_TYPES.join(", ");

function sentenceFor(issue: z.ZodIssue, input: unknown): Problem {
  const { words, blockId } = placeOf(issue.path, input);
  const last = issue.path[issue.path.length - 1];
  let sentence: string;
  if (issue.message === "bad_version") sentence = `This is not a post ${HEAD.name} can read: its version must be ${POST_VERSION}.`;
  else if (issue.message === "too_many_blocks") sentence = `A post holds at most ${POST_LIMITS.blocks} blocks. Take some out, or split it into two posts.`;
  else if (issue.code === "invalid_union_discriminator" && last === "type") {
    const given = ((input as { blocks?: Array<{ type?: unknown }> }).blocks ?? [])[Number(issue.path[1])]?.type;
    sentence =
      typeof given === "string" && given in PAGE_BLOCK_LABEL
        ? `${words} cannot go in a post: an article reads top to bottom. Use headings, text, pictures and a sign-up form, or put it on a page.`
        : `Block ${Number(issue.path[1]) + 1} is not a kind ${HEAD.name} knows. The kinds a post holds are: ${KNOWN}.`;
  } else if (issue.message === "too_many_categories") sentence = `A post goes in at most ${POST_LIMITS.categories} categories: the first is its section.`;
  else if (issue.message === "same_category") sentence = "A post names each of its categories once.";
  else if (issue.message === "bad_category") sentence = "A category is named by its id (bct_ and 16 letters and digits): list_blog_categories names them.";
  else if (issue.message === "no_merge" || issue.message === "unknown_field" || issue.message === "no_fallback")
    sentence = `${words} has a merge field. A post is read by anyone, so it has nobody's details to fill one: write the words themselves.`;
  else if (issue.message === "outside_picture")
    sentence = `${words}: a picture in a post must be one in your pictures. Upload it there, then choose it: a picture from another site would let that site see every reader.`;
  else if (issue.message === "page_link") sentence = `${words}: a link must start with https://, mailto: or tel:, or name a block in this post (#its-id). javascript:, data: and http: links are refused.`;
  else if (issue.message === "A link must start with https://, mailto: or tel:.") sentence = `${words}: a link in the words must start with https://, mailto: or tel:. javascript:, data: and http: links are refused.`;
  else if (issue.message === "bad_form") sentence = `${words} names a form ${HEAD.name} cannot read: choose one from your forms.`;
  else if (issue.message === "bad_testimonial") sentence = `${words} names a testimonial ${HEAD.name} cannot read: choose one from your agreed testimonials.`;
  else if (issue.message === "bad_id") sentence = `${words} has an id ${HEAD.name} cannot use: 4 to 24 lower-case letters and digits.`;
  else if (issue.code === "too_big" && last === "caption" && issue.path[0] === "blocks") sentence = `${words} has a caption that is too long: at most ${issue.maximum} characters. Put the rest in a text block under it.`;
  else if (issue.code === "too_big" && issue.path[0] !== "blocks") sentence = `${words} is too long: at most ${issue.maximum} characters.`;
  else if (issue.code === "too_big") sentence = `${words} is too long${typeof last === "string" ? ` (${last})` : ""}: at most ${issue.maximum}.`;
  else sentence = `${words} is not written the way ${HEAD.name} reads it${issue.path.length ? ` (${issue.path.join(".")})` : ""}: ${issue.message}.`;
  return { sentence, level: "fix", path: issue.path, ...(blockId ? { blockId } : {}) };
}

export interface PostCheckOptions {
  /** Without them, the checks that read them are left out. */
  facts?: PostFacts;
}

/**
 * `document` is null when it cannot be read at all. `fix`: it cannot go live or be scheduled, though a draft still
 * saves; `advice`: shown, never refused.
 */
export function checkPost(input: unknown, opts: PostCheckOptions = {}): { document: PostDocument | null; problems: Problem[] } {
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(input) ?? "").length;
  } catch {
    return { document: null, problems: [{ sentence: `This is not a post ${HEAD.name} can read.`, level: "fix" }] };
  }
  if (bytes > POST_LIMITS.bytes) {
    return {
      document: null,
      problems: [{ sentence: `This post is too large to keep: ${Math.round(bytes / 1000)} KB, and the most is ${POST_LIMITS.bytes / 1000} KB. Shorten it, or split it into two posts.`, level: "fix" }],
    };
  }
  const parsed = postDocumentSchema.safeParse(input);
  if (!parsed.success) {
    const seen = new Set<string>();
    return { document: null, problems: parsed.error.issues.map((i) => sentenceFor(i, input)).filter((p) => !seen.has(p.sentence) && seen.add(p.sentence)) };
  }
  return { document: parsed.data, problems: postProblems(parsed.data, opts.facts) };
}

/** A screen reader lists links by their words. */
const EMPTY_LINK_WORDS = new Set(["here", "click here", "read more"]);
const linkWordsOf = (s: string) => s.toLowerCase().replace(/[\s.,:;!?]+$/g, "").replace(/\s+/g, " ").trim();

/** Neighbouring text that carries the same link reads as one. */
function linkRuns(nodes: ReadonlyArray<InlineNode>): string[] {
  const runs: string[] = [];
  let href: string | null = null;
  let words = "";
  const end = () => {
    if (href !== null) runs.push(words);
    href = null;
    words = "";
  };
  for (const n of nodes) {
    const link = n.type === "text" ? n.marks?.find((m) => m.type === "link") : undefined;
    const at = link && "attrs" in link ? (link.attrs as { href: string }).href : null;
    if (at === null || at !== href) end();
    if (at !== null && n.type === "text") {
      href = at;
      words += n.text;
    }
  }
  end();
  return runs;
}

function richLinkRuns(nodes: ReadonlyArray<Paragraph | ListNode>): string[] {
  return nodes.flatMap((n) => (n.type === "paragraph" ? linkRuns(n.content ?? []) : n.content.flatMap((item) => richLinkRuns(item.content))));
}

export function postProblems(doc: PostDocument, facts?: PostFacts): Problem[] {
  const { fix, advice: blockAdvice, forms, guides } = blockProblems(doc.blocks as PageBlock[], facts);
  const h = doc.head;
  const s = doc.settings;
  const headFix: Problem[] = [];
  const advice: Problem[] = [];
  const say = (list: Problem[], sentence: string, level: Problem["level"], blockId?: string) => void list.push(blockId ? { sentence, level, blockId } : { sentence, level });

  if (!h.headline) say(headFix, "A post needs a headline: it is its name everywhere.", "fix");
  if (h.cover.src && !h.cover.alt) say(headFix, "The cover picture needs alt text: say what it shows, for readers who never see it.", "fix");
  if (facts) {
    for (const id of h.categoryIds) {
      const c = facts.categories.get(id);
      if (!c) say(headFix, "One of the post's categories does not exist any more. Choose another in Post settings.", "fix");
      else if (c.archived) say(headFix, `The post is in ${c.name}, which is archived. Choose another category, or bring it back.`, "fix");
    }
  }

  if (h.categoryIds.length === 0) say(advice, "The post is in no category: it shows only on the blog's front page. Choose one in Post settings.", "advice");
  if (!h.cover.src) say(advice, "The post has no cover picture: lists and link cards show it without one.", "advice");
  const description = s.description || h.standfirst;
  if (!description) say(advice, "The post has no standfirst and no description: search results and shared links show a line from it. Add a standfirst under the headline.", "advice");
  else if (description.length < POST_LIMITS.descriptionLeast)
    say(advice, `The description is ${description.length} characters: search results have room for about ${POST_LIMITS.description}. Say a little more.`, "advice");
  const title = s.title || h.headline;
  if (title.length > POST_LIMITS.titleShown) say(advice, `Search results cut a title at about ${POST_LIMITS.titleShown} characters: ${title.slice(0, POST_LIMITS.titleShown)}...`, "advice");
  const card = s.image || h.cover.src;
  const cardSize = card ? facts?.images?.get(card) : undefined;
  if (cardSize && cardSize.width < POST_LIMITS.cardWidth)
    say(advice, `The link card picture is ${cardSize.width} pixels wide: link cards look best from ${POST_LIMITS.cardWidth.toLocaleString("en-GB")}. Choose a wider one in Post settings.`, "advice");
  const coverSize = h.cover.src ? facts?.images?.get(h.cover.src) : undefined;
  if (coverSize && coverSize.width * coverSize.height < POST_LIMITS.coverPixels)
    say(advice, `The cover picture is ${coverSize.width} by ${coverSize.height} pixels: search engines ask for at least ${POST_LIMITS.coverPixels.toLocaleString("en-GB")} pixels. Choose a larger one.`, "advice");

  // The headline is the post's h1, a section heading its h2 and a smaller one its h3.
  const own: Problem[] = [];
  const firstHeading = doc.blocks.findIndex((b) => b.type === "heading" && b.content.length > 0);
  const first = doc.blocks[firstHeading];
  if (first?.type === "heading" && first.level === 2)
    say(own, `${blockName(first, firstHeading)} is a smaller heading before any section heading: screen readers and search engines read the outline. Make it a section heading.`, "advice", first.id);
  for (const [i, b] of doc.blocks.entries()) {
    const runs = b.type === "text" ? richLinkRuns(b.content.content) : b.type === "quote" ? linkRuns(b.content) : b.type === "button" && b.href ? [b.label] : [];
    const bare = runs.find((r) => EMPTY_LINK_WORDS.has(linkWordsOf(r)));
    if (bare !== undefined) say(own, `${blockName(b, i)} has a link that says only "${bare.trim()}": a screen reader lists links by their words. Say where it goes.`, "advice", b.id);
  }

  if (facts?.domainNotReady) say(own, `${facts.domainNotReady} does not point at this server yet. Nobody can read the post there until it does.`, "advice");
  if (forms > 0 && facts && !facts.privacyLink) say(own, "The post takes sign-ups and the blog's footer links to no privacy notice. Add the link to yours on Blog settings, Footer.", "advice");
  else if (guides > 0 && facts && !facts.privacyLink)
    say(own, "The post asks for email addresses for a guide and the blog's footer links to no privacy notice. Add the link to yours on Blog settings, Footer.", "advice");
  return [...headFix, ...fix, ...advice, ...blockAdvice, ...own];
}

/** The first thing that stops a post going live, as a sentence, or null. */
export function firstPostFix(problems: readonly Problem[]): string | null {
  return problems.find((p) => p.level === "fix")?.sentence ?? null;
}

export const postName = (doc: Pick<PostDocument, "head">): string => doc.head.headline || "Untitled post";

export { plainWords };
