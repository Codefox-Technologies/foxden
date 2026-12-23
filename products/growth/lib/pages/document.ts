import { z } from "zod/v3";
import { blockId, emptyText, inlineNode, isSafeHref, LIMITS, OWN_IMAGE, plainInline, richTextOf, type InlineNode, type ListNode, type Paragraph, type PlainInline, type Problem } from "@/lib/design/document";
import { ACCENT_IDS, BACKGROUND_IDS, type AccentId, type BackgroundId } from "@/lib/design/palette";
import { HEAD } from "@/lib/brand/head";

/**
 * This file is the contract: a field is added, never renamed or removed, and a change that needs either is a new
 * `version`. A page's words hold no merge field: nobody's values fill them. There is no custom code anywhere: no
 * HTML, no CSS, no script, no head tags. A version 1 document keeps its version and may hold none of the kinds
 * version 2 brought. Client-safe.
 */

export const PAGE_VERSION = 2;
/** The versions a page document may carry: every one ever written, read forever. */
export const PAGE_VERSIONS = [1, 2] as const;

export const PAGE_LIMITS = {
  blocks: 60,
  columns: 3,
  columnBlocks: 6,
  bytes: 200_000,
  heading: LIMITS.heading,
  heroHeading: 120,
  heroText: 400,
  label: LIMITS.label,
  alt: LIMITS.alt,
  href: LIMITS.href,
  attribution: LIMITS.attribution,
  frameTitle: 120,
  wallHeading: 120,
  wallTestimonials: 12,
  title: 70,
  description: 160,
  footerWords: 300,
  caption: 200,
  words: LIMITS.words,
  personaliseSlotBlocks: 8,
  menuItems: 12,
  menuLabel: 60,
} as const;

/** A link to a block on the same page: `#` and its id. */
const BLOCK_LINK = /^#[a-z0-9]{4,24}$/;

export function isPageHref(href: string): boolean {
  return BLOCK_LINK.test(href) || isSafeHref(href);
}

const LINK_SENTENCE = "page_link";

/** Rich text a page holds: the email's tree, with no merge field (a visitor has no values to fill one). */
const pageRichText = richTextOf({ merge: false });
const holdsMergeInline = (nodes: ReadonlyArray<{ type: string }>) => nodes.some((n) => n.type === "mergeField");
const pageInline = z.array(inlineNode).max(2000).refine((nodes) => !holdsMergeInline(nodes), "no_merge");
const pagePlain = z.array(plainInline).max(200).refine((nodes) => !holdsMergeInline(nodes), "no_merge");

const id = z.string().regex(/^[a-z0-9]{4,24}$/, "bad_id");
const align = z.enum(["left", "center"]).default("left");
const href = z
  .string()
  .max(PAGE_LIMITS.href)
  .refine((h) => h === "" || isPageHref(h), LINK_SENTENCE)
  .default("");
/** A picture on a page is one from the image library, served from the page's own address: never an address elsewhere. */
const imageSrc = z.string().max(PAGE_LIMITS.href).refine((s) => s === "" || OWN_IMAGE.test(s), "outside_picture");

const textBlock = z.object({ type: z.literal("text"), id, align, content: pageRichText });
const headingBlock = z.object({ type: z.literal("heading"), id, align, level: z.union([z.literal(1), z.literal(2)]).default(1), content: pagePlain });
const imageBlock = z.object({
  type: z.literal("image"),
  id,
  src: imageSrc,
  alt: z.string().trim().max(PAGE_LIMITS.alt),
  href,
  width: z.union([z.literal(100), z.literal(75), z.literal(50), z.literal(33)]).default(100),
  align: z.enum(["left", "center"]).default("center"),
  /** Left out when empty, so an older page's stored document, and its fingerprint, are what they were. */
  caption: z.string().trim().max(PAGE_LIMITS.caption).optional(),
});
const buttonBlock = z.object({ type: z.literal("button"), id, label: z.string().trim().max(PAGE_LIMITS.label), href, align: z.enum(["left", "center", "right"]).default("left") });
/**
 * Top level only. A button and never a frame: Arctic's booking pages refuse framing. The address names the page and
 * this block, and the person is read from the published page. `userId` is the person here whose booking page it
 * opens.
 */
const bookingBlock = z.object({
  type: z.literal("booking"),
  id,
  label: z.string().trim().max(PAGE_LIMITS.label).default("Book a time"),
  userId: z.string().regex(/^(usr_[A-Za-z0-9]{8,40})?$/, "bad_person").default(""),
  align: z.enum(["left", "center", "right"]).default("left"),
});
const dividerBlock = z.object({ type: z.literal("divider"), id });
const spacerBlock = z.object({ type: z.literal("spacer"), id, size: z.enum(["small", "medium", "large"]).default("medium") });
/**
 * `testimonialId` names a customer's testimonial: a page with one that is not agreed does not go live, and a live
 * page hides it from the moment the customer withdraws.
 */
const quoteBlock = z.object({
  type: z.literal("quote"),
  id,
  content: pageInline,
  attribution: z.string().trim().max(PAGE_LIMITS.attribution).default(""),
  testimonialId: z.string().regex(/^tsm_[0-9A-Za-z]{16}$/, "bad_testimonial").optional(),
});

/**
 * Named by id and never copied: each is drawn only while it may be used now, so a withdrawal leaves every live page
 * from that moment. Nothing adds a testimonial to a live page but a person's publish.
 */
