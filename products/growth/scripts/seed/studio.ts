import { and, eq, isNull } from "drizzle-orm";
import { DEN, PRODUCT_ACCENTS } from "@codefox/shared/email/brand-tokens.ts";
import { mixHex } from "@codefox/shared/email/shell.ts";
import { campaigns, forms, images, journeys, pages, posts, postSeries, socialAccounts, studioDrafts, studioRoutines, studioRuns, templates, testimonials } from "@/lib/db/schema";
import { testimonialUse } from "@/lib/feedback/testimonials";
import { emailSteps } from "@/lib/journeys/definition";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { pageSettings, type PageBlock } from "@/lib/pages/document";
import { setSeriesAbout } from "@/lib/social/series";
import { plannedInstant, seriesGapDays } from "@/lib/studio/gaps";
import { storeImage } from "@/lib/design/images";
import { CONTENT_GREEN } from "@/lib/design/palette";
import { blankDocument, blockId, type Block, type EmailDocument } from "@/lib/design/document";
import { inline } from "@/lib/studio/guard";
import { newId } from "@/lib/ids";
import { newPostDocument, type PostBlock } from "@/lib/blog/document";
import { getVoice, setVoice } from "@/lib/studio/voice";
import { nextMonthly, nextWeekly } from "@/lib/time/zones";
import { type SeedCtx, ZONE } from "./ctx";

/**
 * Written here, as the studio would have made them, so they are dated to the story; what the practice AI
 * makes itself is `./practice-ai.ts`. Material ids open in their own app's "cannot open this here",
 * since the preview has no Arctic, Cape or Library. Made by name, so a second run changes nothing.
 */
// As the studio writes a draft (lib/studio/guard.ts): "{first_name}" is a merge field like the editor's,
// never the braces themselves.
const text = (...lines: string[]): Block => ({ type: "text", id: blockId(), align: "left", content: { type: "doc", content: lines.map((l) => (l ? { type: "paragraph" as const, content: inline(l) } : { type: "paragraph" as const })) } });
const heading = (words: string): Block => ({ type: "heading", id: blockId(), align: "left", level: 1, content: [{ type: "text", text: words }] });
const button = (label: string, href: string): Block => ({ type: "button", id: blockId(), label, href, align: "left" });

const PICTURE = "A warehouse aisle at dawn: tall green racking on both sides, pallets on the shelves, soft light from high windows.";

