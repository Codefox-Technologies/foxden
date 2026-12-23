import { blockId, type InlineNode, type PlainInline, type RichText } from "@/lib/design/document";
import { PAGE_VERSION, pageSettings, type PageBlock, type PageColumnChild, type PageDocument, type PageSettings } from "./document";

/**
 * The words claim nothing: every fact is the person's to write, in square brackets of 40 characters or fewer, so the
 * placeholder check stops a starter going live as it is. Each call makes fresh block ids (`newId`), and a button that
 * leads to the page's form names the form block's own id.
 */

export type PageStarterId = "signup" | "event" | "webinar" | "product" | "offer" | "announcement" | "guide" | "thank_you" | "links" | "blank";

export interface StarterGuide {
  id: string;
  title: string;
  cover: string;
}

export interface StarterInput {
  formId: string;
  guide?: StarterGuide | null;
  newId?: () => string;
}

const t = (text: string): InlineNode => ({ type: "text", text });
const h = (text: string): PlainInline => ({ type: "text", text });
const b = (text: string): InlineNode => ({ type: "text", text, marks: [{ type: "bold" }] });
const p = (...content: InlineNode[]) => ({ type: "paragraph" as const, content });
const doc = (...content: RichText["content"]): RichText => ({ type: "doc", content });
const bullets = (...items: string[]) => ({ type: "bulletList" as const, content: items.map((item) => ({ type: "listItem" as const, content: [p(t(item))] })) });

const numbered = (...items: string[]) => ({ type: "orderedList" as const, attrs: { start: 1 }, content: items.map((item) => ({ type: "listItem" as const, content: [p(t(item))] })) });
const wall = (id: string, heading = "What customers say"): PageBlock => ({ type: "testimonials", id, heading, testimonialIds: [], layout: "grid", showDetail: true });

function page(blocks: PageBlock[], settings: Partial<PageSettings>): PageDocument {
  return { version: PAGE_VERSION, blocks, settings: pageSettings(settings) };
}

