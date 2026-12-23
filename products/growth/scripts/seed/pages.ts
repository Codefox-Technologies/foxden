import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { formSignups, forms, images, pageDomains, pages, shortLinks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { InlineNode, PlainInline, RichText } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { createForm, type FormRow } from "@/lib/forms/forms";
import { confirmSignup, recordSignup } from "@/lib/forms/signup";
import { confirmToken, startStamp } from "@/lib/forms/tokens";
import { PAGE_VERSION, pageSettings, type PageColumnChild, type PageDocument } from "@/lib/pages/document";
import { createShortLink } from "@/lib/pages/links";
import { countParts, type Device } from "@/lib/pages/link-parts";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { createPage, getPage, updatePage } from "@/lib/pages/pages";
import { publishPage } from "@/lib/pages/publish";
import { VARIANT_FIELD } from "@/lib/pages/assignment";
import { publishSiteMenu, setSiteMenu } from "@/lib/pages/menus";
import { createPageTest, promotePageTestVariant, startPageTest, testFingerprint, updatePageTestVariant } from "@/lib/pages/tests";
import type { SeedCtx } from "./ctx";

/**
 * Made by name so a second run changes nothing. It relies on release 1's pictures and topics, and the
 * demo's photographs (`./photos`).
 */

const t = (text: string): InlineNode => ({ type: "text", text });
const h = (text: string): PlainInline => ({ type: "text", text });
const p = (...content: InlineNode[]) => ({ type: "paragraph" as const, content });
const doc = (...content: RichText["content"]): RichText => ({ type: "doc", content });

export function openDayDocument(input: { formId: string; pictures: { openDay: string; aisle: string; stool: string; team: string } }): PageDocument {
  const { openDay, aisle, stool, team } = input.pictures;
  const column = (id: string, src: string, alt: string, heading: string, words: string): { blocks: PageColumnChild[] } => ({
    blocks: [
      { type: "image", id: `${id}img`, src, alt, href: "", width: 100, align: "center" },
      { type: "heading", id: `${id}head`, align: "left", level: 2, content: [h(heading)] },
      { type: "text", id: `${id}text`, align: "left", content: doc(p(t(words))) },
    ],
  });
  return {
    version: PAGE_VERSION,
    blocks: [
      {
        type: "hero",
        id: "openhero",
        heading: "Our spring open day",
        text: "Thursday 19 March at the Columbus showroom, 10am to 4pm. New racking, trade prices on the day, and coffee on us.",
        image: { src: openDay, alt: "People with coffee among the racking at the Columbus showroom's open day" },
        layout: "behind",
        band: "accent",
        button: { label: "Save your place", href: "#openform" },
      },
      { type: "heading", id: "openwhat", align: "left", level: 2, content: [h("What is on")] },
      {
        type: "text",
        id: "openlist",
        align: "left",
        content: doc({
          type: "bulletList",
          content: ["The new Ridgeway racking, built and loaded so you can see what it holds", "Half-hour layout clinics: bring a sketch of your stockroom", "Trade prices on everything ordered on the day"].map((item) => ({
            type: "listItem" as const,
            content: [p(t(item))],
          })),
        }),
      },
      {
        type: "columns",
        id: "opencols",
        columns: [
          column("cola", aisle, "A long aisle of tall racking, loaded with pallets", "Racking", "Three heights and two depths, from one bay to a whole wall."),
          column("colb", stool, "The Ridgeway stool: a padded seat, a footrest and five wheels", "Seating", "The Ridgeway stool and the bench that goes with it."),
          column("colc", team, "Larkmoor's fitters in the warehouse", "Layouts", "How Velmora fitted a third more stock into the same floor."),
        ],
      },
      { type: "quote", id: "openquote", content: [t("We sorted a whole aisle's layout in one afternoon.")], attribution: "Nina Hale, Velmora Logistics" },
      { type: "heading", id: "opensave", align: "left", level: 2, content: [h("Save your place")] },
      { type: "form", id: "openform", formId: input.formId, showTitle: false, style: "card" },
      { type: "heading", id: "openthere", align: "left", level: 2, content: [h("Getting there")] },
      { type: "text", id: "opentrip", align: "left", content: doc(p(t("1180 Haldane Avenue, Columbus, Ohio 43215")), p(t("Free parking behind the showroom. The 7 bus stops at the corner; we are a ten-minute walk from the station."))) },
    ],
    settings: pageSettings({
      title: "Spring open day at the Columbus showroom",
      description: "Thursday 19 March, 10am to 4pm: new racking, layout clinics and trade prices on the day.",
      image: openDay,
      footer: { words: "Larkmoor Supply Co. sells racking, seating and storage to trade customers across the Midwest.", privacyUrl: "https://larkmoor-supply.example/privacy", address: true },
    }),
  };
}

function checklistDocument(picture: string): PageDocument {
  return {
    version: PAGE_VERSION,
    blocks: [
      {
        type: "hero",
        id: "winthero",
        heading: "Your winter racking checklist",
        text: "Cold stockrooms are hard on racking. Six checks, ten minutes each, before the first frost.",
        image: { src: picture, alt: "A fitter in a hi-vis vest checking a racking upright" },
        layout: "beside",
        band: "tint",
        button: { label: "Get the next checklist by email", href: "https://larkmoor-supply.example/newsletter" },
      },
      {
        type: "text",
        id: "wintlist",
        align: "left",
        content: doc({
          type: "orderedList",
          content: [
            "Look for rust where uprights meet the floor.",
            "Check every beam lock is seated.",
            "Move the heaviest loads to the lowest beams.",
            "Clear ice and grit from the aisle floor.",
            "Re-tighten floor anchors after a cold snap.",
            "Note any damage and send us a photo.",
          ].map((item) => ({ type: "listItem" as const, content: [p(t(item))] })),
        }),
      },
      { type: "quote", id: "wintquote", content: [t("The beam locks were the one thing we never checked.")], attribution: "Lucas Brandt, Harnwick Events" },
    ],
    settings: pageSettings({ title: "Winter racking checklist", description: "Six checks to make before the first frost.", image: picture, footer: { words: "", privacyUrl: "https://larkmoor-supply.example/privacy", address: true } }),
  };
}

const FIRST = ["Amara", "Ben", "Chloe", "Dev", "Elif", "Finn", "Grace", "Hugo", "Isla", "Jonas", "Kaia", "Leo", "Maya", "Noor", "Owen", "Priya", "Quinn", "Rosa", "Sami", "Tess", "Uma", "Viktor", "Wren", "Yusuf", "Zara"];
const LAST = ["Abbott", "Barros", "Chen", "Dunmore", "Ekwueme", "Fairley", "Gallo", "Hart", "Iqbal", "Jensen", "Kowal", "Lindqvist", "Moreau", "Nakamura", "Okafor", "Pryce", "Quayle", "Rossi", "Sandoval", "Tran"];
const FIRMS = ["Brightwater Events", "Calder Joinery", "Dunmore Wholesale", "Elmstead Garden Centre", "Fairway Print", "Greyfield Storage", "Holloway Hardware", "Ironbridge Cycles"];
/** The same on a second run. */
const pick = (key: string, n: number) => [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;

/** Whole numbers that add up to `total` exactly (the largest remainders round up). */
export function spread(total: number, weights: readonly number[]): number[] {
  const all = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (total * w) / all);
  const out = raw.map(Math.floor);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const short = total - out.reduce((a, b) => a + b, 0);
  for (let k = 0; k < short; k++) out[order[k]![1]]! += 1;
  return out;
}

const DAY = 86_400_000;
/** Index 0 is 20 days ago, index 20 today. */
const LIVE_DAYS = 21;
const ageOf = (i: number) => LIVE_DAYS - 1 - i;
/** Midnight UTC `age` days before `now`. */
const dayStart = (now: Date, age: number) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - age * DAY;

/** Per source and day: 1,184 in all. */
function openDayCounts(): Array<[string, number[]]> {
  const after = (start: number, decay: number) => Array.from({ length: LIVE_DAYS }, (_, i) => (ageOf(i) > start ? 0 : Math.pow(decay, start - ageOf(i)) + 0.04));
  const flat = Array.from({ length: LIVE_DAYS }, (_, i) => 1 + pick(`direct:${i}`, 5) / 10);
  return [
    ["newsletter", spread(702, after(18, 0.72))],
    ["open-day", spread(211, after(14, 0.9))],
    ["linkedin.com", spread(143, after(10, 0.66))],
    ["direct", spread(128, flat)],
  ];
}

const UNCONFIRMED = new Set([2, 7, 12, 17, 22, 27, 32, 37, 42, 47, 51]);

/**
 * Each through the one sign-up path (`recordSignup`, as a page's form block posts), on the days its
 * views came; the confirmation emails are not sent again.
 */
export async function openDaySignups(ctx: Pick<SeedCtx, "db" | "now">, form: FormRow, pageId: string): Promise<void> {
  const { db, now } = ctx;
  const counts = openDayCounts();
  const perDay = spread(52, Array.from({ length: LIVE_DAYS }, (_, i) => counts.reduce((n, [, c]) => n + c[i]!, 0)));
  const ages = perDay.flatMap((n, i) => Array.from({ length: n }, () => ageOf(i)));
  const made: Array<{ id: string; age: number; confirmed: boolean }> = [];
  for (let i = 0; i < 52; i++) {
    const first = FIRST[pick(`page-first:${i}`, FIRST.length)]!;
    const last = LAST[pick(`page-last:${i}`, LAST.length)]!;
    const firm = FIRMS[pick(`page-firm:${i}`, FIRMS.length)]!;
    const email = `${first}.${last}.${i}@${firm.toLowerCase().replace(/[^a-z]+/g, "")}.example`.toLowerCase();
    const values = new FormData();
    values.set("email", email);
    values.set("first_name", first);
    if (pick(`page-co:${i}`, 3) > 0) values.set("company", firm);
    values.set("consent", "yes");
    values.set("page", pageId);
    values.set("started", startStamp(form.id, Date.now() - 45_000));
    await recordSignup(db, form, { values, ip: `198.51.100.${20 + i}`, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", page: "page" });
    const [row] = await db.select({ id: formSignups.id }).from(formSignups).where(eq(formSignups.formId, form.id)).orderBy(sql`created_at DESC`).limit(1);
    if (!row) continue;
    made.push({ id: row.id, age: ages[i]!, confirmed: !UNCONFIRMED.has(i) });
  }
  // In working hours on its day; today's no later than a few minutes ago.
  const atOf = (m: { id: string; age: number }) => {
    const day = dayStart(now, m.age);
    return new Date(Math.max(day, Math.min(day + (8 + pick(`page-hour:${m.id}`, 10)) * 3_600_000 + pick(`page-min:${m.id}`, 60) * 60_000, now.getTime() - (5 + pick(`page-ago:${m.id}`, 30)) * 60_000)));
  };
  // Dated back before they are confirmed: the confirmation records each sign-up's touch at the sign-up's
  // own time.
  for (const m of made) await db.update(formSignups).set({ createdAt: atOf(m) }).where(eq(formSignups.id, m.id));
  for (const m of made.filter((x) => x.confirmed)) {
    const [s] = await db.select().from(formSignups).where(eq(formSignups.id, m.id)).limit(1);
    if (s?.expiresAt) await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()));
  }
  if (made.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made.map((m) => m.id)}`);
  for (const m of made) {
    const at = atOf(m);
    const confirmedAt = new Date(Math.min(at.getTime() + (5 + pick(`page-wait:${m.id}`, 120)) * 60_000, now.getTime()));
    await db
      .update(formSignups)
      .set({ createdAt: at, lastMailedAt: at, expiresAt: new Date(at.getTime() + 7 * DAY), ...(m.confirmed ? { confirmedAt } : {}) })
      .where(eq(formSignups.id, m.id));
    await db.execute(sql`UPDATE page_signups SET created_at = ${at.toISOString()} WHERE signup_id = ${m.id}`);
  }
}

/** As the counter keeps them: a count per day and source, nothing else. */
export async function openDayViews(ctx: Pick<SeedCtx, "db" | "now">, pageId: string): Promise<void> {
  for (const [source, perDay] of openDayCounts()) {
    for (let i = 0; i < LIVE_DAYS; i++) {
      if (!perDay[i]) continue;
      const day = new Date(dayStart(ctx.now, ageOf(i))).toISOString().slice(0, 10);
      await ctx.db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${pageId}, ${day}, ${source}, ${perDay[i]}) ON CONFLICT (page_id, day, source) DO UPDATE SET views = EXCLUDED.views`);
    }
  }
}

