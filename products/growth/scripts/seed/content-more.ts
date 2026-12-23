import { and, eq, isNull, sql } from "drizzle-orm";
import { postFingerprint } from "@/lib/blog/fingerprint";
import { newPostDocument, type PostBlock } from "@/lib/blog/document";
import { archivePost, createBlogPost, getBlogPost } from "@/lib/blog/posts";
import { publishBlogPost, unpublishPost } from "@/lib/blog/publish";
import { blogPosts, forms, guides, pages, sites, studioRoutines } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { InlineNode, PlainInline, RichText } from "@/lib/design/document";
import { archiveForm, createForm } from "@/lib/forms/forms";
import { createGuide } from "@/lib/guides/guides";
import { PAGE_VERSION, pageSettings, type PageDocument } from "@/lib/pages/document";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { archivePage, createPage, getPage } from "@/lib/pages/pages";
import { publishPage, unpublishPage } from "@/lib/pages/publish";
import { createSite, turnOffSite } from "@/lib/sites/sites";
import { type SeedCtx, ZONE } from "./ctx";
import { picture } from "./pages";

/**
 * Run once every area has seeded (the racking guide, the blog and the site exist then). Through the
 * product's own functions, made by name, so a second run changes nothing.
 */

const DAY = 86_400_000;
const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`content seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};
const t = (text: string): InlineNode => ({ type: "text", text });
const h = (text: string): PlainInline => ({ type: "text", text });
const doc = (...words: string[]): RichText => ({ type: "doc", content: words.map((w) => ({ type: "paragraph" as const, content: [t(w)] })) });

const settings = (title: string, description: string) =>
  pageSettings({ title, description, footer: { words: "Larkmoor Supply Co., racking and storage for the trade.", privacyUrl: "https://larkmoor-supply.example/privacy", address: true } });

export async function seedContentMore(ctx: SeedCtx): Promise<void> {
  await guidePage(ctx);
  await autumnPages(ctx);
  await draftGuide(ctx);
  await secondSite(ctx);
  await oldPosts(ctx);
  await pausedRoutine(ctx);
}

async function pausedRoutine(ctx: SeedCtx): Promise<void> {
  const name = "A landing page for the month's guide";
  const [had] = await ctx.db.select({ id: studioRoutines.id }).from(studioRoutines).where(eq(studioRoutines.name, name)).limit(1);
  if (had) return;
  // Written straight in, as the studio's own seed does: the preview runs with AI off, where making a
  // routine is refused.
  await ctx.db.insert(studioRoutines).values({
    id: newId("srt"),
    name,
    brief: "A landing page for the guide we publish this month: who it is for, what is inside, and the guide block to ask for it.",
    schedule: { kind: "monthly", day: 15, time: "09:00" },
    timeZone: ZONE,
    material: { calls: false, meetings: true, pages: [] },
    ownerId: ctx.tamsin.id,
    on: false,
    makes: "page",
    lastRunAt: new Date(ctx.now.getTime() - 23 * DAY),
    createdBy: ctx.tamsin.id,
    createdAt: new Date(ctx.now.getTime() - 40 * DAY),
    updatedAt: new Date(ctx.now.getTime() - 8 * DAY),
  });
}

const named = async (ctx: SeedCtx, name: string) => (await ctx.db.select({ id: pages.id }).from(pages).where(eq(pages.name, name)).limit(1))[0] ?? null;

/** With what it drew, at `at`. */
async function livePage(ctx: SeedCtx, name: string, slug: string, document: PageDocument, at: Date): Promise<string> {
  const made = ok(await createPage(ctx.db, ctx.tamsin, { name, slug, document }), name);
  ok(await publishPage(ctx.db, ctx.tamsin, made.id, { via: "screen", fingerprint: pageFingerprint((await getPage(ctx.db, made.id))!) }), `publishing ${name}`);
  await ctx.db.execute(sql`UPDATE pages SET created_at = ${new Date(at.getTime() - DAY).toISOString()}, published_at = ${at.toISOString()}, updated_at = ${at.toISOString()} WHERE id = ${made.id}`);
  await ctx.db.execute(sql`UPDATE page_versions SET published_at = ${at.toISOString()}, made_at = ${at.toISOString()} WHERE page_id = ${made.id}`);
  return made.id;
}

async function guidePage(ctx: SeedCtx): Promise<void> {
  if (await named(ctx, "Free racking guide")) return;
  const [guide] = await ctx.db.select({ id: guides.id }).from(guides).where(and(eq(guides.name, "Racking guide 2027"), isNull(guides.archivedAt))).limit(1);
  if (!guide) return;
  const aisle = await picture(ctx, "aisle.jpg");
  await livePage(ctx, "Free racking guide", "racking-guide", {
    version: PAGE_VERSION,
    blocks: [
      { type: "hero", id: "rghero01", heading: "Plan your racking in an afternoon", text: "Eight pages from the people who fit it: bay sizes, beam loads, aisle widths and the weekly check.", image: { src: "", alt: "" }, layout: "beside", band: "accent", button: { label: "", href: "" } },
      { type: "guide", id: "rgguide1", guideId: guide.id, style: "card", showCover: true },
      { type: "spacer", id: "rgspace1", size: "large" },
      { type: "image", id: "rgimage1", src: aisle, alt: "A narrow aisle between two runs of pallet racking", href: "", width: 100, align: "center" },
    ],
    settings: settings("Free racking guide", "Eight pages on planning, loading and checking pallet racking."),
  } as PageDocument, new Date(ctx.now.getTime() - 15 * DAY));
  // As the counter keeps them (a count per day and source). Written with the page, once.
  const id = (await named(ctx, "Free racking guide"))!.id;
  for (let age = 14; age >= 0; age--) {
    const day = new Date(Date.UTC(ctx.now.getUTCFullYear(), ctx.now.getUTCMonth(), ctx.now.getUTCDate()) - age * DAY).toISOString().slice(0, 10);
    const views: Array<[string, number]> = [["larkmoor-supply.example", 9 + ((age * 7) % 6)], ["newsletter", 6 + ((age * 5) % 4)], ["google.com", 1 + Math.floor((14 - age) / 3)], ["direct", 2 + (age % 3)]];
    for (const [source, n] of views) await ctx.db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${id}, ${day}, ${source}, ${n}) ON CONFLICT (page_id, day, source) DO NOTHING`);
  }
}

