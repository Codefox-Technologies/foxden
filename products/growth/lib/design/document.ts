import { z } from "zod/v3";
import { ACCENT_IDS, BACKGROUND_IDS, SPACE, SPACER_HEIGHTS, WIDTHS, type AccentId, type BackgroundId, type EmailWidth, type SpacerSize } from "./palette";
import { HEAD } from "@/lib/brand/head";
import { cleanHtml, compileHtml, type HtmlNode } from "./html";
import { HTML_LIMITS } from "./html-limits";
import { ASK_KINDS, blockShowSchema, CONDITION_LIMITS, CONDITION_WORDS, conditionSchema } from "./conditions";

/**
 * This file and the renderer are the contract: a field is added, never renamed or removed, and a change that needs
 * either is a new `version`. Client-safe.
 */

export const DOCUMENT_VERSION = 1;

export const LIMITS = {
  blocks: 60,
  columnBlocks: 6,
  /** Characters in one text block, heading or quote. */
  words: 6000,
  heading: 300,
  label: 60,
  alt: 300,
  href: 2000,
  attribution: 120,
  preheader: 150,
  why: 300,
  unsubscribe: 60,
  webCopy: 60,
  fallback: 80,
  attributeKey: 60,
  /** Characters, cleaned: the whole email's Gmail limit is the lint's. */
  html: HTML_LIMITS.chars,
  listDepth: 3,
  bytes: 200_000,
} as const;

/**
 * A booking link is a link and not a value: its `key` is the id of the person whose booking page it opens, and its
 * fallback is the link's words.
 */
export const MERGE_FIELDS = {
  first_name: { label: "First name", example: "there" },
  last_name: { label: "Last name", example: "" },
  company: { label: "Company", example: "your team" },
  email: { label: "Email address", example: "you" },
  attribute: { label: "An attribute", example: "" },
  booking_link: { label: "Booking link", example: "Book a time" },
} as const;
export type MergeFieldName = keyof typeof MERGE_FIELDS;
const MERGE_NAMES = Object.keys(MERGE_FIELDS) as [MergeFieldName, ...MergeFieldName[]];