const testimonialsBlock = z.object({
  type: z.literal("testimonials"),
  id,
  heading: z.string().trim().max(PAGE_LIMITS.wallHeading).default(""),
  testimonialIds: z.array(z.string().regex(/^tsm_[0-9A-Za-z]{16}$/, "bad_testimonial")).max(PAGE_LIMITS.wallTestimonials, "too_many_testimonials").default([]),
  layout: z.enum(["grid", "list"]).default("grid"),
  showDetail: z.boolean().default(true),
});

const heroBlock = z.object({
  type: z.literal("hero"),
  id,
  heading: z.string().trim().max(PAGE_LIMITS.heroHeading),
  text: z.string().trim().max(PAGE_LIMITS.heroText).default(""),
  image: z.object({ src: imageSrc.default(""), alt: z.string().trim().max(PAGE_LIMITS.alt).default("") }).default({ src: "", alt: "" }),
  layout: z.enum(["beside", "below", "behind"]).default("beside"),
  band: z.enum(["accent", "tint", "plain"]).default("accent"),
  button: z.object({ label: z.string().trim().max(PAGE_LIMITS.label).default(""), href }).default({ label: "", href: "" }),
});

const formBlock = z.object({
  type: z.literal("form"),
  id,
  formId: z.string().regex(/^(frm_[0-9A-Za-z]{16})?$/, "bad_form"),
  showTitle: z.boolean().default(false),
  style: z.enum(["card", "plain"]).default("card"),
});

/** Its words, fields, newsletter box and delivery are the guide's, never copied here. Top level only. */
const guideBlock = z.object({
  type: z.literal("guide"),
  id,
  guideId: z.string().regex(/^(gde_[0-9A-Za-z]{16})?$/, "bad_guide"),
  style: z.enum(["card", "plain"]).default("card"),
  showCover: z.boolean().default(true),
});

const pampasBlock = z.object({
  type: z.literal("pampas_form"),
  id,
  /** The form's share link, `https://<Pampas>/f/<key>`, or "" while none is given. */
  url: z
    .string()
    .trim()
    .max(PAGE_LIMITS.href)
    .refine((u) => u === "" || /^https:\/\/[^\s"'<>]+\/f\/[A-Za-z0-9_-]{3,64}\/?$/.test(u), "bad_pampas"),
  title: z.string().trim().max(PAGE_LIMITS.frameTitle).default(""),
  height: z.union([z.literal(560), z.literal(720), z.literal(960)]).default(720),
});

const columnChild = z.discriminatedUnion("type", [headingBlock, textBlock, imageBlock, buttonBlock]);
const columnsBlock = z.object({
  type: z.literal("columns"),
  id,
  columns: z
    .array(z.object({ blocks: z.array(columnChild).max(PAGE_LIMITS.columnBlocks, "too_many_in_column") }))
    .min(2, "columns_count")
    .max(PAGE_LIMITS.columns, "columns_count"),
});

const slotChild = z.discriminatedUnion("type", [headingBlock, textBlock, imageBlock, buttonBlock, quoteBlock]);
const slot = z.array(slotChild).max(PAGE_LIMITS.personaliseSlotBlocks, "too_many_in_slot").default([]);

/**
 * Version 2, top level only. `yes` is what the chosen visitors see: everyone a remembering site has joined to a
 * contact (`known`), or those subscribed to one topic (`topic`); `no` is everyone else, every program and every
 * preview. The server chooses the slot, so the other slot's words never reach the visitor's browser.
 */
const personaliseBlock = z.object({
  type: z.literal("personalise"),
  id,
  for: z
    .discriminatedUnion("who", [z.object({ who: z.literal("known") }), z.object({ who: z.literal("topic"), topicId: z.string().regex(/^(top_[0-9A-Za-z_]{1,40})?$/, "bad_topic") })])
    .default({ who: "known" }),
  yes: slot,
  no: slot,
});

/** Version 2, top level only: the page's address's live menu. */
const menuBlock = z.object({ type: z.literal("menu"), id });

/** Version 2, top level only: the page's group's live pages. With no live translation it draws nothing. */
const languagesBlock = z.object({ type: z.literal("languages"), id });

const block = z.discriminatedUnion("type", [heroBlock, headingBlock, textBlock, imageBlock, buttonBlock, formBlock, guideBlock, columnsBlock, quoteBlock, testimonialsBlock, pampasBlock, bookingBlock, dividerBlock, spacerBlock, personaliseBlock, menuBlock, languagesBlock]);

/**
 * A blog post's document (`lib/blog/document.ts`) builds its own union from these, so a block reads the same wherever
 * it sits.
 */
export const pageBlockSchemas = {
  hero: heroBlock,
  heading: headingBlock,
  text: textBlock,
  image: imageBlock,
  button: buttonBlock,
  form: formBlock,
  guide: guideBlock,
  columns: columnsBlock,
  quote: quoteBlock,
  testimonials: testimonialsBlock,
  pampas_form: pampasBlock,
  booking: bookingBlock,
  divider: dividerBlock,
  spacer: spacerBlock,
  personalise: personaliseBlock,
  menu: menuBlock,
  languages: languagesBlock,
} as const;

export type HeroBlock = z.infer<typeof heroBlock>;
export type PageHeadingBlock = z.infer<typeof headingBlock>;
export type PageTextBlock = z.infer<typeof textBlock>;
export type PageImageBlock = z.infer<typeof imageBlock>;
export type PageButtonBlock = z.infer<typeof buttonBlock>;
export type FormBlock = z.infer<typeof formBlock>;
export type GuideBlock = z.infer<typeof guideBlock>;
export type PageColumnsBlock = z.infer<typeof columnsBlock>;
export type PageQuoteBlock = z.infer<typeof quoteBlock>;
export type TestimonialsBlock = z.infer<typeof testimonialsBlock>;
export type PampasBlock = z.infer<typeof pampasBlock>;
export type BookingBlock = z.infer<typeof bookingBlock>;
export type PageColumnChild = z.infer<typeof columnChild>;
export type PersonaliseBlock = z.infer<typeof personaliseBlock>;
export type PageSlotChild = z.infer<typeof slotChild>;
export type PageMenuBlock = z.infer<typeof menuBlock>;
export type PageBlock = z.infer<typeof block>;
export type PageBlockType = PageBlock["type"];
export type AnyPageBlock = PageBlock | PageColumnChild | PageSlotChild;
export type PageSlot = "yes" | "no";

const ownImage = z
  .string()
  .max(PAGE_LIMITS.href)
  .refine((s) => s === "" || OWN_IMAGE.test(s), "own_image")
  .default("");

const settings = z.object({
  title: z.string().trim().max(PAGE_LIMITS.title).default(""),
  description: z.string().trim().max(PAGE_LIMITS.description).default(""),
  image: ownImage,
  icon: ownImage,
  index: z.boolean().default(true),
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, "bad_language")
    .default("en"),
  width: z.enum(["standard", "wide"]).default("standard"),
  background: z.enum(BACKGROUND_IDS as [BackgroundId, ...BackgroundId[]]).default("white"),
  accent: z.enum(ACCENT_IDS as [AccentId, ...AccentId[]]).default("brand"),
  type: z.enum(["sans", "serif"]).default("sans"),
  header: z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), z.object({ show: z.boolean().default(true) })),
  footer: z.preprocess(
    (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}),
    z.object({
      words: z.string().trim().max(PAGE_LIMITS.footerWords).default(""),
      privacyUrl: z
        .string()
        .trim()
        .max(PAGE_LIMITS.href)
        .refine((u) => u === "" || (isSafeHref(u) && /^https:/i.test(u)), "privacy_link")
        .default(""),
      address: z.boolean().default(false),
    }),
  ),
});