async function autumnPages(ctx: SeedCtx): Promise<void> {
  if (!(await named(ctx, "Autumn open day"))) {
    const [form] = await ctx.db.select({ id: forms.id }).from(forms).where(eq(forms.name, "Autumn open day RSVP")).limit(1);
    const rsvp = form ?? ok(await createForm(ctx.db, ctx.tamsin, { name: "Autumn open day RSVP", title: "Save your place", topicIds: [ctx.topics.events], buttonLabel: "Save my place", afterMessage: "Thank you: we will see you on the 15th." }, { via: "screen" }), "the autumn RSVP");
    const id = await livePage(ctx, "Autumn open day", "autumn-open-day", {
      version: PAGE_VERSION,
      blocks: [
        { type: "heading", id: "autohead", align: "left", level: 1, content: [h("Our autumn open day, Thursday 15 October")] },
        { type: "text", id: "autotext", align: "left", content: doc("The new long-span shelving, on the showroom floor, with coffee from eight.") },
        { type: "form", id: "autoform", formId: rsvp.id, showTitle: true, style: "card" },
      ],
      settings: settings("Autumn open day", "The Columbus showroom, Thursday 15 October."),
    } as PageDocument, new Date(ctx.now.getTime() - 75 * DAY));
    ok(await unpublishPage(ctx.db, ctx.tamsin, id), "taking the autumn page down");
    const down = new Date(ctx.now.getTime() - 50 * DAY).toISOString();
    await ctx.db.execute(sql`UPDATE pages SET unpublished_at = ${down}, updated_at = ${down}, draft_updated_at = ${down} WHERE id = ${id}`);
    ok(await archiveForm(ctx.db, ctx.tamsin, rsvp.id), "putting the autumn RSVP away");
    await ctx.db.execute(sql`UPDATE forms SET created_at = ${new Date(ctx.now.getTime() - 77 * DAY).toISOString()}, archived_at = ${new Date(ctx.now.getTime() - 50 * DAY).toISOString()} WHERE id = ${rsvp.id}`);
  }
  if (!(await named(ctx, "Trade show 2025"))) {
    const id = await livePage(ctx, "Trade show 2025", "trade-show-2025", {
      version: PAGE_VERSION,
      blocks: [
        { type: "heading", id: "tshead01", align: "left", level: 1, content: [h("Find us at the Harnwick trade show, stand 41")] },
        { type: "text", id: "tstext01", align: "left", content: doc("Three days of racking demonstrations and the 2026 price book, at a show discount.") },
      ],
      settings: settings("Trade show 2025", "Stand 41 at the Harnwick trade show."),
    } as PageDocument, new Date(ctx.now.getTime() - 400 * DAY));
    ok(await archivePage(ctx.db, ctx.tamsin, id), "putting the trade show page away");
    const away = new Date(ctx.now.getTime() - 300 * DAY).toISOString();
    await ctx.db.execute(sql`UPDATE pages SET archived_at = ${away}, updated_at = ${away}, draft_updated_at = ${away} WHERE id = ${id}`);
  }
}