/** Nothing else. */
export function isSafeHref(href: string): boolean {
  const value = href.trim();
  if (value !== href || value.length === 0 || value.length > LIMITS.href) return false;
  if (/^mailto:[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/i.test(value)) return true;
  if (/^tel:\+?[0-9 ().-]{3,32}$/i.test(value)) return true;
  if (!/^https:\/\//i.test(value) || /[\s<>"'`]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Made absolute from `BASE_URL` when rendered. */
export const OWN_IMAGE = /^\/api\/public\/images\/[0-9a-f]{32}\.(png|jpg|gif)$/;

export function isSafeImageSrc(src: string): boolean {
  if (OWN_IMAGE.test(src)) return true;
  return isSafeHref(src) && /^https:/i.test(src);
}

const HREF_SENTENCE = "A link must start with https://, mailto: or tel:.";

const linkMark = z.object({
  type: z.literal("link"),
  attrs: z.object({ href: z.string().max(LIMITS.href).refine(isSafeHref, HREF_SENTENCE) }),
});
const mark = z.discriminatedUnion("type", [linkMark, z.object({ type: z.literal("bold") }), z.object({ type: z.literal("italic") }), z.object({ type: z.literal("underline") })]);

const textNode = z.object({ type: z.literal("text"), text: z.string().min(1), marks: z.array(mark).max(4).optional() });
const breakNode = z.object({ type: z.literal("hardBreak") });
export const mergeAttrs = z.object({
  field: z.enum(MERGE_NAMES, { errorMap: () => ({ message: "unknown_field" }) }),
  /** For `booking_link`: whose booking page, by the person's id. */
  key: z.string().trim().max(LIMITS.attributeKey).optional(),
  fallback: z.string({ required_error: "no_fallback", invalid_type_error: "no_fallback" }).trim().min(1, "no_fallback").max(LIMITS.fallback),
});
const mergeNode = z.object({ type: z.literal("mergeField"), attrs: mergeAttrs });
export const inlineNode = z.discriminatedUnion("type", [textNode, breakNode, mergeNode]);
export const plainInline = z.discriminatedUnion("type", [textNode.omit({ marks: true }), mergeNode]);

const paragraph = z.object({ type: z.literal("paragraph"), content: z.array(inlineNode).max(2000).optional() });

type ListNode = { type: "bulletList" | "orderedList"; attrs?: { start?: number }; content: { type: "listItem"; content: Array<z.infer<typeof paragraph> | ListNode> }[] };
const listNode: z.ZodType<ListNode> = z.lazy(() =>
  z.object({
    type: z.enum(["bulletList", "orderedList"]),
    attrs: z.object({ start: z.number().int().min(1).max(10_000).optional() }).optional(),
    content: z
      .array(z.object({ type: z.literal("listItem"), content: z.array(z.union([paragraph, listNode])).min(1).max(20) }))
      .min(1)
      .max(100),
  }),
);
const richTextWithMerge = z.object({ type: z.literal("doc"), content: z.array(z.union([paragraph, listNode])).max(200) });

const holdsMerge = (nodes: ReadonlyArray<{ type: string; content?: unknown }>): boolean =>
  nodes.some((n) => n.type === "mergeField" || (Array.isArray(n.content) && holdsMerge(n.content as Array<{ type: string; content?: unknown }>)));

/** A web page is read by anyone: a merge field is refused. */
export function richTextOf(o: { merge: true }): typeof richTextWithMerge;
export function richTextOf(o: { merge: false }): z.ZodType<z.infer<typeof richTextWithMerge>>;
export function richTextOf({ merge }: { merge: boolean }): z.ZodType<z.infer<typeof richTextWithMerge>> {
  return merge ? richTextWithMerge : richTextWithMerge.refine((t) => !holdsMerge(t.content), "no_merge");
}
export const richText = richTextOf({ merge: true });

export type Mark = z.infer<typeof mark>;
export type TextNode = z.infer<typeof textNode>;
export type MergeNode = z.infer<typeof mergeNode>;
export type InlineNode = z.infer<typeof inlineNode>;
export type PlainInline = z.infer<typeof plainInline>;
export type Paragraph = z.infer<typeof paragraph>;
export type { ListNode };
export type RichText = z.infer<typeof richText>;

const id = z.string().regex(/^[a-z0-9]{4,24}$/, "bad_id");
/** Absent, everyone. Refused on an ask and inside a column. */
const show = blockShowSchema.optional();
const align = z.enum(["left", "center"]).default("left");

const textBlock = z.object({ type: z.literal("text"), id, align, content: richText, show });
const headingBlock = z.object({ type: z.literal("heading"), id, align, level: z.union([z.literal(1), z.literal(2)]).default(1), content: z.array(plainInline).max(200), show });
const imageBlock = z.object({
  type: z.literal("image"),
  id,
  src: z.string().max(LIMITS.href).refine((s) => s === "" || isSafeImageSrc(s), "bad_src"),
  alt: z.string().trim().max(LIMITS.alt),
  href: z.string().max(LIMITS.href).refine((h) => h === "" || isSafeHref(h), HREF_SENTENCE).default(""),
  width: z.union([z.literal(100), z.literal(75), z.literal(50), z.literal(33)]).default(100),
  align: z.enum(["left", "center"]).default("center"),
  show,
});
const buttonBlock = z.object({
  type: z.literal("button"),
  id,
  label: z.string().trim().max(LIMITS.label),
  href: z.string().max(LIMITS.href).refine((h) => h === "" || isSafeHref(h), HREF_SENTENCE),
  align: z.enum(["left", "center", "right"]).default("left"),
  show,
});
const dividerBlock = z.object({ type: z.literal("divider"), id, show });
const spacerBlock = z.object({ type: z.literal("spacer"), id, size: z.enum(Object.keys(SPACER_HEIGHTS) as [SpacerSize, ...SpacerSize[]]).default("medium"), show });
const quoteBlock = z.object({
  type: z.literal("quote"),
  id,
  content: z.array(inlineNode).max(2000),
  attribution: z.string().trim().max(LIMITS.attribution).default(""),
  /** Whose words, and whether they agreed. Never drawn. */
  testimonialId: z.string().regex(/^tsm_[0-9A-Za-z]{16}$/, "bad_testimonial").optional(),
  /** Whose words, so Forget this author can take them out. Never drawn. */
  mentionId: z.string().regex(/^mnt_[0-9A-Za-z]{16}$/, "bad_mention").optional(),
  show,
});

/** At the top level only, never in a column. One not chosen yet draws nothing. */
const SURVEY_ID = /^svy_[0-9A-Za-z]{16}$/;
const surveyBlock = z.object({
  type: z.literal("survey"),
  id,
  surveyId: z.string().refine((v) => v === "" || SURVEY_ID.test(v), "bad_ask").default(""),
  align: z.enum(["left", "center"]).default("left"),
  show,
});

const SITE_ID = /^rvs_[0-9A-Za-z]{16}$/;
/** The company's own page is the reader's own link. */
const reviewBlock = z.object({
  type: z.literal("review"),
  id,
  siteIds: z.array(z.string().refine((v) => SITE_ID.test(v), "bad_ask")).max(3).default([]),
  align: z.enum(["left", "center"]).default("center"),
  show,
});

const PROGRAM_ID = /^rfp_[0-9A-Za-z]{16}$/;
const referralBlock = z.object({
  type: z.literal("referral"),
  id,
  programId: z.string().refine((v) => v === "" || PROGRAM_ID.test(v), "bad_ask").default(""),
  label: z.string().trim().max(60).default("Your link to share"),
  show,
});

/**
 * `html` is the cleaned HTML: what is stored is what is drawn. `text` and `links` are derived from it on every read,
 * never taken from the input, so a tool cannot smuggle words past the checks.
 */
const htmlBlock = z.object({
  type: z.literal("html"),
  id,
  // What is sent may be longer than what cleaning leaves; the cleaned block is held to LIMITS.html.
  html: z.string().max(HTML_LIMITS.source),
  text: z.string().max(HTML_LIMITS.source).default(""),
  links: z.array(z.object({ href: z.string().max(LIMITS.href), words: z.string().max(LIMITS.words) })).max(200).default([]),
  show,
});

const columnChild = z.discriminatedUnion("type", [textBlock, imageBlock, buttonBlock]);
const columnsBlock = z.object({
  type: z.literal("columns"),
  id,
  columns: z.tuple([
    z.object({ blocks: z.array(columnChild).max(LIMITS.columnBlocks) }),
    z.object({ blocks: z.array(columnChild).max(LIMITS.columnBlocks) }),
  ]),
  show,
});

const block = z.discriminatedUnion("type", [textBlock, headingBlock, imageBlock, buttonBlock, dividerBlock, spacerBlock, quoteBlock, columnsBlock, surveyBlock, reviewBlock, referralBlock, htmlBlock]);

export const emailBlockSchemas = {
  text: textBlock,
  heading: headingBlock,
  image: imageBlock,
  button: buttonBlock,
  divider: dividerBlock,
  spacer: spacerBlock,
  quote: quoteBlock,
  columns: columnsBlock,
  survey: surveyBlock,
  review: reviewBlock,
  referral: referralBlock,
  html: htmlBlock,
} as const;

export type TextBlock = z.infer<typeof textBlock>;
export type HeadingBlock = z.infer<typeof headingBlock>;
export type ImageBlock = z.infer<typeof imageBlock>;
export type ButtonBlock = z.infer<typeof buttonBlock>;
export type DividerBlock = z.infer<typeof dividerBlock>;
export type SpacerBlock = z.infer<typeof spacerBlock>;
export type QuoteBlock = z.infer<typeof quoteBlock>;
export type ColumnsBlock = z.infer<typeof columnsBlock>;
export type SurveyBlock = z.infer<typeof surveyBlock>;
export type ReviewBlock = z.infer<typeof reviewBlock>;
export type ReferralBlock = z.infer<typeof referralBlock>;
export type HtmlBlock = z.infer<typeof htmlBlock>;
export type ColumnChild = z.infer<typeof columnChild>;
export type Block = z.infer<typeof block>;
export type BlockType = Block["type"];
export type UnplacedBlock = Block extends infer B ? (B extends Block ? Omit<B, "id"> & { id?: string } : never) : never;

export const FOOTER_DEFAULTS = {
  why: "You are getting this email because you signed up for news from us.",
  unsubscribe: "Unsubscribe",
} as const;

const footer = z
  .object({
    why: z.string().trim().max(LIMITS.why).catch(FOOTER_DEFAULTS.why),
    unsubscribe: z.string().trim().max(LIMITS.unsubscribe).catch(FOOTER_DEFAULTS.unsubscribe),
  })
  // Its link is not theirs to take away: blank words get the default back.
  .transform((f) => ({ why: f.why || FOOTER_DEFAULTS.why, unsubscribe: f.unsubscribe || FOOTER_DEFAULTS.unsubscribe }));

export const WEB_COPY_WORDS = "View this email in your browser";

/** Off unless switched on. */
const webCopy = z
  .object({
    show: z.boolean().catch(false),
    words: z.string().trim().max(LIMITS.webCopy).catch(WEB_COPY_WORDS),
  })
  .transform((w) => ({ show: w.show, words: w.words || WEB_COPY_WORDS }));

const settings = z.object({
  preheader: z.string().trim().max(LIMITS.preheader).default(""),
  width: z.union([z.literal(560), z.literal(600), z.literal(640)]).default(600),
  background: z.enum(BACKGROUND_IDS as [BackgroundId, ...BackgroundId[]]).default("paper"),
  accent: z.enum(ACCENT_IDS as [AccentId, ...AccentId[]]).default("brand"),
  logo: z.boolean().default(true),
  // Missing, null or not an object: the footer it must carry, in the default words.
  footer: z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), footer),
  /** Absent, none: an email that had none reads as it did. */
  conditions: z.array(conditionSchema).max(CONDITION_LIMITS.perEmail, "too_many_conditions").optional(),
  /** Absent, off: an email saved before it reads as it did. */
  webCopy: webCopy.optional(),
});

const documentSchema = z.object({
  version: z.literal(DOCUMENT_VERSION, { errorMap: () => ({ message: "bad_version" }) }),
  blocks: z.array(block).max(LIMITS.blocks, "too_many_blocks"),
  settings: z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), settings),
});