export async function picture(ctx: SeedCtx, original: string): Promise<string> {
  const [row] = await ctx.db.select({ name: images.name }).from(images).where(eq(images.originalName, original)).limit(1);
  return row ? imagePath(row.name) : "";
}

async function pageNamed(ctx: SeedCtx, name: string) {
  const [row] = await ctx.db.select().from(pages).where(eq(pages.name, name)).limit(1);
  return row ?? null;
}

export async function seedPages(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  // Not pointing here yet: the preview cannot resolve it.
  const [domain] = await db.select({ id: pageDomains.id }).from(pageDomains).where(and(eq(pageDomains.host, "go.larkmoor-supply.example"), isNull(pageDomains.removedAt))).limit(1);
  if (!domain) {
    const id = newId("pdm");
    const added = new Date(ctx.now.getTime() - 6 * 86_400_000);
    await db.insert(pageDomains).values({ id, host: "go.larkmoor-supply.example", state: "pending", checkDetail: "It does not resolve yet: DNS can take an hour to show a new record.", checkedAt: new Date(ctx.now.getTime() - 5 * 3_600_000), addedBy: tamsin.id, createdAt: added });
    await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "page_domain.added", targetType: "page_domain", targetId: id });
    await db.execute(sql`UPDATE audit_events SET at = ${added.toISOString()} WHERE action = 'page_domain.added' AND target_id = ${id}`);
  }
  // A made-up address the demo sets as pointing here.
  const [linksAt] = await db.select({ id: pageDomains.id }).from(pageDomains).where(and(eq(pageDomains.host, "l.larkmoor-supply.example"), isNull(pageDomains.removedAt))).limit(1);
  if (!linksAt) {
    const id = newId("pdm");
    const added = new Date(ctx.now.getTime() - 4 * 86_400_000);
    await db.insert(pageDomains).values({ id, host: "l.larkmoor-supply.example", serves: "links", state: "ready", checkDetail: "Demo: a made-up address, set as pointing at this server by the demo.", checkedAt: new Date(ctx.now.getTime() - 2 * 3_600_000), addedBy: tamsin.id, createdAt: added });
    await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "page_domain.added", targetType: "page_domain", targetId: id });
    await db.execute(sql`UPDATE audit_events SET at = ${added.toISOString()} WHERE action = 'page_domain.added' AND target_id = ${id}`);
  }
  let [rsvp] = await db.select().from(forms).where(eq(forms.name, "Open day RSVP")).limit(1);
  if (!rsvp) {
    const made = await createForm(db, tamsin, {
      name: "Open day RSVP",
      title: "Save your place at the open day",
      buttonLabel: "Save my place",
      topicIds: [ctx.topics.events],
      fields: [
        { field: "first_name", label: "First name", required: true },
        { field: "company", label: "Company", required: false },
      ],
      afterMessage: "See you on the day. We will send a reminder the week before.",
      confirm: true,
    }, { via: "screen" });
    if ("error" in made) throw new Error(`seed: Open day RSVP: ${made.error}`);
    rsvp = made;
  }
  const pictures = { openDay: await picture(ctx, "open-day.jpg"), aisle: await picture(ctx, "aisle.jpg"), stool: await picture(ctx, "stool.jpg"), team: await picture(ctx, "team.jpg") };
  const inspection = await picture(ctx, "inspection.jpg");
  const priceBook = await picture(ctx, "price-book.jpg");

  if (!(await pageNamed(ctx, "Spring open day"))) {
    // A page is not opened before it is live, so version 1 went live 21 days ago and version 2 four days
    // ago.
    const full = openDayDocument({ formId: rsvp.id, pictures });
    const first = { ...full, blocks: full.blocks.filter((b) => !["openquote", "openthere", "opentrip"].includes(b.id)) };
    const made = await createPage(db, tamsin, { name: "Spring open day", slug: "spring-open-day", document: first });
    if ("error" in made) throw new Error(`seed: Spring open day: ${made.error}`);
    // Publish carries what her page drew, as the screen's does.
    const drawn = async () => pageFingerprint((await getPage(db, made.id))!);
    const v1 = await publishPage(db, tamsin, made.id, { via: "screen", fingerprint: await drawn() });
    if ("error" in v1) throw new Error(`seed: Spring open day, version 1: ${v1.error}`);
    const changed = await updatePage(db, tamsin, made.id, { document: full });
    if ("error" in changed) throw new Error(`seed: Spring open day: ${changed.error}`);
    const v2 = await publishPage(db, tamsin, made.id, { via: "screen", fingerprint: await drawn() });
    if ("error" in v2) throw new Error(`seed: Spring open day, version 2: ${v2.error}`);
    const ago = (days: number) => new Date(ctx.now.getTime() - days * 86_400_000).toISOString();
    await db.execute(sql`UPDATE page_versions SET made_at = ${ago(21.2)}, published_at = ${ago(21)} WHERE id = ${v1.version.id}`);
    await db.execute(sql`UPDATE page_versions SET made_at = ${ago(4)}, published_at = ${ago(4)} WHERE id = ${v2.version.id}`);
    await db.execute(sql`UPDATE pages SET created_at = ${ago(23)}, published_at = ${ago(4)}, draft_updated_at = ${ago(4)}, updated_at = ${ago(4)} WHERE id = ${made.id}`);
    await openDaySignups(ctx, rsvp, made.id);
    await openDayViews(ctx, made.id);
  }
  if (!(await pageNamed(ctx, "Winter racking checklist"))) {
    const made = await createPage(db, ctx.agent, { name: "Winter racking checklist", slug: "winter-racking-checklist", document: checklistDocument(inspection) });
    if ("error" in made) throw new Error(`seed: Winter racking checklist: ${made.error}`);
    const asked = await publishPage(db, ctx.agent, made.id, { via: "tool", note: "Drafted from Tuesday's call notes. Publish when you are happy with the wording." });
    if ("error" in asked) throw new Error(`seed: Winter racking checklist: ${asked.error}`);
    const twoHours = new Date(ctx.now.getTime() - 2 * 3_600_000).toISOString();
    await db.execute(sql`UPDATE page_versions SET made_at = ${twoHours}, asked_at = ${twoHours} WHERE id = ${asked.version.id}`);
    await db.execute(sql`UPDATE pages SET created_at = ${new Date(ctx.now.getTime() - 3 * 3_600_000).toISOString()}, updated_at = ${twoHours} WHERE id = ${made.id}`);
  }
  if (!(await pageNamed(ctx, "Trade price book 2027"))) {
    const made = await createPage(db, tamsin, { name: "Trade price book 2027", starter: "announcement" });
    if ("error" in made) throw new Error(`seed: Trade price book 2027: ${made.error}`);
    const draft = structuredClone(made.draft);
    const hero = draft.blocks.find((b) => b.type === "hero");
    if (hero && hero.type === "hero") {
      hero.heading = "The 2027 trade price book is here";
      hero.text = "Every rack, stool and shelf we sell, with trade prices that hold until the end of March.";
      hero.image = { src: priceBook, alt: "The 2027 trade price book on a desk beside two coffees" };
      hero.layout = "beside";
    }
    await db.update(pages).set({ draft, updatedAt: new Date(ctx.now.getTime() - 2 * 86_400_000) }).where(eq(pages.id, made.id));
  }
  if (!(await pageNamed(ctx, "Winter stockroom webinar"))) {
    const made = await createPage(db, tamsin, { name: "Winter stockroom webinar", starter: "webinar" });
    if ("error" in made) throw new Error(`seed: Winter stockroom webinar: ${made.error}`);
    await db.update(pages).set({ updatedAt: new Date(ctx.now.getTime() - 86_400_000) }).where(eq(pages.id, made.id));
  }
  await seedPagesDepth(ctx, { team: pictures.team, aisle: pictures.aisle });
  await seedRunningTest(ctx);
  await seedShortLinks(ctx);
}

