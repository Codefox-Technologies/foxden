import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { endonymOf, KNOWN_LANGUAGES, languageLabel } from "@/lib/languages/codes";
import { listLanguages, setLanguages } from "@/lib/languages/languages";
import { draftTranslation } from "@/lib/studio/translate";
import { createPageTranslation } from "@/lib/pages/translations";
import { createPostTranslation, postGroup } from "@/lib/blog/translations";
import { getBlogPost } from "@/lib/blog/posts";
import { POST_REFUSE } from "@/lib/blog/words";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { campaignTranslationsOf, languagesLine, removeCampaignTranslation, sendLanguages, setCampaignTranslation, setCampaignTranslationReady } from "@/lib/campaigns/translations";
import { CAMPAIGN_REFUSE } from "@/lib/campaigns/words";
import { footerWordsOf, FOOTER_REFUSE, setFooterWords } from "@/lib/languages/footer";
import { languagesNow } from "@/lib/languages/now";
import { emailSteps } from "@/lib/journeys/definition";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { removeStepTranslation, setStepTranslation, stepTranslationsOf } from "@/lib/journeys/step-translations";
import { JOURNEY_REFUSE } from "@/lib/journeys/words";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

const listLanguagesTool: Tool = {
  def: {
    name: "list_languages",
    title: "List the company's languages",
    description:
      "The languages the company's pages, blog posts and campaign emails are written in, as Settings, Writing shows them: " +
      "the default (what a contact who never said a language gets) and every language turned on, each with its two letters, " +
      "its name in English and in itself, and how much is written in it (pages, posts, campaign and journey email translations). known names " +
      "every language that can be turned on. Not the app's own screens: those are the suite's.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const { languages, rows } = await listLanguages(getDb());
    return answer({
      default: languages.default,
      languages: rows.map((r) => ({ code: r.code, name: languageLabel(r.code), endonym: endonymOf(r.code), is_default: r.isDefault, pages: r.counts.pages, posts: r.counts.posts, campaign_translations: r.counts.campaigns, journey_translations: r.counts.journeys })),
      known: KNOWN_LANGUAGES.map((l) => l.code),
    });
  },
};

const setLanguagesTool: Tool = {
  def: {
    name: "set_languages",
    title: "Turn the company's languages on or off",
    description:
      "Change the company's languages, as Settings, Writing does (a person who can manage the app): add turns one on, remove " +
      "turns one off, on replaces the whole set, default chooses the default (turning it on). Two letters or a name: \"fr\", " +
      '"French". At most 8 on. Turning off the default, or a language anything is written in, is refused with what is ' +
      "written in it. Nothing goes out. Returns { default, on, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        add: { type: "string", description: 'A language to turn on: "fr" or "French"' },
        remove: { type: "string", description: "A language to turn off" },
        on: { type: "array", items: { type: "string" }, description: 'The whole set to have on, such as ["en", "fr"]' },
        default: { type: "string", description: "The default language: what a contact who never said one gets" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setLanguages(getDb(), ctx.user, { add: args.add, remove: args.remove, on: args.on, default: args.default });
    if (isRefused(done)) return refuse(done.error);
    return answer({ default: done.languages.default, on: done.languages.on, changed: done.changed });
  },
};

const draftTranslationTool: Tool = {
  def: {
    name: "draft_translation",
    title: "Draft a translation with the studio",
    description:
      "Ask the studio to translate a page, a blog post or a campaign's email (kind and id) into a language turned on " +
      "(list_languages), as Translate's \"Draft it with the studio\" does. The studio keeps every block, link, picture, form " +
      "and merge field and changes only words; an answer that changed anything else is refused. Answers the draft for a person " +
      "to read (draft_id, the document, a campaign's subject, notes): nothing is applied, sent or published. Using it is " +
      "create_page_translation, create_post_translation or set_campaign_translation with from: the draft_id. Refused while the " +
      "app's AI is off: start from a copy instead. request_id: send the same again after a timeout to get the same draft.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["page", "blog_post", "campaign"], description: "What to translate" },
        id: { type: "string", description: "Its page_id, post_id or campaign_id" },
        language: { type: "string", description: 'The language to translate into: two letters, such as "fr"' },
        request_id: { type: "string", description: "Optional: your own id for this ask; the same id again answers the same draft" },
      },
      required: ["kind", "id", "language"],
    },
    // It asks Foxden Admin's AI: open world, and nothing goes out.
    annotations: { ...ADD, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await draftTranslation(getDb(), ctx.user, { kind: args.kind, id: args.id, language: args.language, requestId: typeof args.request_id === "string" && args.request_id.trim() ? args.request_id.trim().slice(0, 100) : null }, { via: "tool" });
    if ("error" in done) return refuse(done.error);
    return answer({
      draft_id: done.id,
      name: done.name,
      language: done.language,
      translated_from: done.translatedFrom,
      subject: done.kind === "email" ? (done.subjects[0]?.subject ?? null) : null,
      document: done.kind === "page" ? done.page?.document : done.kind === "blog_post" ? done.blogPost?.document : done.document,
      notes: done.notes,
      said: done.explanation,
    });
  },
};