export { documentSchema as emailDocumentSchema };
export type EmailSettings = z.infer<typeof settings>;
export type EmailDocument = z.infer<typeof documentSchema>;
export type FooterWords = EmailSettings["footer"];
export { WIDTHS, type EmailWidth };

export const BLOCK_KINDS: ReadonlyArray<{ type: BlockType; label: string; about: string }> = [
  { type: "heading", label: "Heading", about: "A title, large or smaller. Plain words and merge fields." },
  { type: "text", label: "Text", about: "Paragraphs and lists, with bold, italic, underline, links and merge fields." },
  { type: "image", label: "Image", about: "A picture you upload or link to, with alt text, an optional link and a width." },
  { type: "button", label: "Button", about: "One clear action: a label and the page it opens." },
  { type: "survey", label: "Survey question", about: "A survey's question as a row of numbers: one click opens the reader's answer page with that score chosen." },
  { type: "review", label: "Review request", about: "A button for each place you ask for reviews (up to three): Google, Trustpilot, G2, another site, or your own page." },
  { type: "referral", label: "Referral link", about: "Each reader's own link to share with a friend: when the friend signs up and confirms, the reader's reward is owed." },
  { type: "quote", label: "Quote", about: "Someone's words set apart, with who said them." },
  { type: "columns", label: "Two columns", about: "Text, images or buttons side by side; they stack on a phone." },
  { type: "html", label: "HTML", about: "Your own HTML, cleaned so every mail app draws it and every check reads it: tables, text, links and pictures." },
  { type: "divider", label: "Divider", about: "A thin line between parts of the email." },
  { type: "spacer", label: "Spacer", about: "Room between blocks: small, medium or large." },
];
export const BLOCK_LABEL: Record<BlockType, string> = Object.fromEntries(BLOCK_KINDS.map((k) => [k.type, k.label])) as Record<BlockType, string>;
export const blockWord = (type: BlockType): string => (type === "html" ? "HTML block" : BLOCK_LABEL[type].toLowerCase());
export const COLUMN_KINDS: ReadonlyArray<ColumnChild["type"]> = ["text", "image", "button"];