export const RUNNING_TEST = { name: "Say the price up front", days: 9, views: { A: 196, B: 208 }, signups: { A: 3, B: 4 } } as const;

/** Split evenly and promoted by nobody, not even itself. Made by name: a second run changes nothing. */
export async function seedRunningTest(ctx: SeedCtx): Promise<string | null> {
  const { db, tamsin, now } = ctx;
  const [had] = (await db.execute(sql`SELECT id FROM page_tests WHERE name = ${RUNNING_TEST.name} LIMIT 1`)) as unknown as Array<{ id: string }>;
  if (had) return had.id;
  const welcome = await pageNamed(ctx, "Larkmoor Supply");
  if (!welcome) return null;
  const made = await createPageTest(db, tamsin, welcome.id, { name: RUNNING_TEST.name, autoPromote: false });
  if ("error" in made) throw new Error(`seed: the running test: ${made.error}`);
  const document = structuredClone((await getPage(db, welcome.id))!.draft) as PageDocument;
  const head = document.blocks.find((x) => x.type === "heading");
  if (head && head.type === "heading") head.content = [h("Racking fitted in a day, from $480 a bay")];
  const b = await updatePageTestVariant(db, tamsin, made.test.id, "B", { document, label: "Price up front" });
  if ("error" in b) throw new Error(`seed: the running test: ${b.error}`);
  const started = await startPageTest(db, tamsin, made.test.id, { via: "screen", fingerprint: testFingerprint(b, "start") });
  if ("error" in started) throw new Error(`seed: the running test: ${started.error}`);
  const variants = Object.fromEntries(started.view.variants.map((v) => [v.letter, v.id])) as Record<"A" | "B", string>;
  for (const letter of ["A", "B"] as const) {
    const perDay = spread(RUNNING_TEST.views[letter], Array.from({ length: RUNNING_TEST.days }, (_, i) => 1 + pick(`running-${letter}:${i}`, 6) / 10));
    for (let i = 0; i < RUNNING_TEST.days; i++) {
      const day = new Date(dayStart(now, RUNNING_TEST.days - 1 - i)).toISOString().slice(0, 10);
      await db.execute(sql`INSERT INTO page_test_days (test_id, variant_id, day, views) VALUES (${made.test.id}, ${variants[letter]}, ${day}, ${perDay[i]})`);
      await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${welcome.id}, ${day}, 'direct', ${perDay[i]}) ON CONFLICT (page_id, day, source) DO UPDATE SET views = page_visits.views + EXCLUDED.views`);
    }
  }
  const [form] = await db.select().from(forms).where(eq(forms.name, "Newsletter sign-up")).limit(1);
  if (form) {
    const made_: Array<{ id: string; age: number }> = [];
    for (const letter of ["A", "B"] as const) {
      for (let i = 0; i < RUNNING_TEST.signups[letter]; i++) {
        const first = FIRST[pick(`running-first:${letter}${i}`, FIRST.length)]!;
        const last = LAST[pick(`running-last:${letter}${i}`, LAST.length)]!;
        const firm = FIRMS[pick(`running-firm:${letter}${i}`, FIRMS.length)]!;
        const values = new FormData();
        values.set("email", `${first}.${last}.r${letter}${i}@${firm.toLowerCase().replace(/[^a-z]+/g, "")}.example`.toLowerCase());
        values.set("first_name", first);
        values.set("topic", ctx.topics.newsletter);
        values.set("consent", "yes");
        values.set("page", welcome.id);
        values.set(VARIANT_FIELD, variants[letter]);
        values.set("started", startStamp(form.id, Date.now() - 45_000));
        await recordSignup(db, form, { values, ip: `198.51.100.${200 + made_.length}`, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", page: "page" });
        const [row] = await db.select({ id: formSignups.id }).from(formSignups).where(eq(formSignups.formId, form.id)).orderBy(sql`created_at DESC`).limit(1);
        if (row) made_.push({ id: row.id, age: 1 + pick(`running-age:${letter}${i}`, RUNNING_TEST.days - 2) });
      }
    }
    if (made_.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made_.map((m) => m.id)}`);
    for (const m of made_) {
      const at = new Date(dayStart(now, m.age) + (9 + pick(`running-hour:${m.id}`, 8)) * 3_600_000);
      // The newsletter asks for a confirming click, and a test counts confirmed ones.
      const [s] = await db.select({ id: formSignups.id, state: formSignups.state, expiresAt: formSignups.expiresAt }).from(formSignups).where(eq(formSignups.id, m.id)).limit(1);
      if (s?.state === "pending" && s.expiresAt) await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()), new Date());
      await db.update(formSignups).set({ createdAt: at, lastMailedAt: at, expiresAt: new Date(at.getTime() + 7 * DAY), ...(s?.state === "pending" ? { confirmedAt: new Date(at.getTime() + 11 * 60_000) } : {}) }).where(eq(formSignups.id, m.id));
      await db.execute(sql`UPDATE page_signups SET created_at = ${at.toISOString()} WHERE signup_id = ${m.id}`);
    }
  }
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  // On the first of its nine days, so every day of its run has views.
  const startedAt = new Date(dayStart(now, RUNNING_TEST.days - 1) + 9 * 3_600_000).toISOString();
  await db.execute(sql`UPDATE page_tests SET created_at = ${ago(RUNNING_TEST.days)}, started_at = ${startedAt}, updated_at = ${startedAt} WHERE id = ${made.test.id}`);
  return made.test.id;
}

