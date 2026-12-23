import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { ensureBlog, updateBlog } from "@/lib/blog/blog";
import { createCategory } from "@/lib/blog/categories";
import { newPostDocument, type PostBlock } from "@/lib/blog/document";
import { postFingerprint } from "@/lib/blog/fingerprint";
import { createBlogPost, postView } from "@/lib/blog/posts";
import { publishBlogPost } from "@/lib/blog/publish";
import { shareBlogPost } from "@/lib/blog/share";
import { blog as blogTable, blogCategories, blogPosts, blogPostVersions, formSignups, forms, guides, posts as socialPosts, postSignups, studioDrafts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { useDraft } from "@/lib/studio/use";
import { nextWeekly } from "@/lib/time/zones";
import { blockId, paragraphs } from "@/lib/design/document";
import { confirmSignup, recordSignup } from "@/lib/forms/signup";
import { confirmToken } from "@/lib/forms/tokens";
import { type SeedCtx, ZONE } from "./ctx";
import { picture, spread } from "./pages";

/** Through publishing's own functions, made by name, so a second run changes nothing. */

const heading = (words: string): PostBlock => ({ type: "heading", id: blockId(), align: "left", level: 1, content: [{ type: "text", text: words }] });
const text = (...lines: string[]): PostBlock => ({ type: "text", id: blockId(), align: "left", content: paragraphs(...lines) });

interface DemoPost {
  slug: string;
  headline: string;
  standfirst: string;
  cover: { file: string; alt: string };
  category: string;
  blocks: PostBlock[];
  /** Days since its draft last changed. */
  changed: number;
  /** After the block at this index. */
  guideAfter?: number;
  byAgent?: true;
  /** Live this many days ago, scheduled by Tamsin, or asked for by the agent. */
  goes?: { live: number } | { scheduled: "tuesday" } | { asked: "thursday"; note: string };
}

const POSTS: DemoPost[] = [
  {
    slug: "narrow-aisle-layout",
    headline: "How to plan a narrow-aisle layout",
    standfirst: "Three measurements decide how narrow your aisles can go: the truck's turning width, the load's depth and the height you pick from.",
    cover: { file: "aisle.jpg", alt: "A narrow aisle between two runs of pallet racking" },
    category: "Warehouse tips",
    changed: 18,
    goes: { live: 16 },
    guideAfter: 2,
    blocks: [
      text("Most warehouses we visit could hold a third more pallets without moving a wall. The space is in the aisles: wide enough for a counterbalance truck, and twice as wide as a narrow-aisle truck needs."),
      heading("Measure the truck first"),
      text("The aisle is set by the truck that works in it, not the other way round. Ask your truck supplier for the minimum aisle width with your heaviest load on the forks, then add 200 mm for the driver's comfort."),
      heading("Then the load and the height"),
      text("A deeper pallet needs a longer turn. Picking above 6 metres usually means a guided truck, with rails or a wire in the floor, and that is a different budget."),
    ],
  },
  {
    slug: "live-storage-lessons",
    headline: "What Hana's team learned moving to live storage",
    standfirst: "Lane depth, the pick face and the one thing they would do differently: a cold store's first year with gravity-fed lanes.",
    cover: { file: "cold-store.jpg", alt: "Gravity-fed pallet lanes in a cold store" },
    category: "Customer stories",
    changed: 12,
    goes: { live: 9 },
    blocks: [text("When Hana Sato's team moved their cold store to live storage, the aim was simple: first in, first out, without a driver shuffling pallets at minus twenty."), heading("Lane depth decides everything"), text("Eight pallets deep looked best on paper. Five pallets deep is what the pick rate could keep moving.")],
  },
  {
    slug: "before-winter",
    headline: "Five things to check before winter",
    standfirst: "Cold floors, wet loading bays and racking knocked in the dark: what to look at before the first frost.",
    cover: { file: "winter-floor.jpg", alt: "A warehouse floor marked out for winter, with a loading bay door half open" },
    category: "Warehouse tips",
    changed: 3,
    goes: { scheduled: "tuesday" },
    blocks: [text("Winter shows up every weak spot in a warehouse at once. Here is the list our fitters work through in November."), heading("1. The floor by the loading bay"), text("Wet tyres and a cold slab make the first metre inside the door the most slippery place in the building.")],
  },
  {
    slug: "price-book-2027",
    headline: "Trade price book 2027 is out",
    standfirst: "New prices from 1 January, two new racking ranges, and the parts we have stopped making.",
    cover: { file: "price-book.jpg", alt: "The 2027 trade price book on a counter" },
    category: "Product news",
    changed: 1,
    blocks: [text("The 2027 trade price book is ready. Prices hold until the end of December, so orders placed this month are at this year's rates.")],
  },
  {
    slug: "racking-inspections-plainly",
    headline: "Racking inspections, plainly",
    standfirst: "Who may inspect your racking, how often, and what the red, amber and green labels mean.",
    cover: { file: "inspection.jpg", alt: "An inspector checking a racking upright for damage" },
    category: "Warehouse tips",
    changed: 0.1,
    byAgent: true,
    goes: { asked: "thursday", note: "From Tuesday's call with the Columbus team." },
    blocks: [text("A racking inspection is not a formality. A bent upright carries less than half its rated load, and nobody can see that from the floor."), heading("How often"), text("Once a year by a qualified inspector, and once a week by someone on your own team who knows what to look for.")],
  },
];

const CATEGORIES = [
  { name: "Warehouse tips", description: "Layout, racking and safety, from the people who fit it." },
  { name: "Product news", description: "New ranges, price books and parts." },
  { name: "Customer stories", description: "How warehouses like yours made more room." },
];

export async function seedPosts(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const blog = await ensureBlog(db, tamsin);
  if (!blog.description) {
    const [newsletter] = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.name, "Newsletter sign-up"), isNull(forms.archivedAt))).limit(1);
    const done = await updateBlog(
      db,
      tamsin,
      {
        name: "Larkmoor Supply Co. blog",
        description: "Warehouse layout, racking and packing, from the people who fit it.",
        look: { footer: { privacyUrl: "https://larkmoor-supply.example/privacy" } },
        ...(newsletter ? { endFormId: newsletter.id } : {}),
      },
      { via: "screen" },
    );
    if ("error" in done) throw new Error(`seed: the blog: ${done.error}`);
  }
  const ids = new Map<string, string>();
  for (const c of CATEGORIES) {
    const [found] = await db.select({ id: blogCategories.id }).from(blogCategories).where(and(eq(blogCategories.name, c.name), isNull(blogCategories.archivedAt))).limit(1);
    if (found) {
      ids.set(c.name, found.id);
      continue;
    }
    const made = await createCategory(db, tamsin, { ...c, inMenu: true });
    if ("error" in made) throw new Error(`seed: ${c.name}: ${made.error}`);
    ids.set(c.name, made.id);
  }
  const [racking] = await db.select({ id: guides.id }).from(guides).where(and(eq(guides.name, "Racking guide 2027"), isNull(guides.archivedAt))).limit(1);
  for (const p of POSTS) {
    const [found] = await db.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.slug, p.slug)).limit(1);
    if (found) continue;
    const blocks = [...p.blocks];
    if (p.guideAfter !== undefined && racking) blocks.splice(p.guideAfter + 1, 0, { type: "guide", id: blockId(), guideId: racking.id, style: "card", showCover: true } as PostBlock);
    const doc = newPostDocument({ headline: p.headline, standfirst: p.standfirst, blocks });
    doc.head.cover = { src: await picture(ctx, p.cover.file), alt: p.cover.alt, caption: "" };
    doc.head.byline = { name: p.byAgent ? "" : tamsin.name ?? "", about: "", picture: "" };
    doc.head.categoryIds = [ids.get(p.category)!];
    // The agent's post was drafted in the studio and made a post through the studio's own use; Tamsin's are
    // written by hand.
    let made: { id: string } | { error: string };
    if (p.byAgent) {
      const [draft] = await db
        .insert(studioDrafts)
        .values({ id: newId("sdr"), kind: "blog_post", name: p.headline, madeFor: ctx.agent.id, madeBy: ctx.agent.id, madeVia: "tool", how: "ai", brief: p.goes && "note" in p.goes ? p.goes.note : p.headline, blogPost: { document: doc, picture_ideas: [] }, target: { place: "blog_post" }, explanation: "An article from the call's notes." })
        .returning();
      const used = await useDraft(db, ctx.agent, draft!.id, { as: "blog_post", slug: p.slug });
      made = "error" in used ? used : { id: used.target.id };
    } else made = await createBlogPost(db, tamsin, { document: doc, slug: p.slug });
    if ("error" in made) throw new Error(`seed: ${p.headline}: ${made.error}`);
    const at = new Date(ctx.now.getTime() - p.changed * 86_400_000).toISOString();
    await db.execute(sql`UPDATE blog_posts SET created_at = ${at}, draft_updated_at = ${at}, updated_at = ${at} WHERE id = ${made.id}`);
  }
  // Each post once: one with any version already went through here.
  const after = new Date(ctx.now.getTime() + 3_600_000);
  // A Thursday far enough ahead that it is still ahead two weeks on: it waits for a person all that time.
  const time = { tuesday: nextWeekly(after, 2, "09:00", ZONE), thursday: nextWeekly(new Date(after.getTime() + 15 * 86_400_000), 4, "09:00", ZONE) };
  for (const p of POSTS) {
    if (!p.goes) continue;
    const [post] = await db.select().from(blogPosts).where(eq(blogPosts.slug, p.slug)).limit(1);
    if (!post) continue;
    const [{ n }] = await db.select({ n: count() }).from(blogPostVersions).where(eq(blogPostVersions.postId, post.id));
    if (Number(n) > 0) continue;
    const g = p.goes;
    const done =
      "live" in g
        ? await publishBlogPost(db, tamsin, post.id, { via: "screen", fingerprint: postFingerprint(post) }, new Date(ctx.now.getTime() - g.live * 86_400_000))
        : "scheduled" in g
          ? await publishBlogPost(db, tamsin, post.id, { via: "screen", fingerprint: postFingerprint(post), at: time.tuesday, zone: ZONE }, ctx.now)
          : await publishBlogPost(db, ctx.agent, post.id, { via: "tool", at: time[g.asked], zone: ZONE, note: g.note }, ctx.now);
    if ("error" in done) throw new Error(`seed: ${p.headline}: ${done.error}`);
  }
  await seedReaders(ctx);
  await seedShared(ctx);
  await seedGuideRequests(ctx);
}

