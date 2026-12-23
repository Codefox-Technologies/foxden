import { blankDocument, DOCUMENT_VERSION, type Block, type EmailDocument, type InlineNode, type PlainInline, type RichText, type UnplacedBlock } from "./document";

/**
 * Every fact is the person's to write, in square brackets short enough for the placeholder check to name, so a send
 * stops until each is filled.
 */

export type StarterId = "newsletter" | "announcement" | "letter" | "invitation" | "welcome" | "digest" | "offer" | "event_follow_up" | "article";

const t = (text: string): InlineNode => ({ type: "text", text });
const h = (text: string): PlainInline => ({ type: "text", text });
const b = (text: string): InlineNode => ({ type: "text", text, marks: [{ type: "bold" }] });
const name = (fallback = "there"): InlineNode => ({ type: "mergeField", attrs: { field: "first_name", fallback } });
const p = (...content: InlineNode[]) => ({ type: "paragraph" as const, content });
const doc = (...content: RichText["content"]): RichText => ({ type: "doc", content });
const bullets = (...items: string[]) => ({
  type: "bulletList" as const,
  content: items.map((item) => ({ type: "listItem" as const, content: [p(t(item))] })),
});

function blocks(prefix: string, list: UnplacedBlock[]): Block[] {
  return list.map((block, i) => ({ ...block, id: `${prefix}${String(i + 1).padStart(2, "0")}` }) as Block);
}

function document(blocksList: Block[], settings: Partial<EmailDocument["settings"]>): EmailDocument {
  const base = blankDocument();
  return { version: DOCUMENT_VERSION, blocks: blocksList, settings: { ...base.settings, ...settings, footer: { ...base.settings.footer, ...settings.footer } } };
}