export function blockId(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10);
}

export const emptyText = (): RichText => ({ type: "doc", content: [{ type: "paragraph" }] });
export const paragraphs = (...parts: string[]): RichText => ({
  type: "doc",
  content: parts.map((p) => (p ? { type: "paragraph" as const, content: [{ type: "text" as const, text: p }] } : { type: "paragraph" as const })),
});

export function newBlock(type: BlockType, id = blockId()): Block {
  switch (type) {
    case "text":
      return { type, id, align: "left", content: emptyText() };
    case "heading":
      return { type, id, align: "left", level: 1, content: [] };
    case "image":
      return { type, id, src: "", alt: "", href: "", width: 100, align: "center" };
    case "button":
      return { type, id, label: "Read more", href: "", align: "left" };
    case "divider":
      return { type, id };
    case "spacer":
      return { type, id, size: "medium" };
    case "quote":
      return { type, id, content: [], attribution: "" };
    case "survey":
      return { type, id, surveyId: "", align: "left" };
    case "review":
      return { type, id, siteIds: [], align: "center" };
    case "referral":
      return { type, id, programId: "", label: "Your link to share" };
    case "html":
      return { type, id, html: "", text: "", links: [] };
    case "columns":
      return {
        type,
        id,
        columns: [
          { blocks: [{ type: "image", id: blockId(), src: "", alt: "", href: "", width: 100, align: "center" }, { type: "text", id: blockId(), align: "left", content: emptyText() }] },
          { blocks: [{ type: "image", id: blockId(), src: "", alt: "", href: "", width: 100, align: "center" }, { type: "text", id: blockId(), align: "left", content: emptyText() }] },
        ],
      };
  }
}