/**
 * `./blog-guides.ts` seeds these before the post exists: those since it went live name it, so its record
 * counts them. Once.
 */
async function seedGuideRequests(ctx: SeedCtx): Promise<void> {
  const { db } = ctx;
  const [post] = await db.select({ id: blogPosts.id, at: blogPosts.firstPublishedAt }).from(blogPosts).where(eq(blogPosts.slug, "narrow-aisle-layout")).limit(1);
  if (!post?.at) return;
  await db.execute(
    sql`UPDATE guide_requests SET via = via || ${JSON.stringify({ id: post.id })}::jsonb WHERE via->>'kind' = 'post' AND NOT via ? 'id' AND created_at >= ${post.at.toISOString()}`,
  );
}

const DAY = 86_400_000;
const pick = (key: string, n: number) => [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;
/** Midnight UTC `age` days before `now`. */
const dayStart = (now: Date, age: number) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - age * DAY;

/** Index 0 is the day it went live. */
const SHAPES: Record<string, (i: number) => number> = {
  "linkedin.com": (i) => Math.pow(0.78, i) + 0.03,
  newsletter: (i) => (i < 2 ? 0.05 : Math.pow(0.7, i - 2) + 0.02),
  "google.com": (i) => 0.2 + i * 0.12,
  direct: (i) => 1 + pick(`direct:${i}`, 5) / 10,
};
const READERS: Array<{ slug: string; live: number; sources: Array<[string, number]>; signups: number; unconfirmed: number }> = [
  { slug: "narrow-aisle-layout", live: 16, sources: [["linkedin.com", 820], ["newsletter", 510], ["google.com", 330], ["direct", 180]], signups: 9, unconfirmed: 2 },
  { slug: "live-storage-lessons", live: 9, sources: [["linkedin.com", 260], ["newsletter", 190], ["direct", 70]], signups: 3, unconfirmed: 1 },
];
const OTHER_READS: Array<{ target: "index" | "Warehouse tips"; views: number }> = [
  { target: "index", views: 236 },
  { target: "Warehouse tips", views: 84 },
];

async function writeViews(db: Db, now: Date, target: string, days: number, sources: Array<[string, number]>) {
  for (const [source, total] of sources) {
    const perDay = spread(total, Array.from({ length: days + 1 }, (_, i) => (SHAPES[source] ?? SHAPES.direct!)(i)));
    for (let i = 0; i <= days; i++) {
      if (!perDay[i]) continue;
      const day = new Date(dayStart(now, days - i)).toISOString().slice(0, 10);
      await db.execute(sql`INSERT INTO blog_visits (target, day, source, views) VALUES (${target}, ${day}, ${source}, ${perDay[i]}) ON CONFLICT (target, day, source) DO UPDATE SET views = EXCLUDED.views`);
    }
  }
}

const FIRST = ["Abel", "Bea", "Cyrus", "Dina", "Emre", "Fern", "Gus", "Hana", "Ivo", "Jada", "Kit", "Lena"];
const LAST = ["Achebe", "Brandt", "Cole", "Drummond", "Evans", "Foley", "Grant", "Holm", "Ito", "Jarvis"];
const FIRMS = ["Ashdown Logistics", "Birchwood Foods", "Cobalt Cold Store", "Dale Pallets", "Eastgate Distribution"];

/**
 * Each sign-up goes through the one path the form posts (`recordSignup` naming the post). A post that
 * has sign-ups already is left as it is.
 */
async function seedReaders(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const [b] = await db.select({ endFormId: blogTable.endFormId }).from(blogTable).limit(1);
  const [form] = b?.endFormId ? await db.select().from(forms).where(eq(forms.id, b.endFormId)).limit(1) : [];
  for (const r of READERS) {
    const [post] = await db.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.slug, r.slug)).limit(1);
    if (!post) continue;
    await writeViews(db, now, post.id, r.live, r.sources);
    if (!form) continue;
    const [{ n }] = await db.select({ n: count() }).from(postSignups).where(eq(postSignups.postId, post.id));
    if (Number(n) > 0) continue;
    const made: Array<{ id: string; age: number; confirmed: boolean }> = [];
    for (let i = 0; i < r.signups; i++) {
      const key = `${r.slug}:${i}`;
      const first = FIRST[pick(`first:${key}`, FIRST.length)]!;
      const last = LAST[pick(`last:${key}`, LAST.length)]!;
      const firm = FIRMS[pick(`firm:${key}`, FIRMS.length)]!;
      const values = new FormData();
      values.set("email", `${first}.${last}.b${i}@${firm.toLowerCase().replace(/[^a-z]+/g, "")}.example`.toLowerCase());
      values.set("first_name", first);
      values.set("topic", ctx.topics.newsletter);
      values.set("consent", "yes");
      values.set("post", post.id);
      const answer = await recordSignup(db, form, { values, ip: `203.0.113.${40 + i}`, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", page: "post" });
      if (answer.kind !== "done") throw new Error(`seed: a sign-up through ${r.slug}: ${answer.kind}`);
      const [row] = await db.select({ id: formSignups.id }).from(formSignups).where(eq(formSignups.formId, form.id)).orderBy(sql`created_at DESC`).limit(1);
      // Most came in the first days, as the readers did; the last ones unconfirmed.
      if (row) made.push({ id: row.id, age: r.live - Math.min(r.live, Math.floor((i * i) / Math.max(1, r.signups - 1))), confirmed: i < r.signups - r.unconfirmed });
    }
    const atOf = (m: { id: string; age: number }) => {
      const day = dayStart(now, m.age);
      return new Date(Math.max(day, Math.min(day + (9 + pick(`hour:${m.id}`, 9)) * 3_600_000, now.getTime() - (5 + pick(`ago:${m.id}`, 30)) * 60_000)));
    };
    // Dated back before they are confirmed: the confirmation records the sign-up's touch at the sign-up's
    // own time.
    for (const m of made) await db.update(formSignups).set({ createdAt: atOf(m) }).where(eq(formSignups.id, m.id));
    for (const m of made.filter((x) => x.confirmed)) {
      const [s] = await db.select().from(formSignups).where(eq(formSignups.id, m.id)).limit(1);
      if (s?.expiresAt) await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()));
    }
    if (made.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made.map((m) => m.id)}`);
    for (const m of made) {
      const at = atOf(m);
      const confirmedAt = new Date(Math.min(at.getTime() + (4 + pick(`wait:${m.id}`, 90)) * 60_000, now.getTime()));
      await db
        .update(formSignups)
        .set({ createdAt: at, lastMailedAt: at, expiresAt: new Date(at.getTime() + 7 * DAY), ...(m.confirmed ? { confirmedAt } : {}) })
        .where(eq(formSignups.id, m.id));
      await db.update(postSignups).set({ createdAt: at }).where(eq(postSignups.signupId, m.id));
    }
  }
  const [narrow] = await db.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.slug, READERS[0]!.slug)).limit(1);
  if (!narrow) return;
  for (const o of OTHER_READS) {
    const [category] = o.target === "index" ? [{ id: "index" }] : await db.select({ id: blogCategories.id }).from(blogCategories).where(eq(blogCategories.name, o.target)).limit(1);
    if (category) await writeViews(db, now, category.id, READERS[0]!.live, [["direct", Math.round(o.views * 0.4)], ["google.com", o.views - Math.round(o.views * 0.4)]]);
  }
}

async function seedShared(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const [post] = await db.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.slug, "before-winter")).limit(1);
  const view = post ? await postView(db, post.id) : null;
  if (!view?.scheduled) return;
  const [already] = await db.select({ id: socialPosts.id }).from(socialPosts).where(sql`${socialPosts.link}->>'url' = ${view.address}`).limit(1);
  if (already) return;
  const done = await shareBlogPost(db, tamsin, view.post.id, ctx.now);
  if ("error" in done) throw new Error(`seed: sharing ${view.post.headline}: ${done.error}`);
}