export const STARTERS: ReadonlyArray<{ id: StarterId; name: string; description: string; document: () => EmailDocument }> = [
  {
    id: "newsletter",
    name: "Monthly newsletter",
    description: "A month's news: a lead story with a picture, two stories side by side, and a closing line.",
    document: () =>
      document(
        blocks("news", [
          { type: "heading", align: "left", level: 1, content: [h("[Month] at [your company]")] },
          { type: "text", align: "left", content: doc(p(t("Hello "), name(), t(",")), p(t("[One or two sentences on what this issue covers, so a reader knows at once whether to read on.]"))) },
          { type: "image", src: "", alt: "", href: "", width: 100, align: "center" },
          { type: "heading", align: "left", level: 2, content: [h("[The lead story's title]")] },
          {
            type: "text",
            align: "left",
            content: doc(p(t("[What happened, who it matters to, and what changes for the reader. Three or four sentences are enough; the link below carries the rest.]"))),
          },
          { type: "button", label: "Read the whole story", href: "", align: "left" },
          { type: "divider" },
          {
            type: "columns",
            columns: [
              {
                blocks: [
                  { type: "image", id: "newsc1img", src: "", alt: "", href: "", width: 100, align: "center" },
                  { type: "text", id: "newsc1txt", align: "left", content: doc(p(b("[Second story]")), p(t("[Two sentences on it, and where to read more.]"))) },
                ],
              },
              {
                blocks: [
                  { type: "image", id: "newsc2img", src: "", alt: "", href: "", width: 100, align: "center" },
                  { type: "text", id: "newsc2txt", align: "left", content: doc(p(b("[Third story]")), p(t("[Two sentences on it, and where to read more.]"))) },
                ],
              },
            ],
          },
          { type: "divider" },
          { type: "text", align: "left", content: doc(p(t("[A line to close: what is coming next month, or a question you would like answered. Replies come straight to us.]")), p(t("[Your name], [your company]"))) },
        ]),
        { preheader: "[The one line an inbox shows beside the subject]", footer: { why: "You are getting this because you subscribed to our monthly newsletter.", unsubscribe: "Unsubscribe" } },
      ),
  },
  {
    id: "announcement",
    name: "Announcement",
    description: "One piece of news, said plainly, with one thing to do about it.",
    document: () =>
      document(
        blocks("annc", [
          { type: "heading", align: "left", level: 1, content: [h("[What is new, in one line]")] },
          { type: "text", align: "left", content: doc(p(t("Hello "), name(), t(",")), p(t("[What has changed and from when. Say who it is for, and what it means for them.]"))) },
          { type: "text", align: "left", content: doc(p(b("What this means for you")), bullets("[The first thing that changes for the reader]", "[The second]", "[What stays as it was]")) },
          { type: "button", label: "See what is new", href: "", align: "left" },
          { type: "text", align: "left", content: doc(p(t("[Who to ask with a question, and how. Replies to this email reach us.]"))) },
        ]),
        { preheader: "[The news in a few words]" },
      ),
  },
  {
    id: "letter",
    name: "Plain letter",
    description: "Words alone, as a person writes them: no pictures, no buttons.",
    document: () =>
      document(
        blocks("letr", [
          {
            type: "text",
            align: "left",
            content: doc(
              p(t("Hello "), name(), t(",")),
              p(t("[Why you are writing, in a sentence.]")),
              p(t("[What you want the reader to know. Keep each paragraph to one thought.]")),
              p(t("[What, if anything, you would like them to do, and by when.]")),
              p(t("Thank you for reading,")),
              p(t("[Your name]"), { type: "hardBreak" }, t("[Your role], [your company]")),
            ),
          },
        ]),
        { preheader: "", background: "white" },
      ),
  },
  {
    id: "invitation",
    name: "Event invitation",
    description: "An invitation with when and where, what to expect, and a button to say yes.",
    document: () =>
      document(
        blocks("invt", [
          { type: "image", src: "", alt: "", href: "", width: 100, align: "center" },
          { type: "heading", align: "center", level: 1, content: [h("You are invited: [the event's name]")] },
          { type: "text", align: "center", content: doc(p(b("[Day, date and time]")), p(t("[Place, with the address or the link to join]"))) },
          { type: "button", label: "Save your place", href: "", align: "center" },
          { type: "divider" },
          { type: "heading", align: "left", level: 2, content: [h("What to expect")] },
          { type: "text", align: "left", content: doc(bullets("[What happens first]", "[Who is speaking, or what is on show]", "[How long it lasts, and what comes after]")) },
          { type: "text", align: "left", content: doc(p(t("[Anything to bring or know before you come. Replies to this email reach the team running it.]"))) },
        ]),
        { preheader: "[The event, the date and the place]" },
      ),
  },
  {
    id: "welcome",
    name: "Welcome",
    description: "A first hello: what they signed up for, what to expect and how often, and where most people start.",
    document: () =>
      document(
        blocks("welc", [
          { type: "heading", align: "left", level: 1, content: [h("Welcome to [your company]")] },
          { type: "text", align: "left", content: doc(p(t("Hello "), name(), t(",")), p(t("Thank you for signing up for [what they signed up for]."))) },
          { type: "text", align: "left", content: doc(p(b("What to expect")), bullets("[What you will send them]", "[How often, such as once a month]", "[What they will never get from you]")) },
          { type: "text", align: "left", content: doc(p(t("[The first thing most people look at]"))) },
          { type: "button", label: "Start here", href: "", align: "left" },
          { type: "text", align: "left", content: doc(p(t("Questions? Reply to this email, or write to [who to write to].")), p(t("[Your name], [your company]"))) },
        ]),
        { preheader: "[What they will get, in a few words]" },
      ),
  },
  {
    id: "digest",
    name: "Digest",
    description: "A title, a line to open, and the place its items go: each with a title, a few lines and a link.",
    document: () =>
      document(
        blocks("dgst", [
          { type: "heading", align: "left", level: 1, content: [h("[Your digest's title]")] },
          { type: "text", align: "left", content: doc(p(t("[A line on what is in this one]"))) },
          { type: "text", align: "left", content: doc(p(t("[Items]"))) },
          { type: "divider" },
          { type: "text", align: "left", content: doc(p(t("[A closing line or a question]")), p(t("[Your name], [your company]"))) },
        ]),
        { preheader: "[What this issue holds, in a few words]" },
      ),
  },
  {
    id: "offer",
    name: "Offer",
    description: "One offer in a line: who it is for, what it costs or saves, until when, its conditions, and one button.",
    document: () =>
      document(
        blocks("offr", [
          { type: "heading", align: "left", level: 1, content: [h("[The offer, in one line]")] },
          { type: "text", align: "left", content: doc(p(t("Hello "), name(), t(",")), p(t("[Why you are making this offer now]"))) },
          { type: "text", align: "left", content: doc(bullets("Who it is for: [who can have it]", "What it costs or saves: [the price or saving]", "Until: [the last day]")) },
          { type: "text", align: "left", content: doc(p(b("The conditions")), p(t("[The conditions, in plain words]"))) },
          { type: "button", label: "Take up the offer", href: "", align: "left" },
          { type: "text", align: "left", content: doc(p(t("Questions? Reply to this email and we will answer.")), p(t("[Your name], [your company]"))) },
        ]),
        { preheader: "[The offer and its last day]", footer: { why: "You are getting this because you asked to hear about our offers.", unsubscribe: "Unsubscribe" } },
      ),
  },
  {
    id: "event_follow_up",
    name: "Event follow-up",
    description: "After an event: thank you for coming, three things that were said, the slides or recording, and the next date.",
    document: () =>
      document(
        blocks("evfu", [
          { type: "heading", align: "left", level: 1, content: [h("Thank you for coming to [the event]")] },
          { type: "text", align: "left", content: doc(p(t("Hello "), name(), t(",")), p(t("[A line on how it went]"))) },
          { type: "heading", align: "left", level: 2, content: [h("Three things we talked about")] },
          { type: "text", align: "left", content: doc(bullets("[The first thing said]", "[The second]", "[The third]")) },
          { type: "text", align: "left", content: doc(p(t("The slides and the recording are here, to read again or pass on."))) },
          { type: "button", label: "See the slides and recording", href: "", align: "left" },
          { type: "heading", align: "left", level: 2, content: [h("What comes next")] },
          { type: "text", align: "left", content: doc(p(t("The next one is on [the next date], at [the place].")), p(t("[A question for them to reply to]"))) },
        ]),
        { preheader: "[The event, and what to read next]" },
      ),
  },
  {
    id: "article",
    name: "Article",
    description: "One article: a picture, its title, a few lines and a button to read the whole post.",
    document: () =>
      document(
        blocks("artc", [
          { type: "image", src: "", alt: "", href: "", width: 100, align: "center" },
          { type: "heading", align: "left", level: 1, content: [h("[The post's title]")] },
          { type: "text", align: "left", content: doc(p(t("[A few lines on what the post says]"))) },
          { type: "button", label: "Read the whole post", href: "", align: "left" },
        ]),
        { preheader: "[The post in a line]" },
      ),
  },
];

/** A starter's document, or null for an id there is none of. */
export function starterDocument(id: string): EmailDocument | null {
  return STARTERS.find((s) => s.id === id)?.document() ?? null;
}
