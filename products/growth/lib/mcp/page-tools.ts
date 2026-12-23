import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { ACCENTS, BACKGROUNDS } from "@/lib/design/palette";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { bookingPeople } from "@/lib/booking/people";
import { meetingsBooked } from "@/lib/booking/results";
import { checkPage, PAGE_BLOCK_KINDS, PAGE_COLUMN_KINDS, PAGE_LIMITS, PAGE_VERSION, VERSION_2_NONE, withSlots } from "@/lib/pages/document";
import { checkPageNow } from "@/lib/pages/findings";
import { pageGroup } from "@/lib/pages/translations";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { archivePage, listPages, listVersions, pageView, restorePage, type PageListState, type PageView, type VersionView } from "@/lib/pages/pages";
import { publishPage, restorePageVersion, unpublishPage } from "@/lib/pages/publish";
import { renderPage as renderWhole } from "@/lib/pages/render";
import { pageResults, recentFigures, resultDays, RESULT_DAYS } from "@/lib/pages/results";
import { countriesOut, visitorsOut } from "@/lib/analytics/words";
import { PAGE_REFUSE } from "@/lib/pages/words";
import { HEAD } from "@/lib/brand/head";
import { diffDocuments, type DiffDocument } from "@/lib/design/block-diff";
import { answer, CHANGE, confirmProp, READ, readSide, refuse, SEND, type Tool } from "./kit";

/** A draft is private; going live is `publish_page`, which waits for a person while the hold is on. */

const PAGE_ID = { type: "string", description: "A page_id from list_pages" } as const;
const DOCUMENT = {
  type: "object",
  description: `A page document: { version: ${PAGE_VERSION}, blocks: [...], settings: {...} }; version 1 still reads, and holds ${VERSION_2_NONE}. list_page_blocks describes every field`,
} as const;

export const pageOut = (v: PageView) => ({
  page_id: v.page.id,
  name: v.page.name,
  address: v.address,
  slug: v.page.slug,
  domain: v.domain ? { domain_id: v.domain.id, host: v.domain.host } : null,
  is_home: v.page.isHome,
  state: v.state,
  live: v.live !== null,
  live_version: v.live?.number ?? null,
  changed_since_live: v.changedSinceLive,
  waiting: v.ask ? { version: v.ask.number, asked_at: v.ask.askedAt.toISOString(), asked_by: v.ask.askedByName ? { name: v.ask.askedByName, agent: v.ask.askedByAgent } : null, note: v.ask.note } : null,
  archived: v.page.archivedAt !== null,
  published_at: v.page.publishedAt?.toISOString() ?? null,
  updated_at: v.page.updatedAt.toISOString(),
});