/** The kinds version 2 brought, and the refusal's words for them: a new one joins both. */
export const VERSION_2_KINDS: ReadonlyArray<PageBlockType> = ["personalise", "menu", "languages"];
export const VERSION_2_NONE = "no personalised block, no menu and no languages row";

const documentSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)], { errorMap: () => ({ message: "bad_version" }) }),
    blocks: z.array(block).max(PAGE_LIMITS.blocks, "too_many_blocks"),
    settings: z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), settings),
  })
  .superRefine((doc, ctx) => {
    // A personalised block's slots count in the page's blocks.
    const counted = doc.blocks.reduce((n, b) => n + 1 + (b.type === "personalise" ? b.yes.length + b.no.length : 0), 0);
    if (counted > PAGE_LIMITS.blocks) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["blocks"], message: "too_many_blocks" });
    if (doc.version !== 1) return;
    for (const [i, b] of doc.blocks.entries()) if (VERSION_2_KINDS.includes(b.type)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["blocks", i, "type"], message: "needs_version_2" });
  });

/** The version a document needs: version 2 once it holds a kind version 2 brought, else the one it carries. */
export function versionFor<T extends { version: 1 | 2; blocks: ReadonlyArray<{ type: string }> }>(doc: T): T {
  return doc.version === 1 && doc.blocks.some((b) => (VERSION_2_KINDS as readonly string[]).includes(b.type)) ? { ...doc, version: PAGE_VERSION } : doc;
}

export { documentSchema as pageDocumentSchema };
export type PageSettings = z.infer<typeof settings>;
export type PageDocument = z.infer<typeof documentSchema>;

export const PAGE_BLOCK_KINDS: ReadonlyArray<{ type: PageBlockType; label: string; about: string }> = [
  { type: "hero", label: "Hero", about: "The top of the page: a coloured band, a big heading, a line, one action and a picture." },
  { type: "heading", label: "Heading", about: "A title for a part of the page, large or smaller." },
  { type: "text", label: "Text", about: "Paragraphs and lists, with bold, italic, underline and links." },
  { type: "image", label: "Image", about: "A picture you upload or link to, with alt text, an optional link and a width." },
  { type: "button", label: "Button", about: "One clear action: a label, and the page or the part of this page it opens." },
  { type: "form", label: "Sign-up form", about: "One of your subscribe forms, drawn in the page's look. Each sign-up becomes a contact." },
  { type: "guide", label: "Guide", about: "One of your guides: people give their address and get the file by email." },
  { type: "columns", label: "Columns", about: "Two or three columns of headings, text, pictures and buttons; they stack on a phone." },
  { type: "quote", label: "Quote", about: "Someone's words set apart, with who said them." },
  { type: "testimonials", label: "Testimonial wall", about: "Several customers' agreed words together, each with the name they chose." },
  { type: "pampas_form", label: "Pampas form", about: "A longer form from Pampas, such as an event registration, in a frame." },
  { type: "booking", label: "Book a time button", about: "A button that opens one person's booking page in Arctic. Meetings booked from it are counted for the page. Needs Arctic linked." },
  { type: "divider", label: "Divider", about: "A thin line between parts of the page." },
  { type: "spacer", label: "Spacer", about: "Room between blocks: small, medium or large." },
  { type: "personalise", label: "Personalised block", about: "One slot for visitors you remember and have joined, another for everyone else. The other slot never reaches their browser." },
  { type: "menu", label: "Menu", about: "Your site's menu: the pages and links you put in it on the Menu screen, once it is published." },
  { type: "languages", label: "Languages", about: "Links to this page in your other languages, once each translation is live, the one being read marked." },
];
export const PAGE_BLOCK_LABEL: Record<PageBlockType, string> = Object.fromEntries(PAGE_BLOCK_KINDS.map((k) => [k.type, k.label])) as Record<PageBlockType, string>;
export const PAGE_COLUMN_KINDS: ReadonlyArray<PageColumnChild["type"]> = ["heading", "text", "image", "button"];
export const PAGE_SLOT_KINDS: ReadonlyArray<PageSlotChild["type"]> = ["heading", "text", "image", "button", "quote"];
export const SLOT_WORDS: Readonly<Record<PageSlot, string>> = { yes: "the slot for visitors you know", no: "the slot for everyone else" };