export function cloneBlock<T extends Block>(b: T): T {
  const copy = structuredClone(b) as T;
  copy.id = blockId();
  if (copy.type === "columns") for (const column of copy.columns) for (const child of column.blocks) child.id = blockId();
  return copy;
}

export function blankDocument(): EmailDocument {
  return documentSchema.parse({ version: DOCUMENT_VERSION, blocks: [] });
}

/**
 * `fix`: a save refuses it. `advice`: the block is left out of the email until it is finished, and nothing is
 * refused.
 */
export interface Problem {
  sentence: string;
  level: "fix" | "advice";
  blockId?: string;
  /** For a document that cannot be read. */
  path?: ReadonlyArray<string | number>;
}

const ORDINAL = ["first", "second"];

function placeOf(path: ReadonlyArray<string | number>, input: unknown): { words: string; blockId?: string } {
  if (path[0] !== "blocks" || typeof path[1] !== "number") return { words: path[0] === "settings" ? "The email's settings" : "The email" };
  const blocks = (input as { blocks?: unknown[] }).blocks ?? [];
  const top = blocks[path[1]] as { id?: unknown; type?: unknown; columns?: Array<{ blocks?: unknown[] }> } | undefined;
  const kind = (t: unknown) => (typeof t === "string" && Object.hasOwn(BLOCK_LABEL, t) ? blockWord(t as BlockType) : "block");
  const at = `block ${path[1] + 1}`;
  if (path[2] === "columns" && typeof path[3] === "number" && path[4] === "blocks" && typeof path[5] === "number") {
    const child = top?.columns?.[path[3]]?.blocks?.[path[5]] as { id?: unknown; type?: unknown } | undefined;
    return { words: `The ${kind(child?.type)} in the ${ORDINAL[path[3]] ?? "other"} column of ${at}`, blockId: typeof child?.id === "string" ? child.id : undefined };
  }
  return { words: `The ${kind(top?.type)} (${at})`, blockId: typeof top?.id === "string" ? top.id : undefined };
}

const KNOWN = BLOCK_KINDS.map((k) => k.type).join(", ");

function sentenceFor(issue: z.ZodIssue, input: unknown): Problem {
  const { words, blockId } = placeOf(issue.path, input);
  const last = issue.path[issue.path.length - 1];
  let sentence: string;
  if (issue.message === "bad_version") sentence = `This is not an email ${HEAD.name} can read: its version must be ${DOCUMENT_VERSION}.`;
  else if (issue.message === "too_many_blocks") sentence = `An email holds at most ${LIMITS.blocks} blocks. Take some out, or split it in two.`;
  else if (issue.code === "invalid_union_discriminator" && last === "type" && issue.path.length === 3) sentence = `Block ${Number(issue.path[1]) + 1} is not a kind ${HEAD.name} knows. The kinds are: ${KNOWN}.`;
  else if (issue.code === "invalid_union_discriminator" && issue.path.includes("columns")) sentence = `${words} cannot go in a column: a column holds text, images and buttons.`;
  else if (issue.message === "unknown_field") sentence = `${words} has a merge field ${HEAD.name} does not know. The fields are first_name, last_name, company, email and attribute (with its key).`;
  else if (issue.message === "no_fallback") sentence = `${words} has a merge field with no fallback. Give it the words to use when a contact has none, such as "there" for a first name.`;
  else if (issue.message === "bad_src") sentence = `${words}: an image must be one you uploaded or an https address. Other addresses, data: images among them, are refused.`;
  else if (issue.message === HREF_SENTENCE) sentence = `${words}: ${HREF_SENTENCE} javascript:, data: and http: links are refused.`;
  else if (issue.message === "bad_ask") sentence = `${words} names something ${HEAD.name} does not have: choose it again in the block's settings.`;
  else if (issue.message === "bad_id") sentence = `${words} has an id ${HEAD.name} cannot use: 4 to 24 lower-case letters and digits.`;
  else if (issue.message === "bad_condition_id") sentence = CONDITION_WORDS.id;
  else if (issue.message === "condition_name") sentence = CONDITION_WORDS.name;
  else if (issue.message === "too_many_conditions") sentence = CONDITION_WORDS.tooMany;
  else if (issue.code === "too_big") sentence = `${words} is too long${typeof last === "string" ? ` (${last})` : ""}: at most ${issue.maximum}.`;
  else sentence = `${words} is not written the way ${HEAD.name} reads it${issue.path.length ? ` (${issue.path.join(".")})` : ""}: ${issue.message}.`;
  return { sentence, level: "fix", path: issue.path, ...(blockId ? { blockId } : {}) };
}