const listPageBlocks: Tool = {
  def: {
    name: "list_page_blocks",
    title: "List the page blocks",
    description:
      "Describe a page document, as a page's file (/swift/pages) holds one and render_page takes one: its version, " +
      "settings and their choices, every kind of block with its fields, the links a page may hold and the limits. In a " +
      "file, a block's words are Markdown and an id may be left out. A page's words take no merge fields: a visitor has no details to fill one. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    // Book a time is described only while Arctic is linked (nobody is offered otherwise).
    const people = await bookingPeople(getDb());
    return answer({
      ...(people.length ? { booking_people: people.map((p) => ({ user_id: p.id, name: p.name })) } : {}),
      version: PAGE_VERSION,
      shape: `{ version: ${PAGE_VERSION}, blocks: Block[], settings: Settings }. Every block has an id: 4 to 24 lower-case letters and digits, unique on the page (a slot's blocks too). A version 1 page still reads, and holds ${VERSION_2_NONE}.`,
      blocks: PAGE_BLOCK_KINDS.filter((k) => k.type !== "booking" || people.length > 0).map((k) => ({ type: k.type, label: k.label, about: k.about })),
      fields: {
        hero: "{ type: 'hero', id, heading (1 to 120 characters), text (up to 400), image: { src, alt } (src '' for none), layout: 'beside' | 'below' | 'behind', band: 'accent' | 'tint' | 'plain', button: { label, href } (label '' for none) }",
        heading: "{ type: 'heading', id, align: 'left' | 'center', level: 1 | 2, content: Array<{ type: 'text', text }> }",
        text: "{ type: 'text', id, align: 'left' | 'center', content: RichText } (RichText as list_email_blocks describes it, without merge fields)",
        image: "{ type: 'image', id, src: '/api/public/images/<name>' from list_images (a page shows pictures from its own address only: never another site's; upload it first), alt (required once there is a picture), href: '' or a link, width: 100 | 75 | 50 | 33, align: 'left' | 'center' }",
        button: "{ type: 'button', id, label, href, align: 'left' | 'center' | 'right' }",
        form: "{ type: 'form', id, formId: a form_id from list_forms, showTitle: boolean, style: 'card' | 'plain' }: the form's own fields, topics, consent wording and button are drawn in the page's look",
        guide:
          "{ type: 'guide', id, guideId: a guide_id from list_guides, style: 'card' | 'plain', showCover: boolean }: the guide's own title, words, cover, fields, newsletter box and button, drawn in the page's look; people give their address and get its file by email. Top level only, never in a column. The page goes live only while the guide takes requests (on, with a file)",
        columns: `{ type: 'columns', id, columns: 2 or 3 of { blocks: [...] } }: each column holds ${PAGE_COLUMN_KINDS.join(", ")} blocks, at most ${PAGE_LIMITS.columnBlocks}; they stack on a phone`,
        quote:
          "{ type: 'quote', id, content: Array<TextNode | HardBreak>, attribution, testimonialId? }: testimonialId names an agreed testimonial (list_testimonials), whose exact words and name the quote must carry; the page goes live only while it is agreed, and a live page hides the quote once it is withdrawn",
        testimonials:
          "{ type: 'testimonials', id, heading: up to 120 characters, testimonialIds: up to 12 agreed testimonial ids (list_testimonials), layout: 'grid' | 'list', showDetail: boolean }: a wall of customers' agreed words, each drawn with the name they chose; the page goes live only while each is agreed, and a live page leaves one out once it is withdrawn",
        pampas_form: "{ type: 'pampas_form', id, url: a Pampas form's share link (https://<Pampas>/f/<key>), title (what the form is, for a screen reader), height: 560 | 720 | 960 }",
        ...(people.length
          ? {
              booking:
                "{ type: 'booking', id, label (the button's words, default 'Book a time'), userId: a user_id from booking_people (whose booking page in Arctic it opens), align: 'left' | 'center' | 'right' }: " +
                "top level only. A button, since Arctic's booking page cannot be framed; a meeting booked from it is counted in get_page_results (meetings_booked)",
            }
          : {}),
        divider: "{ type: 'divider', id }",
        spacer: "{ type: 'spacer', id, size: 'small' | 'medium' | 'large' }",
        personalise: `{ type: 'personalise', id, for: { who: 'known' } | { who: 'topic', topicId: a topic_id from list_topics }, yes: Block[], no: Block[] }: top level only. yes is what visitors a site of yours remembers and has joined to a contact see (for a topic, those subscribed to it); no is what everyone else sees, new visitors, programs and anyone who said no included. Each slot holds up to ${PAGE_LIMITS.personaliseSlotBlocks} heading, text, image, button and quote blocks. The server chooses the slot: the other one never reaches the visitor's browser`,
        menu: "{ type: 'menu', id }: top level only. Draws the page's address's published menu (get_site_menu), with the visitor's page marked; nothing while it has none",
      },
      settings: {
        title: `The browser tab's and the search result's title, up to ${PAGE_LIMITS.title} characters; '' uses the page's name`,
        description: `The search result's and the link card's line, up to ${PAGE_LIMITS.description}`,
        image: "The link card picture: '/api/public/images/<name>' from list_images, or ''",
        icon: "The browser tab's icon: '/api/public/images/<name>', or ''",
        index: "true lets search engines list the page",
        language: "Its language: 'en', 'en-GB', 'fr'",
        width: { standard: "content 720 pixels wide", wide: "1080" },
        background: Object.fromEntries(Object.entries(BACKGROUNDS).map(([k, v]) => [k, v.label])),
        accent: Object.fromEntries(Object.entries(ACCENTS).map(([k, v]) => [k, v.label])),
        type: { sans: "a clean system font", serif: "a classic system font" },
        header: "{ show: true } draws the company's logo (or name) at the top",
        footer: `{ words (up to ${PAGE_LIMITS.footerWords}), privacyUrl (https, or ''), address: true shows the postal address }; the company's name is always there`,
        defaults: { width: "standard", background: "white", accent: "brand", type: "sans", index: true, language: "en" },
      },
      links: "A link (a button's, a picture's, a hero button's or one in the words) starts with https://, mailto: or tel:; a button, a picture or a hero button may also name a block on the page as #<its id> (the hero's 'Save your place' to the form). javascript:, data: and http: are refused.",
      limits: { blocks: PAGE_LIMITS.blocks, columns: PAGE_LIMITS.columns, bytes: PAGE_LIMITS.bytes, slot_blocks: PAGE_LIMITS.personaliseSlotBlocks, menu_items: PAGE_LIMITS.menuItems },
      live: "Saving never changes a live page. publish_page makes the draft the live page, or asks a person to while the hold is on.",
    });
  },
};