export function newPageBlock(type: PageBlockType, newId: () => string = blockId): PageBlock {
  const id = newId();
  switch (type) {
    case "hero":
      return { type, id, heading: "", text: "", image: { src: "", alt: "" }, layout: "beside", band: "accent", button: { label: "", href: "" } };
    case "heading":
      return { type, id, align: "left", level: 1, content: [] };
    case "text":
      return { type, id, align: "left", content: emptyText() };
    case "image":
      return { type, id, src: "", alt: "", href: "", width: 100, align: "center" };
    case "button":
      return { type, id, label: "Find out more", href: "", align: "left" };
    case "form":
      return { type, id, formId: "", showTitle: false, style: "card" };
    case "guide":
      return { type, id, guideId: "", style: "card", showCover: true };
    case "columns":
      return {
        type,
        id,
        columns: [0, 1].map(() => ({ blocks: [newColumnChild("heading", newId), newColumnChild("text", newId)] })),
      };
    case "quote":
      return { type, id, content: [], attribution: "" };
    case "testimonials":
      return { type, id, heading: "What customers say", testimonialIds: [], layout: "grid", showDetail: true };
    case "pampas_form":
      return { type, id, url: "", title: "", height: 720 };
    case "booking":
      return { type, id, label: "Book a time", userId: "", align: "left" };
    case "divider":
      return { type, id };
    case "spacer":
      return { type, id, size: "medium" };
    case "personalise":
      return {
        type,
        id,
        for: { who: "known" },
        yes: [{ ...(newSlotChild("heading", newId) as PageHeadingBlock), content: [{ type: "text", text: "Welcome back" }] }, newSlotChild("text", newId)],
        no: [newSlotChild("heading", newId), newSlotChild("text", newId)],
      };
    case "menu":
    case "languages":
      return { type, id };
  }
}

export function newColumnChild(type: PageColumnChild["type"], newId: () => string = blockId): PageColumnChild {
  const made = newPageBlock(type, newId) as PageColumnChild;
  return made.type === "heading" ? { ...made, level: 2 } : made;
}

export function newSlotChild(type: PageSlotChild["type"], newId: () => string = blockId): PageSlotChild {
  const made = newPageBlock(type, newId) as PageSlotChild;
  return made.type === "heading" ? { ...made, level: 2 } : made;
}

export function clonePageBlock<T extends AnyPageBlock>(b: T, newId: () => string = blockId): T {
  const copy = structuredClone(b) as T;
  copy.id = newId();
  if (copy.type === "columns") for (const column of copy.columns) for (const child of column.blocks) child.id = newId();
  if (copy.type === "personalise") for (const child of [...copy.yes, ...copy.no]) child.id = newId();
  return copy;
}

export function blankPage(): PageDocument {
  return documentSchema.parse({ version: PAGE_VERSION, blocks: [] });
}

export function pageSettings(chosen: Partial<PageSettings> = {}): PageSettings {
  const base = blankPage().settings;
  return { ...base, ...chosen, header: { ...base.header, ...chosen.header }, footer: { ...base.footer, ...chosen.footer } };
}

/**
 * With the top-level block it sits in, its column (-1 at the top or in a slot) and its slot (a personalised block's,
 * else none).
 */
export function* everyPageBlock(doc: Pick<PageDocument, "blocks">): Generator<{ block: AnyPageBlock; top: PageBlock; index: number; column: number; slot?: PageSlot }> {
  for (const [index, top] of doc.blocks.entries()) {
    yield { block: top, top, index, column: -1 };
    if (top.type === "columns") for (const [column, c] of top.columns.entries()) for (const child of c.blocks) yield { block: child, top, index, column };
    if (top.type === "personalise") for (const slot of ["yes", "no"] as const) for (const child of top[slot]) yield { block: child, top, index, column: -1, slot };
  }
}

/**
 * What a tool composing a page reads is `no`, so private words are never mistaken for public ones. A block whose slot
 * is empty leaves nothing.
 */
export function withSlots<T extends Pick<PageDocument, "blocks">>(doc: T, choose: (b: PersonaliseBlock) => PageSlot): T {
  if (!doc.blocks.some((b) => b.type === "personalise")) return doc;
  return { ...doc, blocks: doc.blocks.flatMap((b): PageBlock[] => (b.type === "personalise" ? b[choose(b)] : [b])) };
}

export interface FormFacts {
  id: string;
  name: string;
  /** `growth` forms are drawn on a page; `pampas` ones are fed by Pampas and have no page of their own. */
  kind: "growth" | "pampas";
  archived: boolean;
  /** Topics it offers that are live. */
  liveTopics: number;
  confirm: boolean;
}