function walkLists(nodes: ReadonlyArray<Paragraph | ListNode>, depth: number): number {
  let deepest = depth;
  for (const n of nodes) {
    if (n.type === "paragraph") continue;
    for (const item of n.content) deepest = Math.max(deepest, walkLists(item.content, depth + 1));
  }
  return deepest;
}

export function* everyBlock(doc: Pick<EmailDocument, "blocks">): Generator<{ block: Block | ColumnChild; top: Block; index: number }> {
  for (const [index, top] of doc.blocks.entries()) {
    yield { block: top, top, index };
    if (top.type === "columns") for (const column of top.columns) for (const child of column.blocks) yield { block: child, top, index };
  }
}

export function* mergeFieldsOf(b: Block | ColumnChild): Generator<MergeNode["attrs"]> {
  const inline = function* (nodes: ReadonlyArray<InlineNode | PlainInline>) {
    for (const n of nodes) if (n.type === "mergeField") yield n.attrs;
  };
  const rich = function* (nodes: ReadonlyArray<Paragraph | ListNode>): Generator<MergeNode["attrs"]> {
    for (const n of nodes) {
      if (n.type === "paragraph") yield* inline(n.content ?? []);
      else for (const item of n.content) yield* rich(item.content);
    }
  };
  if (b.type === "text") yield* rich(b.content.content);
  else if (b.type === "heading" || b.type === "quote") yield* inline(b.content);
  else if (b.type === "columns") for (const column of b.columns) for (const child of column.blocks) yield* mergeFieldsOf(child);
  else if (b.type === "html") yield* htmlMerges(compileHtml(b.html).nodes);
}

function* htmlMerges(nodes: readonly HtmlNode[]): Generator<MergeNode["attrs"]> {
  for (const n of nodes) {
    if (n.t === "merge") yield n.field;
    else if (n.t === "el") yield* htmlMerges(n.kids);
  }
}

export interface CheckOptions {
  /** Unchecked when absent. */
  attributeKeys?: ReadonlySet<string>;
}

export const htmlWidthOf = (width: number): number => width - SPACE.cardX * 2;