async function draftGuide(ctx: SeedCtx): Promise<void> {
  const [had] = await ctx.db.select({ id: guides.id }).from(guides).where(eq(guides.name, "Cold-store racking checklist")).limit(1);
  if (had) return;
  ok(
    await createGuide(ctx.db, ctx.tamsin, {
      name: "Cold-store racking checklist",
      title: "The cold-store racking checklist",
      description: "What changes below freezing: frames, fixings, beam loads and the checks to make each week.",
      buttonLabel: "Send me the checklist",
    }, { via: "screen" }),
    "the cold-store guide",
  );
}

async function secondSite(ctx: SeedCtx): Promise<void> {
  const [had] = await ctx.db.select({ id: sites.id }).from(sites).where(eq(sites.name, "Larkmoor trade portal")).limit(1);
  if (had) return;
  const made = ok(await createSite(ctx.db, ctx.tamsin, { name: "Larkmoor trade portal", origins: ["https://trade.larkmoor-supply.example"], privacyUrl: "https://larkmoor-supply.example/privacy" }, { via: "screen" }), "the trade portal");
  ok(await turnOffSite(ctx.db, ctx.tamsin, made.id), "turning the trade portal off");
  // Added after the company's own site: the feedback part reads the oldest site as the company's.
  await ctx.db.execute(sql`
    UPDATE sites SET created_at = greatest(${new Date(ctx.now.getTime() - 20 * DAY).toISOString()}::timestamptz, (SELECT max(o.created_at) FROM sites o WHERE o.id <> ${made.id}) + interval '1 day'),
      switched_off_at = ${new Date(ctx.now.getTime() - 6 * DAY).toISOString()}::timestamptz
    WHERE id = ${made.id}`);
}

async function oldPosts(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const posts: Array<{ slug: string; headline: string; standfirst: string; words: string; cover: string; live: number; then: "unpublish" | "archive"; after: number }> = [
    { slug: "harnwick-trade-show-2025", headline: "Our stand at the Harnwick trade show", standfirst: "Three days, forty demonstrations and the 2026 price book at a show discount.", words: "Thank you to everyone who came to stand 41. The show discount on the price book runs to the end of October.", cover: "team.jpg", live: 60, then: "unpublish", after: 30 },
    { slug: "holiday-hours-2025", headline: "Holiday hours 2025", standfirst: "When the yard and the counter close over the holidays, and the last day to order.", words: "The yard closes from 24 December to 2 January. Orders placed by the 19th go out before we close.", cover: "winter-floor.jpg", live: 360, then: "archive", after: 330 },
  ];
  for (const p of posts) {
    const [had] = await db.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.slug, p.slug)).limit(1);
    if (had) continue;
    const document = newPostDocument({ headline: p.headline, standfirst: p.standfirst, blocks: [{ type: "text", id: `${p.slug.slice(0, 6)}txt`, align: "left", content: doc(p.words) } as unknown as PostBlock] });
    document.head.cover = { src: await picture(ctx, p.cover), alt: p.headline, caption: "" };
    document.head.byline = { name: tamsin.name ?? "", about: "", picture: "" };
    const made = ok(await createBlogPost(db, tamsin, { document, slug: p.slug }), p.headline);
    const at = new Date(now.getTime() - p.live * DAY);
    await db.execute(sql`UPDATE blog_posts SET created_at = ${new Date(at.getTime() - DAY).toISOString()}, draft_updated_at = ${new Date(at.getTime() - DAY).toISOString()} WHERE id = ${made.id}`);
    const post = (await getBlogPost(db, made.id))!;
    ok(await publishBlogPost(db, tamsin, made.id, { via: "screen", fingerprint: postFingerprint(post) }, at), `publishing ${p.headline}`);
    const end = new Date(now.getTime() - (p.live - p.after) * DAY);
    if (p.then === "unpublish") ok(await unpublishPost(db, tamsin, made.id, end), `taking ${p.headline} down`);
    else ok(await archivePost(db, tamsin, made.id), `putting ${p.headline} away`);
    // Dated as it happened, so the lists (newest change first) open on this month's work.
    await db.execute(sql`UPDATE blog_posts SET ${p.then === "archive" ? sql`archived_at = ${end.toISOString()}, ` : sql``}updated_at = ${end.toISOString()}, draft_updated_at = ${end.toISOString()} WHERE id = ${made.id}`);
  }
}