function welcomeDocument(input: { formId: string; aisle: string; heading: string }): PageDocument {
  return {
    version: PAGE_VERSION,
    blocks: [
      { type: "menu", id: "welcomemenu" },
      { type: "hero", id: "welcomehero", heading: input.heading, text: "Racking, stools and shelving for stockrooms, delivered and fitted by people who have done it for thirty years.", image: { src: input.aisle, alt: "An aisle of green racking in a stockroom" }, layout: "beside", band: "accent", button: { label: "Get the newsletter", href: "#welcomeform" } },
      {
        type: "personalise",
        id: "welcomeback",
        for: { who: "known" },
        yes: [
          { type: "heading", id: "welcomeyes", align: "left", level: 2, content: [h("Welcome back")] },
          { type: "text", id: "welcomeyestext", align: "left", content: doc(p(t("Your 2027 trade prices are ready. The price book holds them until the end of March."))) },
          { type: "button", id: "welcomeyesgo", label: "Open the price book", href: "https://larkmoor-supply.example/price-book", align: "left" },
        ],
        no: [
          { type: "heading", id: "welcomeno", align: "left", level: 2, content: [h("New to Larkmoor?")] },
          { type: "text", id: "welcomenotext", align: "left", content: doc(p(t("Tell us about your stockroom and we will send a plan, a price and a date to fit it."))) },
        ],
      },
      ...(input.formId ? [{ type: "form" as const, id: "welcomeform", formId: input.formId, showTitle: true, style: "card" as const }] : []),
    ],
    settings: pageSettings({ title: "Larkmoor Supply Co.", description: "Racking, stools and shelving for the trade.", footer: { words: "Larkmoor Supply Co., racking and storage for the trade.", privacyUrl: "https://larkmoor-supply.example/privacy", address: true } }),
  };
}