/** `document` is null when it cannot be read at all. Problems in a document that reads are things a save refuses. */
export function checkDocument(input: unknown, opts: CheckOptions = {}): { document: EmailDocument | null; problems: Problem[] } {
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(input) ?? "").length;
  } catch {
    return { document: null, problems: [{ sentence: `This is not an email ${HEAD.name} can read.`, level: "fix" }] };
  }
  if (bytes > LIMITS.bytes) {
    return {
      document: null,
      problems: [{ sentence: `This email is too large to keep: ${Math.round(bytes / 1000)} KB, and the most is ${LIMITS.bytes / 1000} KB. Shorten it or split it in two.`, level: "fix" }],
    };
  }
  const parsed = documentSchema.safeParse(input);
  if (!parsed.success) {
    const seen = new Set<string>();
    const problems = parsed.error.issues.map((i) => sentenceFor(i, input)).filter((p) => !seen.has(p.sentence) && seen.add(p.sentence));
    return { document: null, problems };
  }
  const document = parsed.data;
  const problems: Problem[] = [];
  const ids = new Set<string>();
  let surveys = 0;
  const conditions = document.settings.conditions ?? [];
  const used = new Set<string>();
  for (const { block: b, top, index } of everyBlock(document)) {
    const at = (words: string, level: Problem["level"] = "fix"): Problem => ({ sentence: words, level, blockId: b.id });
    const column = top.type === "columns" && top !== b ? top.columns.findIndex((c) => c.blocks.some((child) => child.id === b.id)) : -1;
    const name =
      column >= 0
        ? `The ${blockWord(b.type)} in the ${ORDINAL[column]} column of block ${index + 1}`
        : `The ${blockWord(b.type)} (block ${index + 1})`;
    if (ids.has(b.id)) problems.push(at(`${name} shares its id with another block. Give each block its own.`));
    ids.add(b.id);
    if (b.type === "image") {
      if (!b.src) problems.push(at(`${name} has no picture yet, so it is left out of the email. Upload one or choose one from your images.`, "advice"));
      else if (!b.alt) problems.push(at(`${name} needs alt text: say what the picture shows, for readers who never see it.`));
    }
    if (b.type === "button" && (!b.label || !b.href)) {
      problems.push(at(`${name} is left out of the email until it has ${!b.label && !b.href ? "a label and a link" : !b.label ? "a label" : "a link to the page it opens"}.`, "advice"));
    }
    if (b.type === "survey") {
      if (!b.surveyId) problems.push(at(`${name} is left out of the email until you choose a survey.`, "advice"));
      else if (++surveys > 1) problems.push(at("An email asks one survey question. Take out the second."));
    }
    if (b.type === "review" && b.siteIds.length === 0) problems.push(at(`${name} is left out of the email until you choose where to ask for reviews.`, "advice"));
    if (b.type === "referral" && !b.programId) problems.push(at(`${name} is left out of the email until you choose a referral programme.`, "advice"));
    if (b.type === "html") {
      // On every read: its words and links are derived from what is kept.
      const cleaned = cleanHtml(b.html, { attributeKeys: opts.attributeKeys, contentWidth: htmlWidthOf(document.settings.width) });
      b.html = cleaned.html;
      b.text = cleaned.text;
      b.links = cleaned.links;
      for (const p of cleaned.problems) problems.push(at(`${name}: ${p.sentence}`, p.level));
    }
    if (b.show) {
      if (column >= 0) problems.push(at(`${name}: ${CONDITION_WORDS.inColumn}`));
      else if (ASK_KINDS.has(b.type)) problems.push(at(`${name}: ${CONDITION_WORDS.ask}`));
      else if (b.show.when !== "email_only" && !conditions.some((c) => c.id === (b.show as { condition: string }).condition)) problems.push(at(CONDITION_WORDS.missing(name)));
      else if (b.show.when !== "email_only") used.add(b.show.condition);
    }
    if (b.type === "text" && walkLists(b.content.content, 0) > LIMITS.listDepth) problems.push(at(`${name} has a list more than ${LIMITS.listDepth} deep. Bring the inner items out a level.`));
    if (b.type === "text" || b.type === "heading" || b.type === "quote") {
      const length = JSON.stringify(b.content).length;
      if (length > LIMITS.words * 4) problems.push(at(`${name} is too long for one block. Split it in two.`));
    }
    for (const field of mergeFieldsOf(b)) {
      if (field.field === "attribute") {
        if (!field.key) problems.push(at(`${name} has an attribute merge field with no attribute named. Choose which one.`));
        else if (opts.attributeKeys && !opts.attributeKeys.has(field.key)) {
          problems.push(at(`${name} has a merge field for the attribute "${field.key}", which no contact has. Choose one your contacts hold.`));
        }
      }
      if (field.field === "booking_link" && !/^usr_[A-Za-z0-9]{8,40}$/.test(field.key ?? "")) problems.push(at(`${name} has a booking link with nobody chosen. Choose whose booking page it opens.`));
    }
  }
  if (new Set(conditions.map((c) => c.id)).size !== conditions.length) problems.push({ sentence: CONDITION_WORDS.duplicate, level: "fix" });
  const names = new Set<string>();
  for (const c of conditions) {
    const key = c.name.toLowerCase();
    if (names.has(key)) problems.push({ sentence: CONDITION_WORDS.sameName(c.name), level: "fix" });
    names.add(key);
    if (!used.has(c.id)) problems.push({ sentence: CONDITION_WORDS.unused(c.name), level: "advice" });
  }
  return { document, problems };
}