const listPagesTool: Tool = {
  def: {
    name: "list_pages",
    title: "List pages",
    description:
      "List the company's pages, as the Pages page shows them, most recently changed first: each page_id, name, address, " +
      "state (draft, live, changed: live with changes in its draft, waiting: a tool asked to publish it, archived), the " +
      "live version, when it changed, and its views and sign-ups in the last 7 days (views_7d, signups_7d; " +
      "get_page_results has more). state narrows the list. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["live", "draft", "waiting", "archived"], description: "Only these pages; every page that is not archived when left out" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "At most this many (default 200)" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = ["live", "draft", "waiting", "archived"].includes(strArg(args.state)) ? (strArg(args.state) as PageListState) : undefined;
    const limit = typeof args.limit === "number" ? args.limit : undefined;
    const db = getDb();
    const views = await listPages(db, { state, limit });
    const figures = await recentFigures(db, views.map((v) => v.page.id));
    return answer({ pages: views.map((v) => ({ ...pageOut(v), views_7d: figures.get(v.page.id)!.views, signups_7d: figures.get(v.page.id)!.signups })) });
  },
};

const getPageTool: Tool = {
  def: {
    name: "get_page",
    title: "Get a page",
    description:
      "Read where one page stands, as its record shows it: its name, address, live version, when the draft last changed, " +
      "what would stop it going live and what is worth a look (problems: `fix` and `advice`), an ask waiting for a person, " +
      "and its fingerprint (pass it to publish_page to be refused if the page changed since). What the draft says is its " +
      "file, /swift/pages/<page_id>.yaml in foxden_shell. Its language, the page it translates (translation_of) and its " +
      "group: each page of it with its language, address, whether it is live, and stale (a translation whose base went live " +
      "again since it was published: worth a look, never a stop). Changes nothing.",
    inputSchema: { type: "object", properties: { page_id: PAGE_ID }, required: ["page_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.page_id);
    const db = getDb();
    const view = id ? await pageView(db, id) : null;
    if (!view) return refuse(PAGE_REFUSE.notFound(id));
    const { problems } = await checkPageNow(db, view.page.draft, view.page.domainId);
    const group = await pageGroup(db, view.page);
    return answer({
      ...pageOut(view),
      draft_updated_at: view.page.draftUpdatedAt.toISOString(),
      fingerprint: pageFingerprint(view.page),
      problems: problems.map((p) => ({ level: p.level, sentence: p.sentence, ...(p.blockId ? { block_id: p.blockId } : {}) })),
      language: view.page.language,
      translation_of: view.page.translationOf,
      translations: group.map((g) => ({ page_id: g.id, language: g.language, address: g.address, live: g.live, base: g.isBase, stale: g.stale })),
    });
  },
};

const renderPageTool: Tool = {
  def: {
    name: "render_page",
    title: "Render a page",
    description:
      "The HTML a visitor gets for a page: its draft (page_id), one of its versions (page_id and version), or a page " +
      "document you wrote (document), with the problems that would stop it going live. A form's per-visit fields are " +
      "left blank. A personalised block draws its slot for everyone else (as: unknown, the default), what every new " +
      "visitor and program gets; as: remembered draws the slot for visitors a site remembers and has joined, for a " +
      "person to check, never to publish or send on. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: PAGE_ID,
        version: { type: "integer", minimum: 1, description: "One of the page's versions (list_page_versions)" },
        document: DOCUMENT,
        as: { type: "string", enum: ["unknown", "remembered"], description: "Which slot a personalised block draws: unknown (the default) or remembered" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.page_id);
    if (id && args.document !== undefined) return refuse("Give a page_id or a document, not both.");
    if (args.as !== undefined && args.as !== "unknown" && args.as !== "remembered") return refuse('as is "unknown" or "remembered".');
    const slot = args.as === "remembered" ? "yes" : "no";
    const asWords = args.as === "remembered" ? { as: "remembered", words: "Drawn as a visitor a site of yours remembers and has joined sees it: their slot of each personalised block. Everyone else gets the other slot." } : { as: "unknown" };
    const renderPage = (doc: Parameters<typeof renderWhole>[0], ctx: Parameters<typeof renderWhole>[1]) => renderWhole(withSlots(doc, () => slot), ctx);
    const site = await pageSite(db);
    if (id) {
      const view = await pageView(db, id);
      if (!view) return refuse(PAGE_REFUSE.notFound(id));
      let doc = view.page.draft;
      if (args.version !== undefined) {
        const version = (await listVersions(db, id)).find((v) => v.number === args.version);
        if (!version) return refuse(PAGE_REFUSE.noVersion(String(args.version)));
        doc = version.document;
      }
      const { problems } = await checkPageNow(db, doc, view.page.domainId);
      return answer({ html: renderPage(doc, await pageContextFor(db, site, view.page, view.domain, doc)).html, problems: problems.map((p) => ({ level: p.level, sentence: p.sentence })), ...asWords });
    }
    if (args.document === undefined) return refuse("Give a page_id, or a document to render.");
    const read = checkPage(args.document);
    if (!read.document) return refuse(read.problems[0]?.sentence ?? PAGE_REFUSE.archived);
    const { problems } = await checkPageNow(db, read.document, null);
    const ctx = await pageContextFor(db, site, { id: "", name: read.document.settings.title || "A page", slug: "preview", isHome: false }, null, read.document);
    return answer({ html: renderPage(read.document, { ...ctx, address: `${env().BASE_URL}/l/preview` }).html, problems: problems.map((p) => ({ level: p.level, sentence: p.sentence })), ...asWords });
  },
};

const diffPageVersionsTool: Tool = {
  def: {
    name: "diff_page_versions",
    title: "Compare two versions of a page",
    description:
      "What changed between two versions of a page, by block id: the blocks added, removed and moved, the fields that " +
      "changed in each block that stayed (from and to), and the settings that changed. from is a version number (list_page_versions), " +
      "live (the live version, the default) or draft (what the draft holds now); to is the same, draft by default. " +
      "Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: PAGE_ID,
        from: { type: ["integer", "string"], description: 'The older side: a version number, "live" (the default) or "draft"' },
        to: { type: ["integer", "string"], description: 'The newer side: a version number, "live" or "draft" (the default)' },
      },
      required: ["page_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.page_id);
    const view = id ? await pageView(db, id) : null;
    if (!view) return refuse(PAGE_REFUSE.notFound(id));
    const versions = await listVersions(db, id);
    const side = (raw: unknown, fallback: "live" | "draft") => {
      const s = readSide(raw, fallback);
      if (typeof s === "object") return s;
      if (s === "draft") return { name: "draft", doc: view.page.draft as unknown as DiffDocument };
      const v = s === "live" ? versions.find((x) => x.live) : versions.find((x) => x.number === s);
      if (!v) return { error: s === "live" ? "This page has no live version: name a version number (list_page_versions) or draft." : PAGE_REFUSE.noVersion(String(s)) };
      return { name: `version ${v.number}`, number: v.number, doc: v.document as unknown as DiffDocument };
    };
    const from = side(args.from, "live");
    if ("error" in from) return refuse(from.error);
    const to = side(args.to, "draft");
    if ("error" in to) return refuse(to.error);
    return answer({ page_id: id, from: from.name, to: to.name, ...diffDocuments(from.doc, to.doc) });
  },
};

const archivePageTool: Tool = {
  def: {
    name: "archive_page",
    title: "Archive a page",
    description:
      "Take a page off the web and off the Pages page, as its Archive does; an ask that waited for a person is closed. " +
      "Taking something off the web is never held. It stays readable (list_pages with state archived) and restore_page " +
      "brings it back as a draft. Returns the page as list_pages gives it.",
    inputSchema: { type: "object", properties: { page_id: PAGE_ID }, required: ["page_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await archivePage(db, ctx.user, strArg(args.page_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(pageOut((await pageView(db, done.id))!));
  },
};

const restorePageTool: Tool = {
  def: {
    name: "restore_page",
    title: "Bring back an archived page",
    description:
      "Bring an archived page back as a draft, never live. If its address was taken meanwhile it gets the first free " +
      `-2; if its domain was removed, it moves to ${HEAD.name}'s own address. Returns the page as list_pages gives it.`,
    inputSchema: { type: "object", properties: { page_id: PAGE_ID }, required: ["page_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await restorePage(db, ctx.user, strArg(args.page_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(pageOut((await pageView(db, done.id))!));
  },
};

const versionOut = (v: VersionView) => ({
  version: v.number,
  made_at: v.madeAt.toISOString(),
  made_by: v.madeBy ? { name: v.madeBy.name, agent: v.madeBy.agent } : null,
  went_live_at: v.publishedAt?.toISOString() ?? null,
  live: v.live,
  asked: v.asked ? { at: v.asked.at.toISOString(), by: v.asked.by ? { name: v.asked.by.name, agent: v.asked.by.agent } : null, note: v.asked.note } : null,
  answer: v.answer ? { answer: v.answer.kind, at: v.answer.at?.toISOString() ?? null, by: v.answer.by, note: v.answer.note } : null,
});

const publishPageTool: Tool = {
  def: {
    name: "publish_page",
    title: "Publish a page",
    description:
      "Ask for a page's draft to go live at its address. While the workspace's hold is on (the default, get_agent_hold) " +
      "every call asks, whoever's connection it comes over: the draft is kept as a numbered version that waits for a " +
      "person, who publishes exactly that version or sends it back with a reason on the page's record (get_page then says " +
      "so). With the hold off it goes live at once. Refused with the first thing that stops it going live (get_page's " +
      "problems), when an ask already waits, and, with fingerprint, when the page changed since you read it. A page's " +
      "address is fixed once live. Pass confirm equal to page_id. Returns { page_id, outcome: published or asked, version, address }.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: PAGE_ID,
        note: { type: "string", maxLength: 500, description: "Why it should go live, for the person who decides" },
        fingerprint: { type: "string", description: "Optional: the fingerprint get_page answered. Refused, with nothing published or asked, if the page changed since." },
        ...confirmProp("page_id"),
      },
      required: ["page_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "page_id" },
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await publishPage(db, ctx.user, strArg(args.page_id), { via: "tool", note: args.note, fingerprint: args.fingerprint });
    if (isRefused(done)) return refuse(done.error);
    const view = (await pageView(db, done.page.id))!;
    return answer({
      page_id: done.page.id,
      outcome: done.outcome,
      version: done.version.number,
      address: view.address,
      words: done.outcome === "asked" ? `Version ${done.version.number} waits for a person, who publishes it or sends it back on the page's record. Nothing is live until then.` : `Version ${done.version.number} is live at ${view.address}.`,
    });
  },
};

const unpublishPageTool: Tool = {
  def: {
    name: "unpublish_page",
    title: "Take a page off the web",
    description:
      "Take a page off the web, as its record's Unpublish does: its address answers \"There is no page here\" until it " +
      "is published again. Never held: taking something down is always open. Its draft and versions stay. Returns the page " +
      "as list_pages gives it.",
    inputSchema: { type: "object", properties: { page_id: PAGE_ID }, required: ["page_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await unpublishPage(db, ctx.user, strArg(args.page_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(pageOut((await pageView(db, done.page.id))!));
  },
};

const listPageVersionsTool: Tool = {
  def: {
    name: "list_page_versions",
    title: "List a page's versions",
    description:
      "A page's versions, newest first, as its record lists them: each one's number, who made it and when, when it first " +
      "went live, whether it is live now, and for a version a tool asked to publish, the ask and the person's answer " +
      "(published, sent_back with their reason, or closed). render_page with version shows one. Changes nothing.",
    inputSchema: { type: "object", properties: { page_id: PAGE_ID }, required: ["page_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.page_id);
    if (!(await pageView(db, id))) return refuse(PAGE_REFUSE.notFound(id));
    return answer({ page_id: id, versions: (await listVersions(db, id)).map(versionOut) });
  },
};

const restorePageVersionTool: Tool = {
  def: {
    name: "restore_page_version",
    title: "Bring a page version back into the draft",
    description:
      "Copy one of a page's versions into its draft, as the record's \"Bring into the draft\" does. Nothing goes live: " +
      "publish_page does that. Returns the page as list_pages gives it.",
    inputSchema: { type: "object", properties: { page_id: PAGE_ID, version: { type: "integer", minimum: 1, description: "The version's number (list_page_versions)" } }, required: ["page_id", "version"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await restorePageVersion(db, ctx.user, strArg(args.page_id), args.version);
    if (isRefused(done)) return refuse(done.error);
    return answer(pageOut((await pageView(db, done.id))!));
  },
};

const getPageResultsTool: Tool = {
  def: {
    name: "get_page_results",
    title: "Get a page's visits and sign-ups",
    description:
      "How many people visited a page and signed up through it, as its record's results show: views, sign-ups through " +
      "its form, how many confirmed, sign-ups per 100 views, both by day, and where the views came from (a campaign " +
      "tag, another site, or direct). The last 30 UTC days, today included, or 7 or 90. words says what each figure " +
      "counts: report them with the numbers. meetings_booked: the meetings booked through its Book a time button in " +
      "those days, a cancelled one left out. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { page_id: PAGE_ID, days: { type: "integer", enum: [...RESULT_DAYS], description: "How many days back (default 30)" } },
      required: ["page_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.page_id);
    const view = await pageView(db, id);
    if (!view) return refuse(PAGE_REFUSE.notFound(id));
    const r = await pageResults(db, id, resultDays(args.days));
    return answer({
      page_id: id,
      name: view.page.name,
      address: view.live ? view.address : null,
      days: r.days,
      views: r.views,
      signups: r.signups,
      confirmed: r.confirmed,
      per_100_views: r.per100,
      // A cancelled one left out.
      meetings_booked: await meetingsBooked(db, { pageId: id }, new Date(Date.now() - r.days * 86_400_000)),
      by_day: r.byDay,
      sources: r.sources,
      ...visitorsOut(r.visitors),
      ...countriesOut(r.countries),
      words: r.words,
    });
  },
};

export const pageTools: readonly Tool[] = [
  listPageBlocks,
  listPagesTool,
  getPageTool,
  renderPageTool,
  publishPageTool,
  unpublishPageTool,
  archivePageTool,
  restorePageTool,
  listPageVersionsTool,
  restorePageVersionTool,
  getPageResultsTool,
  diffPageVersionsTool,
];