const createPageTranslationTool: Tool = {
  def: {
    name: "create_page_translation",
    title: "Make a page's translation",
    description:
      "Make a page's translation into a language that is on, as the page's Translate does: a new page of its own (its own " +
      "address, versions and results), a draft that nothing shows until someone publishes it (publish_page, the ordinary " +
      "ask). from: \"copy\" starts from the page's draft to translate by hand, or a draft_id from draft_translation uses that " +
      "translation (it must be yours, ready, for this page and language). Refused for a translation's translation, the " +
      "page's own language, a language that is off, or one it has already. Returns the new page.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The page to translate: a base, not a translation" },
        language: { type: "string", description: 'The language: two letters, such as "fr"' },
        from: { type: "string", description: '"copy" (the default), or a draft_id from draft_translation' },
        slug: { type: "string", description: "Optional: its address; the page's with the language after it when free" },
      },
      required: ["page_id", "language"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createPageTranslation(getDb(), ctx.user, { pageId: args.page_id, language: args.language, from: args.from, slug: args.slug });
    if (isRefused(done)) return refuse(done.error);
    return answer({ page_id: done.id, name: done.name, slug: done.slug, language: done.language, translation_of: done.translationOf, state: "draft" });
  },
};

const createPostTranslationTool: Tool = {
  def: {
    name: "create_post_translation",
    title: "Make a blog post's translation",
    description:
      "Make a blog post's translation into a language that is on, as the post's Translate does: a new post of its own (its " +
      "own address, versions, held changes and results), a draft that nothing shows until someone publishes it " +
      "(publish_blog_post, the ordinary ask), in the base's categories. from: \"copy\" starts from the post's draft to " +
      "translate by hand, or a draft_id from draft_translation uses that translation. Refused for a translation's " +
      "translation, the post's own language, a language that is off, or one it has already. Returns the new post.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "The post to translate: a base, not a translation" },
        language: { type: "string", description: 'The language: two letters, such as "fr"' },
        from: { type: "string", description: '"copy" (the default), or a draft_id from draft_translation' },
        slug: { type: "string", description: "Optional: its address; the post's with the language after it when free" },
      },
      required: ["post_id", "language"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createPostTranslation(getDb(), ctx.user, { postId: args.post_id, language: args.language, from: args.from, slug: args.slug });
    if (isRefused(done)) return refuse(done.error);
    const group = await postGroup(getDb(), done);
    return answer({ post_id: done.id, slug: done.slug, language: done.language, translation_of: done.translationOf, state: "draft", group: group.map((g) => ({ post_id: g.id, language: g.language, live: g.live, base: g.isBase, stale: g.stale })) });
  },
};