export interface GuideFacts {
  id: string;
  name: string;
  archived: boolean;
  /** Made by a tool while the hold was on, or sent back: it takes no requests until a person turns it on. */
  switchedOff: boolean;
  hasFile: boolean;
  /** `email`: a link by email only, so it takes no request while no email can go; `both`: a download at once too. */
  delivery: "email" | "both";
}

export interface PageFacts {
  forms: ReadonlyMap<string, FormFacts>;
  confirmationCanGo: boolean;
  pampasOrigin: string | null;
  /** The origin the page is served at: what Pampas must let frame its form. */
  pageOrigin: string;
  /** The page's own domain, when it has one and it does not point here yet: "go.example.com". */
  domainNotReady?: string | null;
  /** The guides its guide blocks offer. Left out (a caller that reads no guides), the checks that read them are too. */
  guides?: ReadonlyMap<string, GuideFacts>;
  /** The topics a personalised block may be for, by id: its name and whether it is archived. Left out, not checked. */
  topics?: ReadonlyMap<string, { name: string; archived: boolean }>;
  /** Whether the page's address has a live menu, for a menu block. Left out, not checked. */
  menuLive?: boolean;
  /** Whether a site that remembers holds the page's address, for a personalised block. Left out, not checked. */
  remembers?: boolean;
  /** `"wait"`: Arctic did not answer; absent: not asked, as in the editor. Left out, not checked. */
  booking?: { linked: boolean; people: ReadonlyMap<string, { name: string; page?: boolean | "wait" }> };
}

const ORDINAL = ["first", "second", "third"];

const kindWord = (t: unknown) => (typeof t === "string" && t in PAGE_BLOCK_LABEL ? PAGE_BLOCK_LABEL[t as PageBlockType].toLowerCase() : "block");

function placeOf(path: ReadonlyArray<string | number>, input: unknown): { words: string; blockId?: string } {
  if (path[0] !== "blocks" || typeof path[1] !== "number") return { words: path[0] === "settings" ? "The page's settings" : "The page" };
  const blocks = (input as { blocks?: unknown[] }).blocks ?? [];
  const top = blocks[path[1]] as { id?: unknown; type?: unknown; columns?: Array<{ blocks?: unknown[] }> } | undefined;
  const at = `block ${path[1] + 1}`;
  if (path[2] === "columns" && typeof path[3] === "number" && path[4] === "blocks" && typeof path[5] === "number") {
    const child = top?.columns?.[path[3]]?.blocks?.[path[5]] as { id?: unknown; type?: unknown } | undefined;
    return { words: `The ${kindWord(child?.type)} in the ${ORDINAL[path[3]] ?? "last"} column of ${at}`, blockId: typeof child?.id === "string" ? child.id : undefined };
  }
  if ((path[2] === "yes" || path[2] === "no") && typeof path[3] === "number") {
    const child = (top as Record<string, unknown> | undefined)?.[path[2]] as Array<{ id?: unknown; type?: unknown }> | undefined;
    const one = child?.[path[3]];
    return { words: `The ${kindWord(one?.type)} in ${SLOT_WORDS[path[2]]} of ${at}`, blockId: typeof one?.id === "string" ? one.id : undefined };
  }
  return { words: `The ${kindWord(top?.type)} (${at})`, blockId: typeof top?.id === "string" ? top.id : undefined };
}

const KNOWN = PAGE_BLOCK_KINDS.map((k) => k.type).join(", ");