function aboutDocument(team: string): PageDocument {
  return {
    version: PAGE_VERSION,
    blocks: [
      { type: "menu", id: "aboutmenu" },
      { type: "heading", id: "abouthead", align: "left", level: 1, content: [h("About Larkmoor Supply")] },
      { type: "text", id: "abouttext", align: "left", content: doc(p(t("We have fitted stockrooms across the county since 1994: racking, stools and shelving, measured on site and fitted in a day."))) },
      { type: "image", id: "aboutteam", src: team, alt: "The Larkmoor fitting team in the showroom", href: "", width: 100, align: "center" },
    ],
    settings: pageSettings({ title: "About Larkmoor Supply", description: "Who we are and how we fit a stockroom.", footer: { words: "Larkmoor Supply Co., racking and storage for the trade.", privacyUrl: "https://larkmoor-supply.example/privacy", address: true } }),
  };
}

/** Views are per variant and day. */
const TEST_DAYS = 30;
const TEST_SIGNUPS = { A: 9, B: 17 } as const;

/** Made by name: a second run changes nothing. */
async function seedPagesDepth(ctx: SeedCtx, pictures: { team: string; aisle: string }): Promise<void> {
  const { db, tamsin, now } = ctx;
  if (await pageNamed(ctx, "Larkmoor Supply")) return;
  const [form] = await db.select().from(forms).where(eq(forms.name, "Newsletter sign-up")).limit(1);
  const drawn = async (id: string) => pageFingerprint((await getPage(db, id))!);
  const live = async (name: string, slug: string, document: PageDocument) => {
    const made = await createPage(db, tamsin, { name, slug, document });
    if ("error" in made) throw new Error(`seed: ${name}: ${made.error}`);
    const out = await publishPage(db, tamsin, made.id, { via: "screen", fingerprint: await drawn(made.id) });
    if ("error" in out) throw new Error(`seed: ${name}: ${out.error}`);
    return made.id;
  };
  const about = await live("About Larkmoor", "about", aboutDocument(pictures.team));
  const welcome = await live("Larkmoor Supply", "welcome", welcomeDocument({ formId: form?.id ?? "", aisle: pictures.aisle, heading: "Racking and storage for the trade" }));
  const openDay = await pageNamed(ctx, "Spring open day");
  const menu = await setSiteMenu(db, tamsin, null, [{ page_id: welcome, label: "Home" }, { page_id: about, label: "About us" }, ...(openDay ? [{ page_id: openDay.id, label: "Open day" }] : [])]);
  if ("error" in menu) throw new Error(`seed: the menu: ${menu.error}`);
  const published = await publishSiteMenu(db, tamsin, null, { via: "screen", fingerprint: menu.fingerprint });
  if ("error" in published) throw new Error(`seed: the menu: ${published.error}`);

  const test = await createPageTest(db, tamsin, welcome, { name: "A bolder headline" });
  if ("error" in test) throw new Error(`seed: the welcome test: ${test.error}`);
  const b = await updatePageTestVariant(db, tamsin, test.test.id, "B", { document: welcomeDocument({ formId: form?.id ?? "", aisle: pictures.aisle, heading: "Your stockroom, fitted in a day" }), label: "Fitted in a day" });
  if ("error" in b) throw new Error(`seed: the welcome test: ${b.error}`);
  const started = await startPageTest(db, tamsin, test.test.id, { via: "screen", fingerprint: testFingerprint(b, "start") });
  if ("error" in started) throw new Error(`seed: the welcome test: ${started.error}`);
  const variants = Object.fromEntries(started.view.variants.map((v) => [v.letter, v.id])) as Record<"A" | "B", string>;
  // A draw per view, so never exactly even, and the page's own count beside them.
  for (const letter of ["A", "B"] as const) {
    const perDay = spread(letter === "A" ? 618 : 641, Array.from({ length: TEST_DAYS }, (_, i) => 1 + pick(`test-${letter}:${i}`, 6) / 10));
    for (let i = 0; i < TEST_DAYS; i++) {
      const day = new Date(dayStart(now, TEST_DAYS + 1 - i)).toISOString().slice(0, 10);
      await db.execute(sql`INSERT INTO page_test_days (test_id, variant_id, day, views) VALUES (${test.test.id}, ${variants[letter]}, ${day}, ${perDay[i]})`);
      await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${welcome}, ${day}, 'direct', ${perDay[i]}) ON CONFLICT (page_id, day, source) DO UPDATE SET views = page_visits.views + EXCLUDED.views`);
    }
  }
  // Through the one sign-up path, while the test ran.
  if (form) {
    const made: Array<{ id: string; age: number }> = [];
    for (const letter of ["A", "B"] as const) {
      for (let i = 0; i < TEST_SIGNUPS[letter]; i++) {
        const first = FIRST[pick(`test-first:${letter}${i}`, FIRST.length)]!;
        const last = LAST[pick(`test-last:${letter}${i}`, LAST.length)]!;
        const firm = FIRMS[pick(`test-firm:${letter}${i}`, FIRMS.length)]!;
        const values = new FormData();
        values.set("email", `${first}.${last}.t${letter}${i}@${firm.toLowerCase().replace(/[^a-z]+/g, "")}.example`.toLowerCase());
        values.set("first_name", first);
        values.set("topic", ctx.topics.newsletter);
        values.set("consent", "yes");
        values.set("page", welcome);
        values.set(VARIANT_FIELD, variants[letter]);
        values.set("started", startStamp(form.id, Date.now() - 45_000));
        await recordSignup(db, form, { values, ip: `198.51.100.${120 + made.length}`, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", page: "page" });
        const [row] = await db.select({ id: formSignups.id }).from(formSignups).where(eq(formSignups.formId, form.id)).orderBy(sql`created_at DESC`).limit(1);
        if (row) made.push({ id: row.id, age: 3 + pick(`test-age:${letter}${i}`, TEST_DAYS - 2) });
      }
    }
    if (made.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made.map((m) => m.id)}`);
    for (const m of made) {
      const at = new Date(dayStart(now, m.age) + (9 + pick(`test-hour:${m.id}`, 8)) * 3_600_000);
      await db.update(formSignups).set({ createdAt: at, lastMailedAt: at, expiresAt: new Date(at.getTime() + 7 * DAY) }).where(eq(formSignups.id, m.id));
      await db.execute(sql`UPDATE page_signups SET created_at = ${at.toISOString()} WHERE signup_id = ${m.id}`);
    }
  }
  const promoted = await promotePageTestVariant(db, tamsin, test.test.id, "B", { via: "screen", fingerprint: testFingerprint(started.view, "promote", "B") });
  if ("error" in promoted) throw new Error(`seed: the welcome test: ${promoted.error}`);
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  await db.execute(sql`UPDATE page_tests SET created_at = ${ago(33)}, started_at = ${ago(32)}, ended_at = ${ago(2)}, updated_at = ${ago(2)} WHERE id = ${test.test.id}`);
  await db.execute(sql`UPDATE page_versions SET made_at = ${ago(32)}, published_at = ${ago(32)} WHERE id IN (SELECT version_id FROM page_test_variants WHERE test_id = ${test.test.id})`);
  await db.execute(sql`UPDATE page_versions SET made_at = ${ago(34)}, published_at = ${ago(34)} WHERE page_id = ${welcome} AND number = 1`);
  await db.execute(sql`UPDATE pages SET created_at = ${ago(35)}, published_at = ${ago(2)}, updated_at = ${ago(2)} WHERE id = ${welcome}`);
  await db.execute(sql`UPDATE audit_events SET at = ${ago(2)} WHERE action = 'page.test_promoted' AND target_id = ${welcome}`);

  // Nothing public yet.
  const draft = await createPageTest(db, tamsin, about, { name: "Lead with what we do" });
  if ("error" in draft) throw new Error(`seed: the About test: ${draft.error}`);
  const aboutB = aboutDocument(pictures.team);
  const head = aboutB.blocks.find((x) => x.type === "heading");
  if (head && head.type === "heading") head.content = [h("Stockrooms fitted in a day, since 1994")];
  const drafted = await updatePageTestVariant(db, tamsin, draft.test.id, "B", { document: aboutB, label: "What we do first" });
  if ("error" in drafted) throw new Error(`seed: the About test: ${drafted.error}`);
  await db.execute(sql`UPDATE page_versions SET made_at = ${ago(34)}, published_at = ${ago(34)} WHERE page_id = ${about} AND number = 1`);
  await db.execute(sql`UPDATE pages SET created_at = ${ago(34)}, published_at = ${ago(34)}, draft_updated_at = ${ago(34)}, updated_at = ${ago(34)} WHERE id = ${about}`);
  await db.execute(sql`UPDATE audit_events SET at = ${ago(34)} WHERE target_id = ${about} AND action IN ('page.created', 'page.published')`);
  for (let n = 0; n <= 34; n++) {
    const day = new Date(dayStart(now, 34 - n)).toISOString().slice(0, 10);
    await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${about}, ${day}, 'direct', ${9 + pick(`about:${n}`, 12)}) ON CONFLICT (page_id, day, source) DO NOTHING`);
  }
}

export async function seedShortLinks(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const has = async (code: string) => (await db.select({ id: shortLinks.id }).from(shortLinks).where(eq(shortLinks.code, code)).limit(1)).length > 0;
  const open = await pageNamed(ctx, "Spring open day");
  const day = (age: number) => new Date(dayStart(ctx.now, age)).toISOString().slice(0, 10);
  const clicked = async (id: string, total: number, days: number, decay: number) => {
    const perDay = spread(total, Array.from({ length: days }, (_, i) => Math.pow(decay, i) + 0.05));
    for (let age = 0; age < days; age++) {
      if (perDay[age]) await db.execute(sql`INSERT INTO short_link_clicks (link_id, day, clicks) VALUES (${id}, ${day(days - 1 - age)}, ${perDay[age]}) ON CONFLICT (link_id, day) DO UPDATE SET clicks = EXCLUDED.clicks`);
    }
  };
  const ago = (days: number) => new Date(ctx.now.getTime() - days * 86_400_000);
  const [linksAt] = await db.select({ id: pageDomains.id, door: pageDomains.frontDoorLinkId }).from(pageDomains).where(and(eq(pageDomains.host, "l.larkmoor-supply.example"), isNull(pageDomains.removedAt))).limit(1);
  if (linksAt && !(await has("home"))) {
    const made = await createShortLink(db, tamsin, { name: "Larkmoor website", code: "home", destination: "https://www.larkmoor-supply.example", domainId: linksAt.id }, "screen");
    if ("error" in made) throw new Error(`seed: home: ${made.error}`);
    await db.update(shortLinks).set({ createdAt: ago(4), turnedOnAt: ago(4), updatedAt: ago(4) }).where(eq(shortLinks.id, made.id));
    await clicked(made.id, 58, 4, 0.75);
  }
  if (linksAt && !linksAt.door) {
    const [home] = await db.select({ id: shortLinks.id }).from(shortLinks).where(eq(shortLinks.code, "home")).limit(1);
    if (home) await db.update(pageDomains).set({ frontDoorLinkId: home.id }).where(eq(pageDomains.id, linksAt.id));
  }
  if (open && !(await has("open-day"))) {
    const made = await createShortLink(db, tamsin, { name: "Open day flyer", code: "open-day", pageId: open.id, utmMedium: "flyer", domainId: linksAt?.id ?? null }, "screen");
    if ("error" in made) throw new Error(`seed: open-day: ${made.error}`);
    await db.update(shortLinks).set({ createdAt: ago(14.2), turnedOnAt: ago(14.2), updatedAt: ago(14.2) }).where(eq(shortLinks.id, made.id));
    await clicked(made.id, 211, 14, 0.85);
  }
  if (!(await has("price-book"))) {
    const made = await createShortLink(db, tamsin, { name: "Price book 2027", code: "price-book", destination: "https://larkmoor-supply.example/price-book-2027", utmSource: "trade-letter", utmMedium: "email" }, "screen");
    if ("error" in made) throw new Error(`seed: price-book: ${made.error}`);
    await db.update(shortLinks).set({ createdAt: ago(10.1), turnedOnAt: ago(10.1), updatedAt: ago(10.1) }).where(eq(shortLinks.id, made.id));
    await clicked(made.id, 87, 10, 0.8);
  }
  const [flyer] = await db.select({ id: shortLinks.id }).from(shortLinks).where(eq(shortLinks.code, "open-day")).limit(1);
  if (flyer && !(await db.execute(sql`SELECT 1 FROM short_link_click_parts WHERE link_id = ${flyer.id} LIMIT 1`)).length) {
    const parts: Array<[string, string, number]> = [
      ["via", "qr", 140], ["via", "link", 71],
      ["from", "none", 168], ["from", "linkedin.com", 22], ["from", "larkmoor-supply.example", 14], ["from", "other", 7],
      ["device", "phone", 172], ["device", "computer", 35], ["device", "tablet", 4],
    ];
    for (const [part, value, total] of parts) {
      const perDay = spread(total, Array.from({ length: 14 }, (_, i) => Math.pow(0.85, i) + 0.05));
      for (let age = 0; age < 14; age++) {
        if (perDay[age]) await db.execute(sql`INSERT INTO short_link_click_parts (link_id, day, part, value, clicks) VALUES (${flyer.id}, ${day(13 - age)}, ${part}, ${value}, ${perDay[age]}) ON CONFLICT DO NOTHING`);
      }
    }
  }
  if (!(await has("trade-2027"))) {
    // The next 31 January at 18:00 UTC.
    const thisYear = Date.UTC(ctx.now.getUTCFullYear(), 0, 31, 18, 0);
    const end = new Date(ctx.now.getTime() < thisYear ? thisYear : Date.UTC(ctx.now.getUTCFullYear() + 1, 0, 31, 18, 0));
    // Its password is in the demo's notes, never on a screen.
    const made = await createShortLink(db, tamsin, { name: "Trade price book", code: "trade-2027", destination: "https://larkmoor-supply.example/price-book-2027", password: "counter-2027", endsAt: end.toISOString(), afterEndDestination: "https://larkmoor-supply.example/ask-for-the-price-book", utmMedium: "print" }, "screen");
    if ("error" in made) throw new Error(`seed: trade-2027: ${made.error}`);
    // Made before the front door, and clicked from three days ago.
    await db.update(shortLinks).set({ createdAt: ago(4.5), turnedOnAt: ago(4.5), updatedAt: ago(4.5), passwordSetAt: ago(4.5) }).where(eq(shortLinks.id, made.id));
    await clicked(made.id, 23, 3, 0.7);
  }
  const catalogue: Array<[string, string, boolean]> = [
    ["racking-narrow", "Narrow-aisle racking", true], ["racking-heavy", "Heavy-duty racking", true], ["shelving-steel", "Steel shelving", true], ["stools-counter", "Counter stools", true],
    ["mesh-decks", "Mesh decks", true], ["bin-walls", "Bin walls", true], ["racking-boltless", "Boltless racking (discontinued)", false], ["racking-cantilever", "Cantilever racking (discontinued)", false],
  ];
  for (const [code, name, on] of catalogue) {
    if (await has(code)) continue;
    const made = await createShortLink(db, tamsin, { name, code, destination: `https://larkmoor-supply.example/catalogue/${code}`, tags: ["catalogue"], utmMedium: "catalogue" }, "screen");
    if ("error" in made) throw new Error(`seed: ${code}: ${made.error}`);
    await db.update(shortLinks).set({ createdAt: ago(9), turnedOnAt: ago(9), updatedAt: ago(9), ...(on ? {} : { state: "off", turnedOffAt: ago(2), turnedOffBy: tamsin.id }) }).where(eq(shortLinks.id, made.id));
    await clicked(made.id, on ? 6 + code.length : 2, 9, 0.8);
  }
  if (open && !(await has("linkedin-open-day"))) {
    const made = await createShortLink(db, ctx.agent, { name: "Open day on LinkedIn", code: "linkedin-open-day", pageId: open.id, utmSource: "linkedin", utmMedium: "post", note: "For Thursday's LinkedIn post about the open day, so its visits show apart from the flyer's." }, "tool");
    if ("error" in made) throw new Error(`seed: linkedin-open-day: ${made.error}`);
    // Asked before the front door was made, and still waiting: the list (newest first) opens on the front
    // door.
    const at = ago(4.25);
    await db.update(shortLinks).set({ createdAt: at, askedAt: at, updatedAt: at }).where(eq(shortLinks.id, made.id));
  }
  // Counted one click at a time as the redirect counts them (`countParts`), so each part adds up to its
  // day's clicks. Once: a link with parts is left as it is.
  const bare = await db.execute<{ id: string; code: string; day: string; clicks: number }>(sql`
    SELECT c.link_id AS id, l.code, c.day::text AS day, c.clicks FROM short_link_clicks c JOIN short_links l ON l.id = c.link_id
    WHERE NOT EXISTS (SELECT 1 FROM short_link_click_parts p WHERE p.link_id = c.link_id) ORDER BY c.link_id, c.day`);
  for (const b of bare) for (let n = 0; n < b.clicks; n++) await countParts(db, b.id, b.day, clickOf(`${b.code}:${b.day}:${n}`, b.code));
}

/** The same every run: a scan comes from a phone with no page before it. */
function clickOf(seed: string, code: string): { from: string; device: Device; via: "qr" | "link"; country: string } {
  const roll = (what: string) => createHash("sha256").update(`${what}:${seed}`).digest().readUInt32BE(0) % 100;
  const printed = code.startsWith("racking-") || code.startsWith("trade-") || ["shelving-steel", "stools-counter", "mesh-decks", "bin-walls"].includes(code);
  const via = roll("via") < (printed ? 45 : 15) ? "qr" : "link";
  const r = roll("from");
  const from = via === "qr" ? "none" : r < 40 ? "none" : r < 65 ? "larkmoor-supply.example" : r < 85 ? "linkedin.com" : "other";
  const d = roll("device");
  const device: Device = via === "qr" ? (d < 92 ? "phone" : "tablet") : d < 48 ? "computer" : d < 94 ? "phone" : "tablet";
  const c = roll("country");
  const country = c < 42 ? "US" : c < 64 ? "GB" : c < 74 ? "IE" : c < 82 ? "CA" : c < 88 ? "AU" : c < 94 ? "NL" : "unknown";
  return { from, device, via, country };
}