export const PAGE_STARTERS: ReadonlyArray<{ id: PageStarterId; name: string; description: string; document: (input: StarterInput) => PageDocument }> = [
  {
    id: "signup",
    name: "Sign-up page",
    description: "A page that asks people to subscribe: what they get, how often, and the form.",
    document: ({ formId, newId = blockId }) => {
      const form = newId();
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "[What your emails bring], in your inbox",
            text: "[How often they come, and the one thing a reader gets from each. Keep it to a sentence or two.]",
            image: { src: "", alt: "" },
            layout: "beside",
            band: "tint",
            button: { label: "Sign up", href: `#${form}` },
          },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("What you get")] },
          { type: "text", id: newId(), align: "left", content: doc(bullets("[The first thing readers get]", "[The second]", "[How often it comes, and that it is free]")) },
          { type: "form", id: form, formId, showTitle: false, style: "card" },
          { type: "quote", id: newId(), content: [t("[A reader's words on why they read it.]")], attribution: "[Their name, their company]" },
        ],
        { title: "", description: "" },
      );
    },
  },
  {
    id: "event",
    name: "Event",
    description: "An open day, a launch or a talk: when and where, what is on, and a form to save a place.",
    document: ({ formId, newId = blockId }) => {
      const form = newId();
      const highlight = (n: string): PageColumnChild[] => [
        { type: "image", id: newId(), src: "", alt: "", href: "", width: 100, align: "center" },
        { type: "heading", id: newId(), align: "left", level: 2, content: [h(`[${n} highlight]`)] },
        { type: "text", id: newId(), align: "left", content: doc(p(t("[A sentence on what people will see or do.]"))) },
      ];
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "Join us at [the event]",
            text: "[Day and date] at [the place], [start] to [end]. [One sentence on why it is worth the trip.]",
            image: { src: "", alt: "" },
            layout: "beside",
            band: "accent",
            button: { label: "Save your place", href: `#${form}` },
          },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("What is on")] },
          { type: "text", id: newId(), align: "left", content: doc(bullets("[The first thing people will see or do]", "[The second]", "[The third, and anything free on the day]")) },
          { type: "columns", id: newId(), columns: [{ blocks: highlight("First") }, { blocks: highlight("Second") }, { blocks: highlight("Third") }] },
          { type: "quote", id: newId(), content: [t("[Words from someone who came last time.]")], attribution: "[Their name, their company]" },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("Save your place")] },
          { type: "form", id: form, formId, showTitle: false, style: "card" },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("Getting there")] },
          { type: "text", id: newId(), align: "left", content: doc(p(b("[The address]")), p(t("[Where to park, the nearest station, and who to call on the day.]"))) },
        ],
        {},
      );
    },
  },
  {
    id: "webinar",
    name: "Webinar",
    description: "An online talk: when, who speaks, what people learn, and a form to register.",
    document: ({ formId, newId = blockId }) => {
      const form = newId();
      const speaker = (): PageColumnChild[] => [
        { type: "image", id: newId(), src: "", alt: "", href: "", width: 100, align: "center" },
        { type: "heading", id: newId(), align: "left", level: 2, content: [h("[Speaker's name]")] },
        { type: "text", id: newId(), align: "left", content: doc(p(t("[Their role]"))) },
      ];
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "Live online: [the talk's title]",
            text: "[Day, date] at [time and time zone]. [Length.]",
            image: { src: "", alt: "" },
            layout: "beside",
            band: "accent",
            button: { label: "Save your seat", href: `#${form}` },
          },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("What you will learn")] },
          { type: "text", id: newId(), align: "left", content: doc(bullets("[The first thing people learn]", "[The second]", "[The third]")) },
          { type: "columns", id: newId(), columns: [{ blocks: speaker() }, { blocks: speaker() }] },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("Save your seat")] },
          { type: "form", id: form, formId, showTitle: false, style: "card" },
          { type: "text", id: newId(), align: "left", content: doc(p(t("[How people join, and if it is recorded]"))) },
        ],
        {},
      );
    },
  },
  {
    id: "product",
    name: "Product",
    description: "One product or service: what it does, who it is for, customers' words, and the next step.",
    document: ({ formId, newId = blockId }) => {
      const form = newId();
      const benefit = (): PageColumnChild[] => [
        { type: "image", id: newId(), src: "", alt: "", href: "", width: 100, align: "center" },
        { type: "heading", id: newId(), align: "left", level: 2, content: [h("[A benefit]")] },
        { type: "text", id: newId(), align: "left", content: doc(p(t("[What it means]"))) },
      ];
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "[What it does, in one line]",
            text: "[Who it is for]",
            image: { src: "", alt: "" },
            layout: "beside",
            band: "tint",
            button: { label: "[The next step]", href: `#${form}` },
          },
          { type: "columns", id: newId(), columns: [{ blocks: benefit() }, { blocks: benefit() }, { blocks: benefit() }] },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("How it works")] },
          { type: "text", id: newId(), align: "left", content: doc(numbered("[The first step]", "[The second step]", "[The third step]")) },
          wall(newId()),
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("[The next step]")] },
          { type: "form", id: form, formId, showTitle: false, style: "plain" },
        ],
        {},
      );
    },
  },
  {
    id: "offer",
    name: "Offer",
    description: "A limited offer: what it is, until when, the terms, and how to claim it.",
    document: ({ formId, newId = blockId }) => {
      const form = newId();
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "[The offer, in one line]",
            text: "[Who it is for], until [the end date]",
            image: { src: "", alt: "" },
            layout: "beside",
            band: "accent",
            button: { label: "Claim it", href: `#${form}` },
          },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("What you get")] },
          { type: "text", id: newId(), align: "left", content: doc(bullets("[The first thing people get]", "[The second]", "[The third]")) },
          wall(newId()),
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("Claim it")] },
          { type: "form", id: form, formId, showTitle: false, style: "card" },
          { type: "text", id: newId(), align: "left", content: doc(p(t("[The terms of the offer]"))) },
        ],
        {},
      );
    },
  },
  {
    id: "announcement",
    name: "Announcement",
    description: "News worth a page of its own: what is new, what it means for the reader, and what to do next.",
    document: ({ formId, newId = blockId }) =>
      page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "[The news, in one line]",
            text: "[Who it is for, and what changes for them.]",
            image: { src: "", alt: "" },
            layout: "below",
            band: "plain",
            button: { label: "", href: "" },
          },
          { type: "image", id: newId(), src: "", alt: "", href: "", width: 100, align: "center" },
          {
            type: "text",
            id: newId(),
            align: "left",
            content: doc(p(t("[What is new, in two or three sentences.]")), p(t("[What it means for the reader: what they can do now that they could not before.]"))),
          },
          { type: "button", id: newId(), label: "[What to do next]", href: "", align: "left" },
          { type: "divider", id: newId() },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("Hear about the next one first")] },
          { type: "form", id: newId(), formId, showTitle: false, style: "plain" },
        ],
        {},
      ),
  },
  {
    id: "guide",
    name: "Guide download page",
    description: "A page for one of your guides: its title and cover, what is in it, and the box to ask for it.",
    document: ({ guide, newId = blockId }) => {
      const block = newId();
      return page(
        [
          {
            type: "hero",
            id: newId(),
            heading: guide?.title || "[The guide's title]",
            text: "[Who it is for, and the one thing a reader gets from it.]",
            image: guide?.cover ? { src: guide.cover, alt: `The cover of ${guide.title}` } : { src: "", alt: "" },
            layout: "beside",
            band: "tint",
            button: { label: "Get the guide", href: `#${block}` },
          },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("What is in it")] },
          { type: "text", id: newId(), align: "left", content: doc(bullets("[The first thing a reader learns]", "[The second]", "[The third, and who it helps most]")) },
          { type: "guide", id: block, guideId: guide?.id ?? "", style: "card", showCover: !guide?.cover },
          // Empty, so the live page leaves it out until it names some.
          wall(newId(), "What readers say"),
        ],
        { title: "", description: "" },
      );
    },
  },
  {
    id: "thank_you",
    name: "Thank you",
    description: "Where people land after signing up or registering: what happens next, and something to read meanwhile.",
    document: ({ newId = blockId }) =>
      page(
        [
          {
            type: "hero",
            id: newId(),
            heading: "Thank you, [you are on the list]",
            text: "[What happens next, and when]",
            image: { src: "", alt: "" },
            layout: "below",
            band: "plain",
            button: { label: "", href: "" },
          },
          { type: "text", id: newId(), align: "left", content: doc(p(t("[One useful thing to read meanwhile]"))) },
          { type: "button", id: newId(), label: "[Read it]", href: "", align: "left" },
          { type: "divider", id: newId() },
          { type: "heading", id: newId(), align: "left", level: 2, content: [h("[Something else they may like]")] },
          { type: "text", id: newId(), align: "left", content: doc(p(t("[One line on it]"))) },
        ],
        {},
      ),
  },
  {
    id: "links",
    name: "Links",
    description: "One page with your most useful links, for a profile on a social network.",
    document: ({ formId, newId = blockId }) =>
      page(
        [
          { type: "heading", id: newId(), align: "center", level: 1, content: [h("[Your company]")] },
          { type: "text", id: newId(), align: "center", content: doc(p(t("[One line on what you do]"))) },
          ...["first", "second", "third", "fourth", "fifth"].map((n): PageBlock => ({ type: "button", id: newId(), label: `[The ${n} link]`, href: "", align: "center" })),
          { type: "divider", id: newId() },
          { type: "heading", id: newId(), align: "center", level: 2, content: [h("Hear from us")] },
          { type: "form", id: newId(), formId, showTitle: false, style: "plain" },
        ],
        {},
      ),
  },
  {
    id: "blank",
    name: "Blank",
    description: "An empty page, to build from the blocks.",
    document: () => page([], {}),
  },
];

export const starterOf = (id: string) => PAGE_STARTERS.find((s) => s.id === id) ?? null;