function sentenceFor(issue: z.ZodIssue, input: unknown): Problem {
  const { words, blockId } = placeOf(issue.path, input);
  const last = issue.path[issue.path.length - 1];
  let sentence: string;
  if (issue.message === "bad_version") sentence = `This is not a page ${HEAD.name} can read: its version must be ${PAGE_VERSIONS.join(" or ")} (${PAGE_VERSION} is the newest).`;
  else if (issue.message === "needs_version_2") sentence = `${words} needs version ${PAGE_VERSION} of the page: a version 1 page holds ${VERSION_2_NONE}. Give the document version ${PAGE_VERSION}.`;
  else if (issue.message === "too_many_blocks") sentence = `A page holds at most ${PAGE_LIMITS.blocks} blocks, those in a personalised block's slots counted. Take some out, or make a second page.`;
  else if (issue.code === "invalid_union_discriminator" && last === "type" && issue.path.length === 3) sentence = `Block ${Number(issue.path[1]) + 1} is not a kind ${HEAD.name} knows. The kinds are: ${KNOWN}.`;
  else if (issue.code === "invalid_union_discriminator" && issue.path.includes("columns")) sentence = `${words} cannot go in a column: a column holds headings, text, images and buttons.`;
  else if (issue.code === "invalid_union_discriminator" && (issue.path[2] === "yes" || issue.path[2] === "no") && last === "type") sentence = `${words} cannot go in a personalised block: a slot holds headings, text, pictures, buttons and quotes.`;
  else if (issue.message === "too_many_in_slot") sentence = `${words} has a slot with more than ${PAGE_LIMITS.personaliseSlotBlocks} blocks. Take some out of it.`;
  else if (issue.message === "bad_topic") sentence = `${words} names a topic ${HEAD.name} cannot read: choose one of your topics.`;
  else if (issue.message === "columns_count") sentence = `${words} has ${issue.code === "too_big" ? "too many" : "too few"} columns: a columns block has two or three.`;
  else if (issue.message === "too_many_in_column") sentence = `${words} has a column with more than ${PAGE_LIMITS.columnBlocks} blocks. Move some out of it.`;
  else if (issue.message === "no_merge" || issue.message === "unknown_field" || issue.message === "no_fallback")
    sentence = `${words} has a merge field. A page is read by anyone, so it has nobody's details to fill one: write the words themselves.`;
  else if (issue.message === "outside_picture")
    sentence = `${words}: a picture on a page must be one in your pictures. Upload it there, then choose it: a picture from another site would let that site see every visitor.`;
  else if (issue.message === "own_image") sentence = `${words}: the link card picture and the tab's icon must be pictures from your image library.`;
  else if (issue.message === LINK_SENTENCE) sentence = `${words}: a link must start with https://, mailto: or tel:, or name a block on this page (#its-id). javascript:, data: and http: links are refused.`;
  else if (issue.message === "A link must start with https://, mailto: or tel:.") sentence = `${words}: a link in the words must start with https://, mailto: or tel:. javascript:, data: and http: links are refused.`;
  else if (issue.message === "privacy_link") sentence = "The link to your privacy notice must be an https address.";
  else if (issue.message === "bad_language") sentence = 'The page\'s language is a short code such as "en" or "en-GB".';
  else if (issue.message === "bad_form") sentence = `${words} names a form ${HEAD.name} cannot read: choose one from your forms.`;
  else if (issue.message === "bad_guide") sentence = `${words} names a guide ${HEAD.name} cannot read: choose one from your guides.`;
  else if (issue.message === "bad_person") sentence = `${words} names a person ${HEAD.name} cannot read: choose whose booking page it opens.`;
  else if (issue.message === "bad_pampas") sentence = `${words}: give the Pampas form's share link, such as https://forms.example.com/f/abc123.`;
  else if (issue.message === "too_many_testimonials") sentence = `${words} names more than ${PAGE_LIMITS.wallTestimonials} testimonials. Take some out.`;
  else if (issue.message === "bad_testimonial") sentence = `${words} names a testimonial ${HEAD.name} cannot read: choose one from your agreed testimonials.`;
  else if (issue.message === "bad_id") sentence = `${words} has an id ${HEAD.name} cannot use: 4 to 24 lower-case letters and digits.`;
  else if (issue.code === "too_big" && last === "caption") sentence = `${words} has a caption that is too long: at most ${issue.maximum} characters. Put the rest in a text block under it.`;
  else if (issue.code === "too_big") sentence = `${words} is too long${typeof last === "string" ? ` (${last})` : ""}: at most ${issue.maximum}.`;
  else sentence = `${words} is not written the way ${HEAD.name} reads it${issue.path.length ? ` (${issue.path.join(".")})` : ""}: ${issue.message}.`;
  return { sentence, level: "fix", path: issue.path, ...(blockId ? { blockId } : {}) };
}

function listDepth(nodes: ReadonlyArray<Paragraph | ListNode>, depth: number): number {
  let deepest = depth;
  for (const n of nodes) {
    if (n.type === "paragraph") continue;
    for (const item of n.content) deepest = Math.max(deepest, listDepth(item.content, depth + 1));
  }
  return deepest;
}

function* linksOf(b: AnyPageBlock): Generator<string> {
  const inline = function* (nodes: ReadonlyArray<InlineNode | PlainInline>) {
    for (const n of nodes) if (n.type === "text" && "marks" in n) for (const m of n.marks ?? []) if (m.type === "link") yield m.attrs.href;
  };
  const rich = function* (nodes: ReadonlyArray<Paragraph | ListNode>): Generator<string> {
    for (const n of nodes) {
      if (n.type === "paragraph") yield* inline(n.content ?? []);
      else for (const item of n.content) yield* rich(item.content);
    }
  };
  if (b.type === "text") yield* rich(b.content.content);
  else if (b.type === "quote") yield* inline(b.content);
  else if (b.type === "button" || b.type === "image") {
    if (b.href) yield b.href;
  } else if (b.type === "hero") {
    if (b.button.href) yield b.button.href;
  }
}

export const plainWords = (nodes: ReadonlyArray<InlineNode | PlainInline>): string =>
  nodes.map((n) => (n.type === "text" ? n.text : n.type === "hardBreak" ? " " : "")).join("").trim();

export interface QuotableWords {
  id: string;
  words: string;
  by: string;
  name?: string;
  detail?: string;
  featured?: boolean;
}

/**
 * The page goes by the id: it does not go live unless the testimonial is agreed, and a live page hides it once it is
 * withdrawn.
 */
export const quoteFieldsOf = (t: QuotableWords): Pick<PageQuoteBlock, "content" | "attribution" | "testimonialId"> => ({
  content: [{ type: "text", text: t.words }],
  attribution: t.by,
  testimonialId: t.id,
});

export function pageTexts(doc: PageDocument): string[] {
  const rich = (nodes: ReadonlyArray<Paragraph | ListNode>): string =>
    nodes.map((n) => (n.type === "paragraph" ? plainWords(n.content ?? []) : n.content.map((item) => rich(item.content)).join("\n"))).join("\n");
  const of = (b: AnyPageBlock): string[] => {
    switch (b.type) {
      case "text":
        return [rich(b.content.content)];
      case "heading":
        return [plainWords(b.content)];
      case "quote":
        return [plainWords(b.content), b.attribution];
      case "button":
        return [b.label];
      case "image":
        return [b.alt, b.caption ?? ""];
      case "hero":
        return [b.heading, b.text, b.button.label, b.image.alt];
      case "columns":
        return b.columns.flatMap((c) => c.blocks.flatMap(of));
      // Both slots: a words check reads what any visitor may be sent.
      case "personalise":
        return [...b.yes, ...b.no].flatMap(of);
      default:
        return [];
    }
  };
  return [doc.settings.title, doc.settings.description, ...doc.blocks.flatMap(of)].filter((t) => t.trim() !== "");
}