function aisleAtDawn(): string {
  const ground = DEN.ground;
  const green = CONTENT_GREEN.fill;
  const clay = PRODUCT_ACCENTS.pampas.fill;
  const rect = (x: number, y: number, w: number, h: number, fill: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
  let shapes = rect(0, 0, 1200, 800, mixHex(ground, clay, 0.14)) + rect(0, 640, 1200, 160, mixHex(ground, DEN.ink, 0.14));
  for (const x of [380, 560, 740]) shapes += rect(x, 40, 80, 120, mixHex(ground, DEN.surface, 0.6));
  for (const side of [0, 1]) {
    const x0 = side ? 860 : 40;
    shapes += rect(x0, 120, 24, 520, green) + rect(x0 + 276, 120, 24, 520, green);
    for (const y of [240, 380, 520]) {
      shapes += rect(x0, y, 300, 14, clay);
      for (let k = 0; k < 4; k++) shapes += rect(x0 + 24 + k * 68, y - 64, 58, 64, mixHex(DEN.border, clay, k % 2 ? 0.2 : 0.45));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">${shapes}</svg>`;
}

function email(preheader: string, blocks: Block[]): EmailDocument {
  const base = blankDocument();
  return { ...base, blocks, settings: { ...base.settings, preheader } };
}

export async function seedStudio(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`studio ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  if (!(await getVoice(db))) {
    ok(
      await setVoice(db, tamsin, {
        tone: "Plain and friendly, like a warehouse manager who knows racking. American English. Short sentences.",
        useWords: ["racking", "aisle", "pallet", "fitted", "on site"],
        avoidWords: ["synergy", "solutions", "world-class", "cheap"],
        signOff: "The Larkmoor team",
        examples: [{ label: "November newsletter, its opening", text: "Hello {first_name}, November was busy on site: four refits, two new aisles, and not one late pallet. Here is what we learned, and what lands next." }],
      }),
      "voice",
    );
  }

  if (!(await db.select({ id: images.id }).from(images).where(eq(images.aiPrompt, PICTURE)).limit(1)).length) {
    const sharp = (await import("sharp")).default;
    ok(await storeImage(db, tamsin, { bytes: await sharp(Buffer.from(aisleAtDawn())).png().toBuffer(), made: { prompt: PICTURE } }), "picture");
  }

  const have = new Set((await db.select({ name: studioDrafts.name }).from(studioDrafts).where(eq(studioDrafts.madeFor, tamsin.id))).map((d) => d.name));
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
  // On the 1st at 08:00 Columbus time.
  const [routine] =
    (await db.select().from(studioRoutines).where(and(eq(studioRoutines.ownerId, tamsin.id), eq(studioRoutines.name, "Monthly newsletter, first draft"))).limit(1)).length > 0
      ? await db.select().from(studioRoutines).where(and(eq(studioRoutines.ownerId, tamsin.id), eq(studioRoutines.name, "Monthly newsletter, first draft"))).limit(1)
      : await db
          .insert(studioRoutines)
          .values({
            id: newId("srt"),
            name: "Monthly newsletter, first draft",
            brief: "The month's newsletter: what happened on site, what our customers said, and what lands next month.",
            schedule: { kind: "monthly", day: 1, time: "08:00" },
            timeZone: ZONE,
            material: { calls: true, meetings: true, pages: [] },
            startFrom: { kind: "last_campaign", topic_id: ctx.topics.newsletter },
            ownerId: tamsin.id,
            nextRunAt: nextMonthly(now, 1, "08:00", ZONE),
            lastRunAt: hoursAgo(9),
            createdBy: tamsin.id,
            createdAt: hoursAgo(24 * 70),
          })
          .returning();
  const voice = (await getVoice(db))?.version ?? null;
  const [november] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, "November newsletter")).limit(1);
  const read = [
    { material_id: "cape:call/int_demoNinaHale01", kind: "call" as const, title: "Call with Nina Hale", at: hoursAgo(24 * 5).toISOString(), url: "https://cape.larkmoor-supply.example/calls/int_demoNinaHale01" },
    { material_id: "recall:meeting/m_demorefitre1", kind: "meeting" as const, title: "Refit review meeting", at: hoursAgo(24 * 7).toISOString(), url: "https://recall.larkmoor-supply.example/m/m_demorefitre1" },
    { material_id: "library:page/pge_demoRacking2027", kind: "page" as const, title: "Racking range 2027", at: hoursAgo(24 * 12).toISOString(), url: "https://library.larkmoor-supply.example/p/pge_demoRacking2027" },
  ];
  const base = { id: "", madeFor: tamsin.id, madeBy: tamsin.id, how: "ai" as const, voiceVersion: voice, materialIds: read.map((r) => r.material_id) };
  const rows = [
    {
      ...base,
      name: "December newsletter, first draft",
      madeVia: "routine" as const,
      madeBy: null,
      routineId: routine!.id,
      brief: "The December newsletter: the open day went well, the new racking range lands in January, holiday opening hours.",
      startFrom: november ? { kind: "campaign" as const, id: november.id } : null,
      document: email("The open day, a refit back early, and what lands in January", [
        heading("December at Larkmoor"),
        text("Hello {first_name},", "Thank you to everyone who came to the open day. Forty of you walked the aisles, and the racking demo ran all afternoon."),
        text("Velmora Logistics planned to close a bay for a week. Our fitters handed it back on the Wednesday, and they shipped from it on the Thursday."),
        text("The 2027 racking range lands in January, with bays from 2.4 m to 4.8 m high, fitted on site.", "Our holiday opening hours: [holiday hours]."),
        button("See the 2027 range", "https://larkmoor-supply.example/racking-2027"),
        text("The Larkmoor team"),
      ]),
      subjects: [
        { subject: "December at Larkmoor", preview: "The open day, a refit back early, and what lands in January" },
        { subject: "A bay back a day early, and a new range", preview: "Our December notes" },
        { subject: "What lands in January", preview: "The 2027 racking range, and our holiday hours" },
      ],
      explanation: "It follows November's newsletter: the open day first, then Velmora's refit from the call with Nina Hale, then the 2027 range from its page, with a button to it. The call's other lines were not used. The holiday hours are not in the brief, so they are a placeholder.",
      notes: ["A figure in the draft is not in your brief or material: 40. Check it."],
      read,
      leftOut: [],
      usage: { model: "m-best", tier: "best", input_tokens: 6120, output_tokens: 980, latency_ms: 24_800 },
      createdAt: hoursAgo(9),
    },
    {
      ...base,
      name: "January newsletter, the opening",
      madeVia: "screen" as const,
      brief: "The opening of the January newsletter: the 2027 price book and the spring open day date.",
      startFrom: null,
      document: email("A new year, our 2027 price book and the spring open day", [heading("January at Larkmoor"), text("Hello {first_name},", "A new year, our 2027 price book and the date of the spring open day: here is what January brings.")]),
      subjects: [{ subject: "January at Larkmoor", preview: "A new year, our 2027 price book and the spring open day" }],
      explanation: "A short opening from the brief alone, for the team to add the stories.",
      notes: [],
      read: [],
      leftOut: [],
      usage: { model: "m-best", tier: "best", input_tokens: 1200, output_tokens: 310, latency_ms: 8_400 },
      createdAt: hoursAgo(30),
    },
    {
      ...base,
      name: "Holiday hours, a plainer letter",
      madeVia: "screen" as const,
      brief: "Our holiday hours: closed 25 and 26 December, open 27 December 9:00 to 13:00.",
      startFrom: null,
      document: email("Closed 25 and 26 December", [heading("Holiday hours"), text("Hello {first_name},", "We are closed on 25 and 26 December and open on 27 December from 9:00 to 13:00.", "The Larkmoor team")]),
      subjects: [{ subject: "Our holiday hours", preview: "Closed 25 and 26 December" }],
      explanation: "A short letter from the brief.",
      notes: [],
      read: [],
      leftOut: [],
      usage: { model: "m-best", tier: "best", input_tokens: 900, output_tokens: 200, latency_ms: 6_100 },
      createdAt: hoursAgo(50),
    },
  ];
  const [january] = await db.select({ id: templates.id }).from(templates).where(and(eq(templates.name, "January newsletter"), isNull(templates.archivedAt))).limit(1);
  for (const row of rows) {
    if (have.has(row.name)) continue;
    const used = row.name.startsWith("January") && january ? { state: "used" as const, usedAs: { kind: "template" as const, id: january.id }, usedAt: hoursAgo(28) } : {};
    const discarded = row.name.startsWith("Holiday") ? { state: "discarded" as const, discardedAt: hoursAgo(48) } : {};
    await db.insert(studioDrafts).values({ ...row, id: newId("sdr"), ...used, ...discarded, updatedAt: row.createdAt });
  }
  const [december] = await db.select({ id: studioDrafts.id }).from(studioDrafts).where(and(eq(studioDrafts.madeFor, tamsin.id), eq(studioDrafts.name, "December newsletter, first draft"))).limit(1);
  const runs = [
    { slot: "2026-10-01T07:00:00.000Z", outcome: "drafted" as const, reason: null, at: hoursAgo(24 * 62) },
    { slot: "2026-11-01T08:00:00.000Z", outcome: "off" as const, reason: "gateway_has_no_key", at: hoursAgo(24 * 31) },
    { slot: "2026-12-01T08:00:00.000Z", outcome: "drafted" as const, reason: null, at: hoursAgo(9), draftId: december?.id },
  ];
  for (const r of runs) {
    await db
      .insert(studioRuns)
      .values({ id: newId("srn"), routineId: routine!.id, trigger: "schedule", slot: r.slot, startedAt: r.at, finishedAt: new Date(r.at.getTime() + 25_000), outcome: r.outcome, reason: r.reason, draftId: r.draftId ?? null })
      .onConflictDoNothing();
  }
}

/**
 * Run once social's posts and series, the pages, the journeys and the feedback exist. Written here, so
 * each is dated to the story. Made by name, so a second run changes nothing.
 */
export async function seedStudioEverywhere(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const voice = await getVoice(db);
  if (voice && !voice.hashtags.length) {
    await setVoice(db, tamsin, { tone: voice.tone, useWords: voice.useWords, avoidWords: voice.avoidWords, signOff: voice.signOff, examples: voice.examples, hashtags: ["#racking", "#warehouse"] });
  }
  const [bay] = await db.select().from(postSeries).where(eq(postSeries.name, "Bay of the week")).limit(1);
  if (bay && !bay.about) await setSeriesAbout(db, tamsin, bay.id, "One bay a week from a customer site: what we fitted and why.");
  const have = new Set((await db.select({ name: studioDrafts.name }).from(studioDrafts).where(eq(studioDrafts.madeFor, tamsin.id))).map((d) => d.name));
  const company = await db.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected")));
  const accountOf = (network: string) => company.find((a) => a.network === network)?.id;
  const usage = (input: number, output: number) => ({ model: "m-best", tier: "best", input_tokens: input, output_tokens: output, latency_ms: 18_000 });
  const base = { madeFor: tamsin.id, madeBy: tamsin.id, how: "ai" as const, voiceVersion: (await getVoice(db))?.version ?? null, startFrom: null, document: null, subjects: [], leftOut: [], materialIds: [] as string[] };
  const add = async (row: Record<string, unknown> & { name: string; createdAt: Date }) => {
    if (have.has(row.name)) return null;
    const [made] = await db.insert(studioDrafts).values({ ...base, id: newId("sdr"), updatedAt: row.createdAt, ...row } as never).returning();
    return made ?? null;
  };

  let gapDraft: string | null = null;
  if (bay) {
    const gap = (await seriesGapDays(db, bay.id, ZONE, now))[0];
    const accounts = [accountOf("bluesky"), accountOf("mastodon"), accountOf("linkedin")].filter((a): a is string => Boolean(a));
    if (gap && accounts.length) {
      const made = await add({
        name: `Bay of the week: week ${gap.week}`,
        kind: "post",
        madeVia: "routine",
        madeBy: null,
        brief: "This week's bay: what was fitted, for whom, and one thing it changed for them.",
        post: { text: "Bay of the week: the mezzanine at Fenwick Tools, fitted over a weekend so the trade counter never closed.", versions: { bluesky: "Bay of the week: the mezzanine at Fenwick Tools, fitted over a weekend. #racking" }, link: null, accounts, networks: ["bluesky", "mastodon", "linkedin"], picture_idea: { description: "A steel mezzanine over a trade counter, stairs on the left, morning light", shape: "card" } },
        target: { place: "series_gap", series_id: bay.id, day: gap.day, at: (await plannedInstant(db, bay.id, gap.day, ZONE, { ownerId: null })).toISOString(), zone: ZONE },
        explanation: "The series' line and its last three posts set the shape; the brief named the site.",
        notes: [],
        read: [],
        usage: usage(2400, 320),
        createdAt: hoursAgo(10),
      });
      gapDraft = made?.id ?? null;
    }
  }

  await add({
    name: "Twelve days teaser",
    kind: "post",
    madeVia: "tool",
    brief: "A teaser for the twelve days series, friendly and short.",
    post: {
      text: "Starting Monday: twelve days of racking tips from our fitters. One check a day, from the label on every beam to the bolts in the floor. Follow along here, or get all twelve by email. #racking",
      versions: { bluesky: "Starting Monday: twelve days of racking tips from our fitters, one check a day. Follow along here. #racking", mastodon: "Starting Monday: twelve days of racking tips from our fitters. One check a day, from beam labels to floor bolts. #racking" },
      link: null,
      accounts: [accountOf("bluesky"), accountOf("mastodon")].filter(Boolean),
      networks: ["bluesky", "mastodon"],
      picture_idea: { description: "Fitters checking a beam label in a narrow aisle, morning light", shape: "square" },
    },
    target: { place: "post" },
    materialIds: ["recall:meeting/m_demoshowroom"],
    read: [{ material_id: "recall:meeting/m_demoshowroom", kind: "meeting", title: "Showroom walk-through", at: hoursAgo(24 * 3).toISOString(), url: "https://recall.larkmoor-supply.example/m/m_demoshowroom" }],
    explanation: "A short teaser in your voice from the brief and the showroom walk-through. The meeting mentioned 12 checks; it kept the brief's twelve days.",
    notes: [],
    usage: usage(5200, 410),
    createdAt: hoursAgo(5),
  });
  const [counter] = await db.select({ id: posts.id }).from(posts).where(eq(posts.name, "Bay of the week: the trade counter")).limit(1);
  if (counter) {
    await add({
      name: "The trade counter, rebuilt",
      kind: "post",
      madeVia: "screen",
      brief: "The trade counter rebuild at the Columbus showroom.",
      post: { text: "Bay of the week: the trade counter at our Columbus showroom, rebuilt in a weekend with long-span shelving.", versions: {}, link: null, accounts: [accountOf("bluesky")].filter(Boolean), networks: ["bluesky"], picture_idea: null },
      target: { place: "post" },
      state: "used",
      usedAs: { kind: "post", id: counter.id },
      usedAt: hoursAgo(24 * 2),
      explanation: "From the brief.",
      notes: [],
      read: [],
      usage: usage(1400, 120),
      createdAt: hoursAgo(24 * 2 + 1),
    });
  }

  const [form] = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.name, "Open day RSVP"), isNull(forms.archivedAt))).limit(1);
  const [nina] = await db.select().from(testimonials).where(and(eq(testimonials.authorName, "Nina Hale"), eq(testimonials.state, "agreed"))).limit(1);
  const ninaWords = nina ? testimonialUse(nina) : null;
  const pageDoc = (withQuote: boolean) => {
    const formId = "form0open";
    const blocks: PageBlock[] = [
      { type: "hero", id: "hero0open", heading: "Spring open day", text: "Thursday 19 March, 10am to 4pm, at the Columbus showroom.", image: { src: "", alt: "" }, layout: "beside", band: "accent", button: { label: "Save your place", href: form ? `#${formId}` : "" } },
      { type: "columns", id: "cols0open", columns: [{ blocks: [{ type: "heading", id: "hcol0001", align: "left", level: 2, content: [{ type: "text", text: "Demonstrations" }] }, { type: "text", id: "tcol0001", align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See the range fitted, bay by bay." }] }] } }] }, { blocks: [{ type: "heading", id: "hcol0002", align: "left", level: 2, content: [{ type: "text", text: "Trade prices" }] }, { type: "text", id: "tcol0002", align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Prices for the day only, on every range." }] }] } }] }] },
      ...(withQuote && nina && ninaWords?.ok ? [{ type: "quote" as const, id: "quot0open", content: [{ type: "text" as const, text: ninaWords.words }], attribution: ninaWords.attribution, testimonialId: nina.id }] : []),
      ...(form ? [{ type: "form" as const, id: formId, formId: form.id, showTitle: false, style: "card" as const }] : []),
    ];
    return { version: 1 as const, blocks, settings: pageSettings({ title: "Spring open day at the Columbus showroom", description: "Thursday 19 March, 10am to 4pm: demonstrations, trade prices on the day and coffee." }) };
  };
  await add({
    name: "Spring open day",
    kind: "page",
    madeVia: "tool",
    brief: "The spring open day at the Columbus showroom on Thursday 19 March, 10am to 4pm: demonstrations, trade prices on the day, coffee.",
    page: { document: pageDoc(true), picture_ideas: [{ block_id: "hero0open", description: "A bright showroom with racking and people talking over coffee", shape: "square" }], form_id: form?.id ?? null },
    target: { place: "page" },
    testimonialIds: nina ? [nina.id] : [],
    explanation: "An event page from the brief, with the sign-up form and Nina's agreed words.",
    notes: [],
    read: [],
    usage: usage(3600, 900),
    createdAt: hoursAgo(7),
  });
  const [openDay] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.slug, "spring-open-day"), isNull(pages.archivedAt))).limit(1);
  if (openDay) {
    await add({
      name: "Spring open day, the first page",
      kind: "page",
      madeVia: "screen",
      brief: "The spring open day page.",
      page: { document: pageDoc(false), picture_ideas: [], form_id: form?.id ?? null },
      target: { place: "page" },
      state: "used",
      usedAs: { kind: "page", id: openDay.id },
      usedAt: hoursAgo(24 * 6),
      explanation: "From the brief.",
      notes: [],
      read: [],
      usage: usage(2600, 700),
      createdAt: hoursAgo(24 * 6 + 1),
    });
  }

  const para = (words: string): PostBlock => ({ type: "text", id: blockId(), align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] } });
  await add({
    name: "A bay back in a day",
    kind: "blog_post",
    madeVia: "screen",
    brief: "How a refit can close a bay for a day, not a week: what we did at Velmora Logistics, from the call with Nina.",
    blogPost: {
      document: newPostDocument({
        headline: "A bay back in a day",
        standfirst: "How a refit planned around the pickers gave Velmora Logistics its busiest bay back early.",
        blocks: [
          para("A refit usually means a bay closed for a week. At Velmora Logistics we fitted the new racking in stages, so the pickers kept working around us."),
          { type: "heading", id: blockId(), align: "left", level: 1, content: [{ type: "text", text: "Planned around the floor" }] },
          para("We walked the bay with the shift leads first, then fitted one run at a time while the rest stayed open."),
          ...(nina && ninaWords?.ok ? [{ type: "quote" as const, id: blockId(), content: [{ type: "text" as const, text: ninaWords.words }], attribution: ninaWords.attribution, testimonialId: nina.id }] : []),
          { type: "image", id: "imgbay01", src: "", alt: "", href: "", width: 100, align: "center" },
        ],
      }),
      picture_ideas: [
        { block_id: "cover", description: "A warehouse bay with new blue racking, pickers at work beside it, morning light", shape: "card" },
        { block_id: "imgbay01", description: "A fitter bolting a beam into an upright, close up", shape: "wide" },
      ],
    },
    target: { place: "blog_post" },
    testimonialIds: nina && ninaWords?.ok ? [nina.id] : [],
    explanation: "An article from the call with Nina Hale and the brief, with her agreed words placed by the studio.",
    notes: [],
    read: [{ material_id: "cape:call/int_demoNinaHale01", kind: "call", title: "Call with Nina Hale", at: hoursAgo(24 * 5).toISOString(), url: "https://cape.larkmoor-supply.example/calls/int_demoNinaHale01" }],
    usage: usage(4200, 1100),
    createdAt: hoursAgo(3),
  });

  const [welcome] = await db.select().from(journeys).where(eq(journeys.name, "Welcome to Larkmoor")).limit(1);
  if (welcome) {
    const j = await journeyWithVersions(db, welcome.id);
    const second = j ? emailSteps(workingVersion(j)!.definition)[1] : undefined;
    if (second) {
      await add({
        name: "Welcome, part two",
        kind: "email",
        madeVia: "screen",
        brief: "How a refit goes, from the plan to the handover.",
        document: { ...blankDocument(), blocks: [heading("How a refit goes"), text("Hello {first_name}, three days ago you joined us. Here is how a refit goes, from the plan to the handover.", "We plan the aisles with you, fit over a weekend, and walk every bay before we hand it back.")], settings: { ...blankDocument().settings, preheader: "From the plan to the handover" } },
        subjects: [{ subject: "How a refit goes", preview: "From the plan to the handover" }, { subject: "What we fit, and how", preview: "Three days in" }],
        target: { place: "journey_email", journey_id: welcome.id, step_id: second.id },
        explanation: "It follows on from the welcome email without repeating it.",
        notes: [],
        read: [],
        usage: usage(3100, 520),
        createdAt: hoursAgo(4),
      });
    }
  }

  if (bay && !(await db.select({ id: studioRoutines.id }).from(studioRoutines).where(and(eq(studioRoutines.ownerId, tamsin.id), eq(studioRoutines.name, "Bay of the week, next empty week"))).limit(1)).length) {
    const [routine] = await db
      .insert(studioRoutines)
      .values({ id: newId("srt"), name: "Bay of the week, next empty week", brief: "This week's bay: what was fitted, for whom, and one thing it changed for them.", schedule: { kind: "weekly", weekday: 1, time: "08:00" }, timeZone: ZONE, makes: "post", place: { series_id: bay.id }, ownerId: tamsin.id, nextRunAt: nextWeekly(now, 1, "08:00", ZONE), lastRunAt: hoursAgo(10), createdBy: tamsin.id, createdAt: hoursAgo(24 * 20) })
      .returning();
    const runs = [
      { slot: "studio2-seed-full", outcome: "skipped" as const, reason: "series_full", at: hoursAgo(24 * 7 + 10), draftId: null },
      { slot: "studio2-seed-drafted", outcome: "drafted" as const, reason: null, at: hoursAgo(10), draftId: gapDraft },
    ];
    for (const r of runs) await db.insert(studioRuns).values({ id: newId("srn"), routineId: routine!.id, trigger: "schedule", slot: r.slot, startedAt: r.at, finishedAt: new Date(r.at.getTime() + 20_000), outcome: r.outcome, reason: r.reason, draftId: r.draftId }).onConflictDoNothing();
    if (gapDraft) await db.update(studioDrafts).set({ routineId: routine!.id }).where(eq(studioDrafts.id, gapDraft));
  }
}