const listTranslationsTool: Tool = {
  def: {
    name: "list_post_translations",
    title: "A blog post's translations",
    description:
      "A blog post's group in several languages, as its record's Translations card shows it: each post's id, language, " +
      "address, whether it is live, which is the base, and stale (a translation whose base went live again since it was " +
      "published: worth a look, never a stop). get_page answers the same for a page.",
    inputSchema: { type: "object", properties: { post_id: { type: "string", description: "A post of the group: its base or a translation" } }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = typeof args.post_id === "string" ? args.post_id : "";
    const post = id ? await getBlogPost(getDb(), id) : null;
    if (!post) return refuse(POST_REFUSE.notFound(id));
    const group = await postGroup(getDb(), post);
    return answer({ post_id: post.id, language: post.language, translation_of: post.translationOf, group: group.map((g) => ({ post_id: g.id, language: g.language, slug: g.slug, live: g.live, base: g.isBase, stale: g.stale })) });
  },
};

const CAMPAIGN = { type: "string", description: "A campaign_id from list_campaigns" } as const;
const LANGUAGE = { type: "string", description: 'The language: two letters, such as "fr"' } as const;
const translationOut = (t: { language: string; subject: string; state: string; readiedAt: Date | null; madeByTool: boolean; updatedByTool: boolean; updatedAt: Date }, withDocument?: unknown) => ({
  language: t.language,
  subject: t.subject,
  state: t.state,
  readied_at: t.readiedAt?.toISOString() ?? null,
  written_by_a_tool: t.madeByTool,
  last_written_by_a_tool: t.updatedByTool,
  updated_at: t.updatedAt.toISOString(),
  ...(withDocument !== undefined ? { document: withDocument } : {}),
});

const getCampaignTranslationsTool: Tool = {
  def: {
    name: "get_campaign_translations",
    title: "An email's translations",
    description:
      "A campaign's translations, as its Check's Languages shows them: each language on but the campaign's own, its " +
      "translation's state (none, draft or ready, ready being a person's mark), its subject and email, and how many who " +
      "will receive the campaign said that language. said: the send ask's line, which languages ride and who gets the " +
      "campaign's own email instead. Only ready translations ride, frozen when the campaign starts.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN }, required: ["campaign_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const campaign = await getCampaign(db, typeof args.campaign_id === "string" ? args.campaign_id : "");
    if (!campaign) return refuse(CAMPAIGN_REFUSE.notFound);
    const [rows, sending, languages] = await Promise.all([campaignTranslationsOf(db, campaign.id), sendLanguages(db, campaign), languagesNow(db)]);
    return answer({
      campaign_id: campaign.id,
      default: languages.default,
      languages: sending.map((l) => ({ language: l.language, state: l.state, readers: l.readers })),
      translations: rows.map((t) => translationOut(t, t.document)),
      said: languagesLine(sending, languages.default),
    });
  },
};

const setCampaignTranslationTool: Tool = {
  def: {
    name: "set_campaign_translation",
    title: "Write an email's translation",
    description:
      "Make or change a campaign's translation into a language that is on, as its Languages and the email editor do. from: " +
      "\"copy\" makes it from the campaign's email and subject to translate by hand, or a draft_id from draft_translation uses " +
      "that translation; subject and document change it (an email document, as get_campaign answers it). It stays a draft: " +
      "only a person marks it ready, and a tool's change takes a ready one back to draft. A campaign waiting for a person goes " +
      "back to draft, as any change to it does; one scheduled or started is refused (its translations went with its release). " +
      "Nothing is sent.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN,
        language: LANGUAGE,
        from: { type: "string", description: '"copy", or a draft_id from draft_translation: only to make it' },
        subject: { type: "string", description: "Its subject in that language" },
        document: { type: "object", description: "Its email: { version: 1, blocks, settings }, the campaign's blocks with the words translated" },
      },
      required: ["campaign_id", "language"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setCampaignTranslation(getDb(), ctx.user, { campaignId: args.campaign_id, language: args.language, from: args.from, subject: args.subject, document: args.document }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.campaignId, ...translationOut(done) });
  },
};

const setCampaignTranslationReadyTool: Tool = {
  def: {
    name: "set_campaign_translation_ready",
    title: "Mark an email's translation ready",
    description:
      "Always refused for a tool, by design: ready is the word that says a person read the translation, so only a person " +
      "marks it, in the translation's editor where they read it. Write it with set_campaign_translation, then ask a person to read it and mark it.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN, language: LANGUAGE, ready: { type: "boolean", description: "true to mark it ready, false to take that back" } }, required: ["campaign_id", "language", "ready"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setCampaignTranslationReady(getDb(), ctx.user, { campaignId: args.campaign_id, language: args.language, ready: args.ready }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.campaignId, ...translationOut(done) });
  },
};