export interface PageCheckOptions {
  facts?: PageFacts;
}

/**
 * `document` is null when it cannot be read at all. Otherwise each problem is `fix` (it cannot go live until it is
 * put right; a draft still saves) or `advice` (shown, never refused).
 */
export function checkPage(input: unknown, opts: PageCheckOptions = {}): { document: PageDocument | null; problems: Problem[] } {
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(input) ?? "").length;
  } catch {
    return { document: null, problems: [{ sentence: `This is not a page ${HEAD.name} can read.`, level: "fix" }] };
  }
  if (bytes > PAGE_LIMITS.bytes) {
    return {
      document: null,
      problems: [{ sentence: `This page is too large to keep: ${Math.round(bytes / 1000)} KB, and the most is ${PAGE_LIMITS.bytes / 1000} KB. Shorten it, or make a second page.`, level: "fix" }],
    };
  }
  const parsed = documentSchema.safeParse(input);
  if (!parsed.success) {
    const seen = new Set<string>();
    const problems = parsed.error.issues.map((i) => sentenceFor(i, input)).filter((p) => !seen.has(p.sentence) && seen.add(p.sentence));
    return { document: null, problems };
  }
  const document = parsed.data;
  return { document, problems: problemsOf(document, opts.facts) };
}

export interface BlockProblems {
  fix: Problem[];
  advice: Problem[];
  headings: number;
  forms: number;
  guides: number;
}

/** The document's own checks (a page's settings, a post's head) are its caller's. */
export function blockProblems(blocks: PageDocument["blocks"], facts?: PageFacts): BlockProblems {
  const fix: Problem[] = [];
  const advice: Problem[] = [];
  const ids = new Set<string>();
  const all = new Set<string>();
  const document = { blocks };
  for (const { block: b } of everyPageBlock(document)) all.add(b.id);
  let headings = 0;
  let forms = 0;
  let guides = 0;
  for (const { block: b, top, index, column, slot } of everyPageBlock(document)) {
    const name =
      column >= 0 && top !== b
        ? `The ${kindWord(b.type)} in the ${ORDINAL[column] ?? "last"} column of block ${index + 1}`
        : slot
          ? `The ${kindWord(b.type)} in ${SLOT_WORDS[slot]} of block ${index + 1}`
          : `The ${kindWord(b.type)} (block ${index + 1})`;
    const at = (words: string, level: Problem["level"] = "fix"): void => void (level === "fix" ? fix : advice).push({ sentence: words, level, blockId: b.id });
    if (ids.has(b.id)) at(`${name} shares its id with another block. Give each block its own.`);
    ids.add(b.id);
    for (const link of linksOf(b)) if (link.startsWith("#") && !all.has(link.slice(1))) at(`${name} links to a block that is not on this page (${link}). Choose another block, or an address.`);
    switch (b.type) {
      case "hero":
        headings += 1;
        if (!b.heading) at(`${name} needs a heading: it is the first thing a visitor reads.`);
        if (b.image.src && !b.image.alt) at(`${name}'s picture needs alt text: say what it shows, for visitors who never see it.`);
        if (b.button.label && !b.button.href) at(`${name}'s button is left out until it has somewhere to go.`, "advice");
        if (!b.button.label && b.button.href) at(`${name}'s button is left out until it has a label.`, "advice");
        break;
      case "heading":
        if (b.content.length) headings += 1;
        break;
      case "image":
        if (!b.src) at(`${name} has no picture yet, so it is left out of the page. Upload one or choose one from your images.`, "advice");
        else if (!b.alt) at(`${name} needs alt text: say what the picture shows, for visitors who never see it.`);
        break;
      case "button":
        if (!b.label || !b.href) at(`${name} is left out of the page until it has ${!b.label && !b.href ? "a label and a link" : !b.label ? "a label" : "somewhere to go"}.`, "advice");
        break;
      case "text":
        if (listDepth(b.content.content, 0) > LIMITS.listDepth) at(`${name} has a list more than ${LIMITS.listDepth} deep. Bring the inner items out a level.`);
        if (JSON.stringify(b.content).length > PAGE_LIMITS.words * 4) at(`${name} is too long for one block. Split it in two.`);
        break;
      case "form": {
        forms += 1;
        if (!b.formId) {
          at(`${name} has no form chosen yet. Choose one of your sign-up forms, or make one.`);
          break;
        }
        const form = facts?.forms.get(b.formId);
        if (!facts) break;
        if (!form) at(`${name} names a form that does not exist any more. Choose another.`);
        else if (form.kind === "pampas") at(`${name} names "${form.name}", which Pampas fills: it has no form of its own to show. Choose another, or use a Pampas form block.`);
        else if (form.archived) at(`${name} shows "${form.name}", which is archived: nobody could sign up. Choose a live form.`);
        else if (form.liveTopics === 0) at(`${name} shows "${form.name}", whose topics are all archived: nobody could sign up. Give the form a live topic.`);
        else if (form.confirm && !facts.confirmationCanGo) at(`${name} shows "${form.name}", which confirms by email, and no confirmation email can go from this server now (no mail service, or no sender): the form would say it is closed.`);
        break;
      }
      case "testimonials":
        if (new Set(b.testimonialIds).size !== b.testimonialIds.length) at(`${name} names one testimonial twice. Take out the repeat.`);
        if (b.testimonialIds.length === 0) at(`${name} has no testimonials chosen yet, so it is left out of the page.`, "advice");
        break;
      case "guide": {
        guides += 1;
        if (!b.guideId) {
          at(`${name} has no guide chosen yet. Choose one of your guides, or make one.`);
          break;
        }
        if (!facts?.guides) break;
        const guide = facts.guides.get(b.guideId);
        if (!guide) at(`${name} offers a guide that does not exist any more. Choose another.`);
        else if (guide.archived) at(`${name} offers "${guide.name}", which is archived: nobody could ask for it. Choose a live guide.`);
        else if (guide.switchedOff) at(`${name} offers "${guide.name}", which is switched off: it takes no requests until a person turns it on, on its page.`);
        else if (!guide.hasFile) at(`${name} offers "${guide.name}", which has no file yet: upload it on the guide's page.`);
        else if (guide.delivery === "email" && !facts.confirmationCanGo) at(`${name} offers "${guide.name}", which goes by email, and no email can go from this server now (no mail service, or no sender): the guide would say it is not available.`);
        break;
      }
      case "pampas_form":
        if (!b.url) {
          at(`${name} has no Pampas form yet. Give its share link.`);
          break;
        }
        if (!b.title) at(`${name} needs a title: what the form is, for a visitor who uses a screen reader.`);
        if (facts) {
          if (!facts.pampasOrigin) at(`${name} needs Pampas on this server, and it is not set up.`);
          else if (new URL(b.url).origin !== facts.pampasOrigin) at(`${name} is not a form on this server's Pampas (${new URL(facts.pampasOrigin).host}).`);
          else at(`${name}: in Pampas, add ${facts.pageOrigin} to the form's sites, or the form will not show on this page.`, "advice");
        }
        break;
      case "booking": {
        if (!b.label) at(`${name} needs a label: the words on its button.`);
        if (facts?.booking && !facts.booking.linked) {
          at(`${name} needs Arctic, and Arctic is not linked here. Take the block out, or have an Owner link Arctic in Foxden Admin, under Server, Products.`);
          break;
        }
        if (!b.userId) {
          at(`${name} has nobody chosen yet. Choose whose booking page it opens.`);
          break;
        }
        const person = facts?.booking?.people.get(b.userId);
        if (facts?.booking && !person) at(`${name} names a person who is no longer here. Choose whose booking page it opens.`);
        else if (person?.page === false) at(`${name}: ${person.name} has no booking page in Arctic yet. They make one in Arctic, or choose another person here.`);
        else if (person?.page === "wait") at(`${name}: Arctic could not be asked whether ${person.name} has a booking page just now. The button will work once Arctic answers.`, "advice");
        break;
      }
      case "personalise": {
        if (b.for.who === "topic") {
          const topic = b.for.topicId ? facts?.topics?.get(b.for.topicId) : undefined;
          if (!b.for.topicId) at(`${name} is for the people on a topic, and no topic is chosen yet. Choose one, or make it for anyone you remember.`);
          else if (facts?.topics && !topic) at(`${name} is for a topic that does not exist any more: everyone sees the slot for everyone else. Choose another.`, "advice");
          else if (topic?.archived) at(`${name} is for "${topic.name}", which is archived: everyone sees the slot for everyone else. Choose a live topic.`, "advice");
        }
        if (!b.yes.length) at(`${name} has nothing in ${SLOT_WORDS.yes}: the visitors you know see nothing here.`, "advice");
        if (!b.no.length) at(`${name} has nothing in ${SLOT_WORDS.no}: new visitors, and everyone it is not for, see nothing here.`, "advice");
        if (facts?.remembers === false) at(`${name}: no site that remembers visitors holds this page's address, so every visitor sees ${SLOT_WORDS.no}. Set one up in Settings, Websites.`, "advice");
        break;
      }
      case "menu":
        if (facts?.menuLive === false) at(`${name}: this address has no published menu yet, so it draws nothing. Build the menu on the Menu screen and publish it.`, "advice");
        break;
      default:
        break;
    }
  }
  return { fix, advice, headings, forms, guides };
}