const removeCampaignTranslationTool: Tool = {
  def: {
    name: "remove_campaign_translation",
    title: "Remove an email's translation",
    description:
      "Take a translation away from a draft campaign, as its Languages' Remove does: its readers get the campaign's own email. One waiting for a person goes back to draft; one scheduled or started is refused. Returns { removed }.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN, language: LANGUAGE }, required: ["campaign_id", "language"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removeCampaignTranslation(getDb(), ctx.user, { campaignId: args.campaign_id, language: args.language });
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

const getFooterWordsTool: Tool = {
  def: {
    name: "get_footer_words",
    title: "The words under every email, in a language",
    description:
      "The words around the company's name and postal address under every email, in one language, as Settings, Writing " +
      "shows them: why the reader gets it and the unsubscribe link's words. own: false when the language borrows the " +
      "default's until someone writes its own. The name and the address are never translated.",
    inputSchema: { type: "object", properties: { language: LANGUAGE }, required: ["language"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const code = typeof args.language === "string" ? args.language.trim().toLowerCase() : "";
    if (!(await languagesNow(getDb())).on.includes(code)) return refuse(FOOTER_REFUSE.notOn(code || String(args.language ?? "")));
    const read = await footerWordsOf(getDb(), code);
    return answer({ language: read.language, why: read.words.why, unsubscribe: read.words.unsubscribe, own: read.own });
  },
};

const setFooterWordsTool: Tool = {
  def: {
    name: "set_footer_words",
    title: "Write the words under every email, in a language",
    description:
      "Write one language's words under every email (a person who can manage the app), as Settings, Writing does: why " +
      "the reader gets it, and the unsubscribe link's words. Readers in that language get them where an email still says " +
      "the app's own words. The next send reads them; nothing goes out now.",
    inputSchema: { type: "object", properties: { language: LANGUAGE, why: { type: "string", description: "Why they get the email" }, unsubscribe: { type: "string", description: "The unsubscribe link's words" } }, required: ["language", "why", "unsubscribe"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setFooterWords(getDb(), ctx.user, { language: args.language, why: args.why, unsubscribe: args.unsubscribe });
    if (isRefused(done)) return refuse(done.error);
    return answer({ language: done.language, why: done.words.why, unsubscribe: done.words.unsubscribe, changed: done.changed });
  },
};

const JOURNEY = { type: "string", description: "A journey_id from list_journeys" } as const;
const STEP = { type: "string", description: "An email step's step_id, as get_journey names it" } as const;

const getJourneyTranslationsTool: Tool = {
  def: {
    name: "get_journey_translations",
    title: "A journey's email translations",
    description:
      "A journey's email translations, as each journey email's Languages shows them: for each email step of its draft (else " +
      "its live version), each language on but the default, its translation's state (none, draft or ready, ready being a " +
      "person's mark), its subject and email. live: what the live version froze at its publish, which is what goes now. Only " +
      "ready translations ride, frozen when the journey is published; each person then gets their own language's email.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY }, required: ["journey_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const j = await journeyWithVersions(db, typeof args.journey_id === "string" ? args.journey_id : "");
    if (!j) return refuse(JOURNEY_REFUSE.notFound);
    const version = workingVersion(j)!;
    const [rows, languages] = await Promise.all([stepTranslationsOf(db, version.id), languagesNow(db)]);
    const others = languages.on.filter((l) => l !== languages.default);
    const frozen = j.live?.frozenTranslations ?? {};
    return answer({
      journey_id: j.journey.id,
      default: languages.default,
      version: { number: version.number, state: version.state },
      steps: emailSteps(version.definition).map((s) => ({
        step_id: s.id,
        label: s.label,
        languages: others.map((code) => {
          const t = rows.find((r) => r.stepId === s.id && r.language === code);
          return t ? translationOut(t, t.document) : { language: code, state: "none" };
        }),
        live: Object.keys(frozen[s.id] ?? {}),
      })),
    });
  },
};

const setJourneyTranslationTool: Tool = {
  def: {
    name: "set_journey_translation",
    title: "Write a journey email's translation",
    description:
      "Make or change a journey email step's translation into a language that is on, as the journey email's Languages and " +
      "its editor do. from: \"copy\" makes it from the step's email and subject to translate by hand; subject and document " +
      "change it (an email document, as get_journey answers the step's). It is written on the journey's draft: on a started " +
      "journey with no change yet it starts one, which goes live only when it is published, and one waiting for a person " +
      "goes back to draft. It stays a draft: only a person marks it ready, and a tool's change takes a ready one back to " +
      "draft. Nothing is sent.",
    inputSchema: {
      type: "object",
      properties: {
        journey_id: JOURNEY,
        step_id: STEP,
        language: LANGUAGE,
        from: { type: "string", description: '"copy": only to make it' },
        subject: { type: "string", description: "Its subject in that language" },
        document: { type: "object", description: "Its email: { version: 1, blocks, settings }, the step's blocks with the words translated" },
      },
      required: ["journey_id", "step_id", "language"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setStepTranslation(getDb(), ctx.user, { journeyId: args.journey_id, stepId: args.step_id, language: args.language, from: args.from, subject: args.subject, document: args.document }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ journey_id: args.journey_id, step_id: done.stepId, ...translationOut(done) });
  },
};

const removeJourneyTranslationTool: Tool = {
  def: {
    name: "remove_journey_translation",
    title: "Remove a journey email's translation",
    description:
      "Take a translation away from a journey email step on the journey's draft, as its Languages' Remove does: once the " +
      "change is published, its readers get the step's own email. The live version keeps what it froze until then. Returns { removed }.",
    inputSchema: { type: "object", properties: { journey_id: JOURNEY, step_id: STEP, language: LANGUAGE }, required: ["journey_id", "step_id", "language"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removeStepTranslation(getDb(), ctx.user, { journeyId: args.journey_id, stepId: args.step_id, language: args.language });
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

export const languagesTools: readonly Tool[] = [
  listLanguagesTool,
  setLanguagesTool,
  draftTranslationTool,
  createPageTranslationTool,
  createPostTranslationTool,
  listTranslationsTool,
  getCampaignTranslationsTool,
  setCampaignTranslationTool,
  setCampaignTranslationReadyTool,
  removeCampaignTranslationTool,
  getFooterWordsTool,
  setFooterWordsTool,
  getJourneyTranslationsTool,
  setJourneyTranslationTool,
  removeJourneyTranslationTool,
];