export function problemsOf(document: PageDocument, facts?: PageFacts): Problem[] {
  const { fix, advice, headings, forms, guides } = blockProblems(document.blocks, facts);
  const s = document.settings;
  if (!s.title) advice.push({ sentence: "The page has no title of its own: the browser tab and search results show its name. Add one in Page settings.", level: "advice" });
  if (!s.description) advice.push({ sentence: "The page has no description: search results and shared links show a line from it. Add one in Page settings.", level: "advice" });
  if (!s.image) advice.push({ sentence: "The page has no link card picture: where it is shared, it shows without one. Choose one in Page settings.", level: "advice" });
  if (headings === 0 && document.blocks.length > 0) advice.push({ sentence: "The page has no heading: search engines and screen readers read the first heading to know what it is. Add a hero or a heading.", level: "advice" });
  if (forms > 0 && !s.footer.privacyUrl) advice.push({ sentence: "The page takes sign-ups and links to no privacy notice. Add the link to yours in Page settings, Footer.", level: "advice" });
  else if (guides > 0 && !s.footer.privacyUrl) advice.push({ sentence: "The page asks for email addresses for a guide and links to no privacy notice. Add the link to yours in Page settings, Footer.", level: "advice" });
  if (facts?.domainNotReady) advice.push({ sentence: `${facts.domainNotReady} does not point at this server yet. Nobody can open the page there until it does.`, level: "advice" });
  return [...fix, ...advice];
}

/** The first thing that stops a page going live, as a sentence, or null. */
export function firstFix(problems: readonly Problem[]): string | null {
  return problems.find((p) => p.level === "fix")?.sentence ?? null;
}
