// Demo only. Run inside the app's image (or from products/growth) with `npx tsx --tsconfig tsconfig.json
// scripts/demo-seed.ts`.
// Everything goes through Growth's own functions, as a person on the screens would; only the dates are then
// moved back. Idempotent: what exists is left as it is, but Tamsin's and Jo Park's passwords are set to the ones
// it prints.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { DEN, PRODUCT_ACCENTS } from "@codefox/shared/email/brand-tokens.ts";
import { mixHex } from "@codefox/shared/email/shell.ts";
import { bootstrapAdmin } from "@/lib/auth/bootstrap";
import type { User } from "@/lib/auth/session";
import { addSuppression, suppressAddresses } from "@/lib/audience/suppressions";
import { changeSubscriptions } from "@/lib/audience/consent";
import { createContact } from "@/lib/audience/contacts";
import { importLists, listImports } from "@/lib/audience/imports";
import { readUploads } from "@/lib/audience/lists";
import { archiveSegment, createSegment, listSegments, refreshSegmentCounts } from "@/lib/audience/segments";
import { archiveTopic, createTopic, listTopics } from "@/lib/audience/topics";
import { setOwnAddress } from "@/lib/company/address";
import { setCompanyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import { closeDb, getDb } from "@/lib/db/client";
import { campaignLinks, campaignRecipients, campaigns, contacts, formSignups, users } from "@/lib/db/schema";
import { CONTENT_GREEN } from "@/lib/design/palette";
import { blankDocument, DOCUMENT_VERSION, type Block, type EmailDocument, type InlineNode, type PlainInline, type RichText, type UnplacedBlock } from "@/lib/design/document";
import { imagePath, listImages, storeImage } from "@/lib/design/images";
import { STARTERS } from "@/lib/design/starters";
import { createTemplate, listTemplates, updateTemplate } from "@/lib/design/templates";
import { createCampaign, listCampaigns, updateCampaign } from "@/lib/campaigns/campaigns";
import { refreshCounts } from "@/lib/campaigns/counts";
import { fanoutPage } from "@/lib/campaigns/fanout";
import { freezeOf, releaseCampaign } from "@/lib/campaigns/release";
import { writeAudit } from "@/lib/audit/write";
import { applyReport } from "@/lib/mail/reports";
import { createForm, listForms } from "@/lib/forms/forms";
import { confirmSignup, submitSignup } from "@/lib/forms/signup";
import { confirmToken, startStamp } from "@/lib/forms/tokens";
import { newId } from "@/lib/ids";
import { unsubscribeByToken } from "@/lib/campaigns/reader";
import { decideTest, setSubjectTest } from "@/lib/campaigns/subject-test";
import { unsubscribeToken } from "@/lib/campaigns/tokens";
import { linksOf, type FrozenLink } from "@/lib/tracking/links";
import { recordClick, recordOpen } from "@/lib/tracking/record";
import { addDomain, checkSendingDomain, listDomains } from "@/lib/mail/domains";
import { createSender, listSenders } from "@/lib/mail/senders";
import { HEAD } from "@/lib/brand/head";
import { seedAreas } from "./seed/areas";
import { ZONE } from "./seed/ctx";
import { dealTestByAddress, pickKey, stablePick, storyContacts } from "./seed/story-people";
import { localDay, localTime } from "@/lib/journeys/time";
import { dateTheJoiners } from "./seed/joiners";
import { seedImports, seedNewestPeople } from "./seed/scoring";
import { seedSettings } from "./seed/settings";
import { seedAnalyticsLast } from "./seed/analytics";
import { seedPracticeFennec } from "./seed/fennec";
import { seedCallsAndWhatsApp } from "./seed/outbound";
import { seedSupport } from "./seed/support";
import { seedPracticeLinks } from "./seed/links-practice";
import { seedMemberSignIn } from "./seed/sign-in";
import { seedStudioEverywhere } from "./seed/studio";
import { seedPracticeAi } from "./seed/practice-ai";
import { seedJourneyKinds } from "./seed/journeys-kinds";
import { seedContentMore } from "./seed/content-more";
import { seedContentRest } from "./seed/content-rest";

/**
 * The demo's domain is made up, so its records come from the seed's stand-in, and the Sending page says
 * so.
 */
const DEMO_DOMAIN_NOTE =
  "Demo: larkmoor-supply.example is a made-up domain with no DNS of its own. These records were read from the demo's stand-in when it was set up, so its mail can show going out; every email the demo sends is captured, never delivered.";
const NAME = process.env.DEMO_NAME?.trim() || "Tamsin Reed";
const EMAIL = process.env.DEMO_EMAIL?.trim() || "tamsin@larkmoor-supply.example";
const PASSWORD = process.env.DEMO_PASSWORD?.trim() || "Larkmoor-preview-2026";
/** Jo Park, a member, signs in too, so the member's view can be seen beside the manager's. */
const MEMBER_EMAIL = "jo@larkmoor-supply.example";
const MEMBER_PASSWORD = "Larkmoor-member-2026";
const DOMAIN = "news.larkmoor-supply.example";
const DAY = 24 * 3_600_000;
/** On Columbus's clock, the company's, never at the seed's own hour. */
const daysAgoAt = (days: number, time: string): Date => localTime(localDay(new Date(Date.now() - days * DAY), ZONE), time, ZONE);

/** The same every run: the seed's only source of "chance". */
const pick = (seed: string, n: number) => createHash("sha256").update(seed).digest().readUInt32BE(0) % n;

const NAMED = [
  ["Nina", "Hale", "Velmora Logistics", "Midwest", "Contract", "logistics"],
  ["Hana", "Sato", "Brennow Textiles", "South", "Contract", "manufacturing"],
  ["Priya", "Nand", "Quillbrook Foods", "Northeast", "Trade", "food"],
  ["Grace", "Oduya", "Orrinfield Motors", "Midwest", "Contract", "automotive"],
  ["Theo", "Marsh", "Tessaly Clinics", "West", "Trade", "healthcare"],
  ["Lucas", "Brandt", "Harnwick Events", "Northeast", "Retail", "events"],
  ["Elena", "Voss", "Hollowmere Dental Group", "West", "Trade", "healthcare"],
] as const;

const FIRST = ["Aaron", "Abby", "Adele", "Alfie", "Amara", "Ben", "Bea", "Callum", "Cara", "Dan", "Dina", "Eli", "Esme", "Femi", "Fern", "Gus", "Hari", "Ivy", "Jade", "Joel", "Kai", "Kira", "Leo", "Lena", "Mia", "Milo", "Nell", "Noah", "Ola", "Owen", "Pia", "Quinn", "Rae", "Rhys", "Sam", "Sana", "Tara", "Toby", "Uma", "Vic", "Wren", "Yusuf", "Zara", "Iris", "Felix", "Maya", "Omar", "Ruby"];
const LAST = ["Abbott", "Banks", "Carver", "Doyle", "Ellis", "Fenwick", "Garner", "Holt", "Ingram", "Joyce", "Kerr", "Lowe", "Mercer", "Nash", "Okafor", "Pryce", "Quayle", "Royce", "Shaw", "Tran", "Underwood", "Vance", "Webb", "Yates", "Zheng", "Mehta", "Novak", "Ortiz", "Pike", "Reyes"];
const COMPANIES = [
  ["Pellbrook Removals", "logistics"],
  ["Cairnfield Foods", "food"],
  ["Ashgrove Hardware", "retail"],
  ["Tamsley Print Works", "manufacturing"],
  ["Redmarsh Brewing", "food"],
  ["Oakhurst Garden Centres", "retail"],
  ["Linwood Parcel Co.", "logistics"],
  ["Stonebridge Auto Parts", "automotive"],
  ["Halden Veterinary", "healthcare"],
  ["Brightwater Events", "events"],
  ["Corrie Joinery", "manufacturing"],
  ["Fallow Street Bakery", "food"],
  ["Northgate Cold Store", "logistics"],
  ["Wexley Office Supplies", "retail"],
  ["Marlow Fabrication", "manufacturing"],
] as const;
const REGIONS = ["Midwest", "Northeast", "South", "West"];
const PLANS = ["Trade", "Retail", "Contract"];

interface Person {
  first: string;
  last: string;
  company: string;
  region: string;
  plan: string;
  industry: string;
  customer: boolean;
}

function people(): Person[] {
  const out: Person[] = NAMED.map(([first, last, company, region, plan, industry]) => ({ first, last, company, region, plan, industry, customer: true }));
  for (let i = 0; out.length < 215; i++) {
    const first = FIRST[i % FIRST.length]!;
    const last = LAST[(i * 7 + Math.floor(i / FIRST.length)) % LAST.length]!;
    const [company, industry] = COMPANIES[pick(`company:${i}`, COMPANIES.length)]!;
    out.push({ first, last, company, industry, region: REGIONS[pick(`region:${i}`, 4)]!, plan: PLANS[pick(`plan:${i}`, 3)]!, customer: pick(`customer:${i}`, 10) < 6 });
  }
  return out;
}
const slug = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const emailOf = (p: Pick<Person, "first" | "last" | "company">) => `${p.first}.${p.last}@${slug(p.company)}.example`.toLowerCase();

const INK = DEN.ink;
const GREEN = CONTENT_GREEN.fill;
const CLAY = PRODUCT_ACCENTS.pampas.fill;
const SAND = mixHex(DEN.border, CLAY, 0.25);
const PAPER = DEN.ground;
const box = (x: number, y: number, w: number, h: number, fill: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${fill}"/>`;

function rackingSvg(): string {
  let shapes = `<rect width="1200" height="480" fill="${mixHex(PAPER, GREEN, 0.08)}"/><rect y="420" width="1200" height="60" fill="${mixHex(PAPER, INK, 0.12)}"/>`;
  for (const x of [120, 470, 820]) {
    shapes += box(x, 70, 18, 350, GREEN) + box(x + 262, 70, 18, 350, GREEN);
    for (const y of [150, 250, 350]) {
      shapes += box(x, y, 280, 12, CLAY);
      for (let k = 0; k < 4; k++) shapes += box(x + 22 + k * 62, y - 58 + (k % 2) * 10, 52, 58 - (k % 2) * 10, k % 2 ? SAND : mixHex(SAND, CLAY, 0.35));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="480">${shapes}</svg>`;
}

function stoolSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="600" height="420" fill="${mixHex(PAPER, CLAY, 0.1)}"/>${box(220, 120, 160, 28, INK)}${box(292, 148, 16, 170, mixHex(INK, PAPER, 0.3))}${box(230, 318, 140, 14, mixHex(INK, PAPER, 0.3))}${box(245, 332, 12, 40, INK)}${box(343, 332, 12, 40, INK)}${box(205, 100, 190, 26, CLAY)}</svg>`;
}

function aisleSvg(): string {
  let shapes = `<rect width="600" height="420" fill="${mixHex(PAPER, GREEN, 0.12)}"/><polygon points="230,420 370,420 330,150 270,150" fill="${mixHex(PAPER, INK, 0.1)}"/>`;
  for (const side of [0, 1]) {
    for (let k = 0; k < 4; k++) {
      const x = side ? 360 + k * 50 : 40 + k * 50;
      shapes += box(x, 80 + k * 18, 40, 300 - k * 36, side ? GREEN : mixHex(GREEN, INK, 0.25));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420">${shapes}</svg>`;
}

async function picture(db: ReturnType<typeof getDb>, by: User, svg: string, filename: string): Promise<string> {
  const known = (await listImages(db)).find((i) => i.originalName === filename);
  if (known) return imagePath(known.name);
  const sharp = (await import("sharp")).default;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const stored = await storeImage(db, by, { bytes: png, filename });
  if ("error" in stored) throw new Error(`${filename}: ${stored.error}`);
  return imagePath(stored.name);
}

/**
 * Kept in the image library under their file names, once; read from the app's own folder, where the seed
 * is run.
 */
const PHOTOS = ["open-day.jpg", "trade-counter.jpg", "goods-in.jpg", "cold-store.jpg", "inspection.jpg", "aisle.jpg", "price-book.jpg", "team.jpg", "winter-floor.jpg", "stool.jpg"] as const;

async function photo(db: ReturnType<typeof getDb>, by: User, filename: (typeof PHOTOS)[number]): Promise<string> {
  const known = (await listImages(db)).find((i) => i.originalName === filename);
  if (known) return imagePath(known.name);
  const stored = await storeImage(db, by, { bytes: readFileSync(resolve("scripts/seed/photos", filename)), filename });
  if ("error" in stored) throw new Error(`${filename}: ${stored.error}`);
  return imagePath(stored.name);
}

const t = (text: string): InlineNode => ({ type: "text", text });
const b = (text: string): InlineNode => ({ type: "text", text, marks: [{ type: "bold" }] });
const a = (text: string, href: string): InlineNode => ({ type: "text", text, marks: [{ type: "link", attrs: { href } }] });
const h = (text: string): PlainInline => ({ type: "text", text });
const firstName: InlineNode = { type: "mergeField", attrs: { field: "first_name", fallback: "there" } };
const p = (...content: InlineNode[]) => ({ type: "paragraph" as const, content });
const doc = (...content: RichText["content"]): RichText => ({ type: "doc", content });
const bullets = (...items: string[]) => ({ type: "bulletList" as const, content: items.map((i) => ({ type: "listItem" as const, content: [p(t(i))] })) });
let serial = 0;
const id = () => `seed${String(++serial).padStart(4, "0")}`;
const SITE = "https://larkmoor-supply.example";

function email(blocks: UnplacedBlock[], settings: Partial<EmailDocument["settings"]>): EmailDocument {
  const base = blankDocument();
  return {
    version: DOCUMENT_VERSION,
    blocks: blocks.map((block) => ({ ...block, id: id() }) as Block),
    settings: { ...base.settings, ...settings, footer: { ...base.settings.footer, ...settings.footer } },
  };
}

function newsletter(images: { racking: string; stool: string; aisle: string }): EmailDocument {
  return email(
    [
      { type: "image", src: images.racking, alt: "Three bays of green racking, loaded with boxes", href: `${SITE}/racking-check`, width: 100, align: "center" },
      { type: "heading", align: "left", level: 1, content: [h("November at Larkmoor")] },
      {
        type: "text",
        align: "left",
        content: doc(
          p(t("Hello "), firstName, t(",")),
          p(t("The nights are drawing in and most of you are already planning next year's floor space. This month: our winter racking checks, a new packing stool, and the date for the spring open day.")),
        ),
      },
      { type: "heading", align: "left", level: 2, content: [h("Book your winter racking check")] },
      {
        type: "text",
        align: "left",
        content: doc(
          p(t("Cold, damp warehouses are hard on racking. Our fitters inspect every bay, tag anything that needs attention and send you a written report the same week. Checks run from 1 December to 28 February, at no charge for customers on an annual supply contract.")),
          bullets("Uprights and beams checked for damage and corrosion", "Load signs checked against what you actually store", "A written report with photos within five working days"),
        ),
      },
      { type: "button", label: "Book a check", href: `${SITE}/racking-check`, align: "left" },
      { type: "divider" },
      {
        type: "columns",
        columns: [
          {
            blocks: [
              { type: "image", id: id(), src: images.stool, alt: "A packing stool with a padded seat and a footrest", href: `${SITE}/seating`, width: 100, align: "center" },
              { type: "text", id: id(), align: "left", content: doc(p(b("New: the Ridgeway packing stool")), p(t("Height-adjustable, easy to wipe down and built for an eight-hour shift. Samples ship in two working days."))) },
              { type: "button", id: id(), label: "See the stool", href: `${SITE}/seating/ridgeway`, align: "left" },
            ],
          },
          {
            blocks: [
              { type: "image", id: id(), src: images.aisle, alt: "A narrow aisle between two runs of tall racking", href: `${SITE}/stories/velmora`, width: 100, align: "center" },
              { type: "text", id: id(), align: "left", content: doc(p(b("Velmora Logistics, six months on")), p(t("How a forty-aisle distribution centre cut its picking walks with narrow-aisle racking."))) },
              { type: "button", id: id(), label: "Read the story", href: `${SITE}/stories/velmora`, align: "left" },
            ],
          },
        ],
      },
      { type: "quote", content: [t("The fitters were in and out in a day, and the report told us exactly which beams to replace before our busy season.")], attribution: "Hana Sato, Brennow Textiles" },
      { type: "divider" },
      { type: "heading", align: "left", level: 2, content: [h("Save the date: our spring open day")] },
      {
        type: "text",
        align: "left",
        content: doc(
          p(t("The showroom opens its doors on "), b("Thursday 19 March, 10:00 to 16:00"), t(", with racking, seating and handling gear set up the way it works on a warehouse floor. Bring your floor plans: our planners are on hand all day. "), a("Add it to your calendar", `${SITE}/open-day`), t(".")),
        ),
      },
      { type: "text", align: "left", content: doc(p(t("As ever, reply to this email if there is anything we can help with.")), p(t("Tamsin Reed"), { type: "hardBreak" }, t("Customer team, Larkmoor Supply Co."))) },
    ],
    { preheader: "Winter racking checks, a new packing stool, and the date for our spring open day.", accent: "green", background: "paper", footer: { why: "You are getting this because you subscribed to Larkmoor's newsletter.", unsubscribe: "Unsubscribe" } },
  );
}

function priceUpdate(): EmailDocument {
  return email(
    [
      { type: "heading", align: "left", level: 1, content: [h("Our 2027 price book is out")] },
      { type: "text", align: "left", content: doc(p(t("Hello "), firstName, t(",")), p(t("The new price book takes effect on 1 January. Most racking and shelving lines are unchanged; seating rises by an average of 3 percent, the first change in two years."))) },
      { type: "text", align: "left", content: doc(p(b("What it means for you")), bullets("Orders placed before 31 December are invoiced at this year's prices", "Annual supply contracts keep their agreed discount", "Quotes we have already sent you stand until their expiry date")) },
      { type: "button", label: "Download the price book", href: `${SITE}/price-book-2027`, align: "left" },
      { type: "text", align: "left", content: doc(p(t("Questions about your account? Reply to this email and your account manager will answer."))) },
    ],
    { preheader: "New prices from 1 January, and what stays the same.", accent: "ink", background: "white" },
  );
}

function openDay(): EmailDocument {
  return email(
    [
      { type: "heading", align: "center", level: 1, content: [h("You are invited: Larkmoor's spring open day")] },
      { type: "text", align: "center", content: doc(p(b("Thursday 19 March, 10:00 to 16:00")), p(t("Larkmoor showroom, 214 Foundry Lane, Columbus"))) },
      { type: "button", label: "Save your place", href: `${SITE}/open-day`, align: "center" },
      { type: "divider" },
      { type: "heading", align: "left", level: 2, content: [h("What to expect")] },
      { type: "text", align: "left", content: doc(bullets("Racking, seating and handling gear set up as it works on a floor", "Our planners on hand to look over your floor plans", "Lunch from noon, and parking on site")) },
      { type: "spacer", size: "small" },
      { type: "text", align: "left", content: doc(p(t("Places are limited to keep the floor walkable. If you cannot come, reply and we will send you the walkthrough video afterwards."))) },
    ],
    { preheader: "Thursday 19 March at the Columbus showroom: racking, seating and our planners.", accent: "terracotta", background: "tint", footer: { why: "You are getting this because you asked to hear about Larkmoor's events.", unsubscribe: "Unsubscribe" } },
  );
}

function letter(): EmailDocument {
  return email(
    [
      {
        type: "text",
        align: "left",
        content: doc(
          p(t("Hello "), firstName, t(",")),
          p(t("Thank you for ordering from us this year. Every order goes out from our own warehouse, and most of you will have spoken to one of our planners at some point; we read every note you leave on a delivery.")),
          p(t("Over the holidays the office closes from 24 December to 1 January. Orders placed in that week ship on 2 January, and our emergency line stays open for anything that cannot wait.")),
          p(t("With thanks from all of us,")),
          p(t("Tamsin Reed"), { type: "hardBreak" }, t("Customer team, Larkmoor Supply Co.")),
        ),
      },
    ],
    { preheader: "Our holiday hours, and a thank you.", background: "white", accent: "ink" },
  );
}

async function main() {
  const db = getDb();

  const [found] = await db.select().from(users).where(eq(users.email, EMAIL)).limit(1);
  const me: User | null = found ?? (await bootstrapAdmin(db, { email: EMAIL, name: NAME, password: PASSWORD }));
  if (!me) throw new Error("Someone else set this server up first: seed a fresh database (preview.sh up --fresh).");
  await db.update(users).set({ name: NAME, role: "admin", passwordHash: await hashPassword(PASSWORD) }).where(eq(users.id, me.id));
  const tamsin = { ...me, name: NAME, role: "admin" as const };

  await setCompanyName(db, tamsin, "Larkmoor Supply Co.");
  await setOwnAddress(db, tamsin, "214 Foundry Lane\nColumbus, OH 43215\nUnited States");

  // The Newsletter migration 0006 made, and two more.
  const topicByName = async (name: string, description: string) => {
    const live = (await listTopics(db)).find((x) => x.name === name);
    if (live) return live.id;
    const made = await createTopic(db, tamsin, { name, description });
    if ("error" in made) throw new Error(made.error);
    return made.id;
  };
  const newsletterTopic = await topicByName("Newsletter", "News from us, now and then.");
  const productTopic = await topicByName("Product updates", "New lines, price changes and stock news.");
  const eventsTopic = await topicByName("Events and open days", "Invitations to the showroom and trade shows.");

  const everyone = people();
  const ids: string[] = [];
  const addressOf = new Map<string, string>();
  for (const [i, person] of everyone.entries()) {
    const tags = [person.customer ? "customer" : "prospect", person.industry, ...(person.plan === "Trade" ? ["trade"] : [])];
    const made = await createContact(db, tamsin, {
      email: emailOf(person),
      firstName: person.first,
      lastName: person.last,
      company: person.company,
      tags,
      attributes: { region: person.region, plan: person.plan, industry: person.industry },
      subscribe: pick(`news:${i}`, 10) < 7 ? { topicId: newsletterTopic, basis: person.customer ? "customer" : "consent" } : null,
    }, "screen");
    if (!("error" in made)) {
      ids.push(made.id);
      addressOf.set(made.id, emailOf(person));
    }
  }
  if (ids.length) {
    // Picked by address, never by a run's random id, so every database has the same people in each; nobody a
    // story names leaves the newsletter.
    const story = await storyContacts(db);
    const some = (key: string, share: number) => ids.filter((x) => pick(`${key}:${addressOf.get(x)}`, 100) < share);
    await changeSubscriptions(db, tamsin, { via: "screen", contactIds: some("product", 35), topicId: productTopic, to: "subscribed", basis: "consent", note: "Ticked on the website's account page" });
    await changeSubscriptions(db, tamsin, { via: "screen", contactIds: some("events", 22), topicId: eventsTopic, to: "subscribed", basis: "consent", note: "Asked at the autumn trade show" });
    await changeSubscriptions(db, tamsin, { via: "screen", contactIds: some("left", 4).filter((x) => !story.has(x)), topicId: newsletterTopic, to: "unsubscribed", note: "Replied asking to stop" });
    // Oldest first, the order a growing list fills in.
    const all = ids.map((id) => ({ id }));
    for (const [i, row] of all.entries()) {
      const at = new Date(Date.now() - Math.round(((all.length - i) / all.length) * 540 * DAY) - pick(`time:${addressOf.get(row.id)}`, DAY));
      await db.execute(sql`UPDATE contacts SET created_at = ${at.toISOString()}::timestamptz, updated_at = ${at.toISOString()}::timestamptz WHERE id = ${row.id}`);
    }
  }

  await addSuppression(db, tamsin, { email: "accounts@pellbrook-removals.example", note: "Asked by phone not to be emailed" });
  await addSuppression(db, tamsin, { email: "info@redmarsh-brewing.example", note: "A shared inbox, not a person" });
  await db.transaction((tx) =>
    suppressAddresses(tx, [
      { normalizedEmail: "old.buyer@linwood-parcel-co.example", reason: "bounced", source: "provider", note: "Mailbox does not exist", by: null },
      { normalizedEmail: "stores@ashgrove-hardware.example", reason: "complained", source: "provider", note: "Marked a mail as spam", by: null },
    ]),
  );

  if ((await listImports(db)).length === 0) {
    const rows = ["Email,First name,Last name,Company"];
    for (let i = 0; i < 36; i++) {
      const first = FIRST[(i * 5 + 3) % FIRST.length]!;
      const last = LAST[(i * 11 + 4) % LAST.length]!;
      const [company] = COMPANIES[(i * 3 + 1) % COMPANIES.length]!;
      rows.push(`${first.toLowerCase()}.${last.toLowerCase()}+show@${slug(company)}.example,${first},${last},${company}`);
    }
    const read = readUploads([{ name: "harnwick-trade-show-signups.csv", bytes: new TextEncoder().encode(rows.join("\n")) }]);
    if ("error" in read) throw new Error(read.error);
    const started = await importLists(db, tamsin, read, {
      via: "screen",
      topicId: newsletterTopic,
      statement: "People who signed up for our newsletter at our stand at the Harnwick trade show, on the paper form.",
      consent: true,
    });
    if ("error" in started) throw new Error(started.error);
  }
  // Before any area numbers its people.
  await seedImports({ db, tamsin });
  await seedSettings({ db, tamsin });

  const segmentNames = new Set((await listSegments(db)).map((s) => s.name));
  const segment = async (name: string, description: string, rules: unknown) => {
    if (segmentNames.has(name)) return;
    const made = await createSegment(db, tamsin, { name, description, rules });
    if ("error" in made) throw new Error(`${name}: ${made.error}`);
  };
  await segment("Trade customers", "Customers on trade terms: they get the price book first.", { match: "all", rules: [{ field: "tag", op: "has", value: "customer" }, { field: "attribute", key: "plan", op: "is", value: "Trade" }] });
  await segment("Midwest newsletter readers", "For the Columbus open day: newsletter subscribers in the Midwest.", { match: "all", rules: [{ field: "topic", key: newsletterTopic, op: "subscribed" }, { field: "attribute", key: "region", op: "is", value: "Midwest" }] });
  await segment("Warehousing and logistics", "Logistics and food businesses, where racking checks matter most.", { match: "any", rules: [{ field: "tag", op: "has", value: "logistics" }, { field: "tag", op: "has", value: "food" }] });
  await segment("Joined in the last 90 days", "New to the list: a welcome series starts here.", { match: "all", rules: [{ field: "added", op: "in_last_days", value: 90 }] });

  // One topic and one segment put away, so the screens show what an archive keeps and how it comes back.
  if (!(await listTopics(db, { archived: true })).some((t) => t.name === "Trade show 2025")) {
    const made = await createTopic(db, tamsin, { name: "Trade show 2025", description: "Invitations to last year's trade show stand." });
    if ("error" in made) throw new Error(made.error);
    const put = await archiveTopic(db, tamsin, made.id);
    if ("error" in put) throw new Error(put.error);
  }
  if (!(await listSegments(db, { archived: true })).some((s) => s.name === "Autumn open day guests")) {
    const made = await createSegment(db, tamsin, { name: "Autumn open day guests", description: "Who was asked to the October open day.", rules: { match: "all", rules: [{ field: "topic", key: eventsTopic, op: "subscribed" }] } });
    if ("error" in made) throw new Error(made.error);
    const put = await archiveSegment(db, tamsin, made.id);
    if ("error" in put) throw new Error(put.error);
  }

  // The records are read through a stand-in: .example domains have none. The worker's own check reads the
  // real DNS and finds nothing, so a run of the seed checks it again whenever it is not passing.
  const records: Record<string, string[]> = {
    [DOMAIN]: ["v=spf1 include:mail.larkmoor-supply.example ~all"],
    [`s1._domainkey.${DOMAIN}`]: ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ"],
    [`_dmarc.${DOMAIN}`]: ["v=DMARC1; p=none; rua=mailto:dmarc@larkmoor-supply.example"],
  };
  const standIn = { dns: { txt: async (name: string) => records[name] ?? [] }, provider: { kind: "smtp" as const } };
  const domain = (await listDomains(db)).find((d) => d.domain === DOMAIN);
  const checked = domain?.status === "passing" ? domain : domain ? await checkSendingDomain(db, tamsin, domain.id, {}, standIn) : await addDomain(db, tamsin, { domain: DOMAIN, dkimSelector: "s1" }, standIn);
  if ("error" in checked) throw new Error(checked.error);
  // The note says where the records were read, so the demo claims no pass in real DNS. A real check (the
  // worker's) writes its own note over it.
  await db.execute(sql`UPDATE sending_domains SET checks = jsonb_set(checks, '{note}', to_jsonb(${DEMO_DOMAIN_NOTE}::text)) WHERE id = ${checked.id}`);
  // Established, so no slow start (as migration 0375 leaves a domain that sent).
  await db.execute(sql`UPDATE sending_domains SET ramp_off = true WHERE id = ${checked.id}`);
  if (!(await listSenders(db)).some((s) => s.email === `news@${DOMAIN}`)) {
    const sender = await createSender(db, tamsin, { name: "Larkmoor Supply Co.", email: `news@${DOMAIN}`, replyTo: "hello@larkmoor-supply.example", makeDefault: true });
    if ("error" in sender) throw new Error(sender.error);
  }

  const images = {
    racking: await picture(db, tamsin, rackingSvg(), "racking-bays.png"),
    stool: await picture(db, tamsin, stoolSvg(), "ridgeway-stool.png"),
    aisle: await picture(db, tamsin, aisleSvg(), "velmora-aisle.png"),
  };
  for (const name of PHOTOS) await photo(db, tamsin, name);
  const have = new Set((await listTemplates(db)).map((x) => x.name));
  const keep = async (name: string, description: string, document: EmailDocument) => {
    if (have.has(name)) return;
    const made = await createTemplate(db, tamsin, { name, description, document });
    if ("error" in made) throw new Error(`${name}: ${made.error}`);
  };
  await keep("November newsletter", "The monthly newsletter: racking checks, the new stool and the open day.", newsletter(images));
  await keep("2027 price book", "Announcement: new prices from 1 January, to trade customers.", priceUpdate());
  await keep("Spring open day invitation", "The Columbus showroom, Thursday 19 March.", openDay());
  await keep("Holiday hours letter", "A plain thank-you with the office's holiday hours.", letter());
  // The rest is still the starter's placeholders, which is what Before it goes flags.
  if (!have.has("January newsletter") && !have.has("Monthly newsletter (starter)")) {
    const made = await createTemplate(db, tamsin, {
      name: "January newsletter",
      description: "Started from the monthly newsletter starter: the heading and the opening are written, the stories are not yet.",
      starter: STARTERS[0]!.id,
    });
    if ("error" in made) throw new Error(made.error);
    const [heading, opening, ...rest] = made.document.blocks;
    if (heading?.type === "heading" && opening?.type === "text") {
      const written = await updateTemplate(db, tamsin, made.id, {
        document: {
          ...made.document,
          blocks: [
            { ...heading, content: [h("January at Larkmoor")] },
            { ...opening, content: doc(p(t("Hello "), firstName, t(",")), p(t("A new year, our 2027 price book and the date of the spring open day: here is what January brings."))) },
            ...rest,
          ],
        },
      });
      if ("error" in written) throw new Error(written.error);
    }
  }
  await db.execute(sql`UPDATE templates SET updated_at = now() - interval '9 days', created_at = now() - interval '20 days' WHERE name = '2027 price book' AND created_at > now() - interval '1 hour'`);
  await db.execute(sql`UPDATE templates SET updated_at = now() - interval '4 days', created_at = now() - interval '12 days' WHERE name = 'Spring open day invitation' AND created_at > now() - interval '1 hour'`);
  await db.execute(sql`UPDATE templates SET updated_at = now() - interval '15 days', created_at = now() - interval '30 days' WHERE name = 'Holiday hours letter' AND created_at > now() - interval '1 hour'`);
  await db.execute(sql`UPDATE templates SET updated_at = now() - interval '3 hours', created_at = now() - interval '10 days' WHERE name = 'November newsletter' AND created_at > now() - interval '1 hour'`);
  await db.execute(sql`UPDATE templates SET updated_at = now() - interval '22 hours', created_at = now() - interval '1 day' WHERE name = 'January newsletter' AND created_at > now() - interval '1 hour'`);

  await seedCampaigns(db, tamsin, { newsletter: newsletterTopic, product: productTopic, events: eventsTopic });
  await seedResults(db, tamsin, { newsletter: newsletterTopic });
  await seedForm(db, tamsin, { newsletter: newsletterTopic, events: eventsTopic });
  await seedWaiting(db, { newsletter: newsletterTopic });
  await seedWaitingForm(db, { product: productTopic });
  // scripts/seed/areas.ts says the order.
  const areaCtx = { db, tamsin, agent: await agentUser(db), topics: { newsletter: newsletterTopic, product: productTopic, events: eventsTopic }, now: new Date() };
  await seedAreas(areaCtx);
  // Drafts that point at social's posts and series, the pages, the journeys and the feedback seeded above.
  await seedStudioEverywhere(areaCtx);
  // Once every area's destinations, sequences, scores and guides exist.
  await seedJourneyKinds(areaCtx);
  // The states the parts above do not reach.
  await seedContentMore(areaCtx);
  await seedContentRest(areaCtx);
  // A site switched off was last changed when it was turned off, so Sites, latest changed first, opens on
  // the live one.
  await db.execute(sql`UPDATE sites SET updated_at = switched_off_at WHERE switched_off_at IS NOT NULL AND updated_at > switched_off_at`);
  // After every area it draws on (the voice, the accounts, the mentions, the topics) is seeded.
  await seedPracticeAi(areaCtx);
  await importsDone(db);
  // Who joined by a form joined when they first signed up, with the campaigns and the welcome that date
  // brings.
  await dateTheJoiners(areaCtx);
  await dateTheStory(db, { product: productTopic, events: eventsTopic, newsletter: newsletterTopic });
  // The first people Contacts shows (newest first), once every seed has added its people.
  await seedNewestPeople(areaCtx);
  // The returns, digest, funnel builds and retention of every visit made since analytics' part, so a
  // second run adds none.
  await seedAnalyticsLast(areaCtx);
  // Before the practice Fennec's book is written, so its people (each given a Fennec id) are in Fennec
  // too.
  await seedCallsAndWhatsApp(areaCtx);
  await seedSupport(areaCtx);
  // What the parts above gave Fennec is written into the practice Fennec and read back through the link,
  // so every screen reads one Fennec.
  await seedPracticeFennec(areaCtx);
  // After every area's own, each part with its switch only (PAMPAS_FAKE_DIR, ARCTIC_FAKE_DIR,
  // CORSAC_FAKE_DIR, LIBRARY_FAKE_DIR).
  await seedPracticeLinks(areaCtx);
  // The practice Pampas's registrants joined by a form after the joiners were dated above: dated now the
  // same way, so a first and a second run agree on who Contacts' newest are.
  await dateTheJoiners(areaCtx);
  await db.execute(sql`
    UPDATE audit_events a SET at = c.created_at FROM contacts c
    WHERE a.action = 'contact.created' AND c.id = a.target_id AND c.source = 'form' AND a.at > c.created_at`);
  // The practice Pampas's registrants joined after the newest people above were given their history: the
  // newest are read again, and their visits closed as above.
  await seedNewestPeople(areaCtx);
  await seedAnalyticsLast(areaCtx);
  await seedMemberSignIn(db, { email: MEMBER_EMAIL, password: MEMBER_PASSWORD });
  // Last: every stored count is taken once the contacts it counts exist.
  await refreshSegmentCounts(db);

  const count = (await db.select({ n: sql<number>`count(*)::int` }).from(contacts))[0]!.n;
  const sent = (await listCampaigns(db, { limit: 100 })).rows.length;
  console.log("");
  console.log(`${HEAD.name}'s preview is seeded: ${count} contacts, ${(await listTemplates(db)).length} templates, ${(await listSegments(db)).length} segments, ${sent} campaigns.`);
  console.log(`  Sign in at: ${env().BASE_URL}/login`);
  const signupForm = (await listForms(db)).find((f) => f.name === "Newsletter sign-up");
  if (signupForm) console.log(`  Sign-up:    ${env().BASE_URL}/s/${signupForm.publicKey}`);
  console.log(`  Email:      ${EMAIL}`);
  console.log(`  Password:   ${PASSWORD}`);
  console.log(`  A member:   ${MEMBER_EMAIL}`);
  console.log(`  Password:   ${MEMBER_PASSWORD}`);
}

/** Nothing here is sent: the newsletter's hand-over is recorded as it would have been. */
async function seedCampaigns(db: ReturnType<typeof getDb>, tamsin: User, topic: { newsletter: string; product: string; events: string }) {
  const have = new Set((await listCampaigns(db, { limit: 100 })).rows.map((c) => c.name));
  const templates = await listTemplates(db);
  const templateId = (name: string) => templates.find((x) => x.name === name)!.id;
  const draft = async (name: string, template: string, change: Parameters<typeof updateCampaign>[3]) => {
    const made = await createCampaign(db, tamsin, { from: { kind: "template", templateId: templateId(template) }, name });
    if ("error" in made) throw new Error(`${name}: ${made.error}`);
    const ready = await updateCampaign(db, tamsin, made.id, change);
    if ("error" in ready) throw new Error(`${name}: ${ready.error}`);
    return ready;
  };

  if (!have.has("November newsletter")) {
    const c = await draft("November newsletter", "November newsletter", { subject: "Racking checks, a new stool and our open day", topicId: topic.newsletter, audience: "topic" });
    const started = daysAgoAt(6, "10:05");
    const frozen = await freezeOf(db, c, started);
    if ("error" in frozen) throw new Error(frozen.error);
    await db.update(campaigns).set({ state: "sending", stage: "send", frozen, startedAt: started, watchFrom: started, releasedBy: tamsin.id, updatedAt: started }).where(eq(campaigns.id, c.id));
    while (!(await fanoutPage(db, c.id)));
    await db.execute(sql`
      UPDATE campaign_recipients SET state = 'sent', attempts = 1, allowance_taken = true, provider_message_id = 'seed-' || contact_id,
        first_attempt_at = ${started.toISOString()}::timestamptz + (abs(hashtext(contact_id)) % 1200) * interval '1 second',
        sent_at = ${started.toISOString()}::timestamptz + (abs(hashtext(contact_id)) % 1200) * interval '1 second'
      WHERE campaign_id = ${c.id} AND state = 'queued'`);
    const sent = await db.select({ contactId: campaignRecipients.contactId, email: campaignRecipients.email }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.state, "sent")));
    // Picked by address, the same on every run, and never a person the stories name.
    const fates = stablePick(sent, await storyContacts(db), "november-fate");
    const fate = new Map<string, "hard" | "soft" | "complaint">([...[7, 41, 88].map((n) => [fates[n]?.contactId ?? "", "hard"] as const), [fates[63]?.contactId ?? "", "soft"], [fates[50]?.contactId ?? "", "complaint"]]);
    const rows = [...sent].sort((a, b) => pickKey(a.email).localeCompare(pickKey(b.email)));
    for (const [i, r] of rows.entries()) {
      const base = { provider: "resend" as const, deliveryId: `seed_${r.contactId}`, messageId: `seed-${r.contactId}`, tags: { app: "growth", email_type: "campaign", campaign_id: c.id, contact_id: r.contactId }, to: [r.email], at: new Date(started.getTime() + 25 * 60_000 + i * 1000) };
      const f = fate.get(r.contactId);
      if (f === "hard") await applyReport(db, { ...base, type: "bounced", bounce: "hard", detail: "550 5.1.1 The email account that you tried to reach does not exist" });
      else if (f === "soft") await applyReport(db, { ...base, type: "bounced", bounce: "soft", detail: "452 4.2.2 The recipient's inbox is out of storage space" });
      else if (f === "complaint") await applyReport(db, { ...base, type: "complained" });
      // A finished send has every message's word.
      else await applyReport(db, { ...base, type: "delivered" });
    }
    const finished = new Date(started.getTime() + 22 * 60_000);
    await db.update(campaigns).set({ state: "sent", finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, c.id));
    const counts = await refreshCounts(db, c.id);
    await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "campaign.released", targetType: "campaign", targetId: c.id, meta: { recipients: counts.total - counts.skipped } });
    await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: c.id, meta: { count: counts.handed } });
  }

  if (!have.has("Spring open day invitation")) {
    const c = await draft("Spring open day invitation", "Spring open day invitation", { subject: "You're invited: the Columbus showroom, Thursday 19 March", topicId: topic.events, audience: "topic" });
    // A Tuesday about eight weeks on, 14:00 UTC: far enough ahead that the preview's own worker never sends
    // it, since the practice mail has no service reports.
    const at = new Date(Date.now() + 56 * 86_400_000);
    at.setUTCDate(at.getUTCDate() + ((9 - at.getUTCDay()) % 7 || 7));
    at.setUTCHours(14, 0, 0, 0);
    const scheduled = await releaseCampaign(db, tamsin, c.id, { via: "screen", at: at.toISOString() });
    if ("error" in scheduled) console.warn(`The open day invitation was left a draft: ${scheduled.error}`);
  }

  if (!have.has("2027 price book")) {
    const segment = (await listSegments(db)).find((x) => x.name === "Trade customers");
    await draft("2027 price book", "2027 price book", {
      subject: "Our 2027 prices, a month ahead",
      topicId: topic.product,
      audience: segment ? "segment" : "topic",
      ...(segment ? { segmentId: segment.id } : {}),
      stage: "check",
    });
  }
}

/**
 * Each is a real submit through Growth's own sign-up and confirmation, then dated back; the confirmation
 * emails of those days are not sent again.
 */
async function seedForm(db: ReturnType<typeof getDb>, tamsin: User, topic: { newsletter: string; events: string }) {
  if ((await listForms(db)).some((f) => f.name === "Newsletter sign-up") || (await listForms(db, { archived: true })).some((f) => f.name === "Newsletter sign-up")) return;
  const form = await createForm(db, tamsin, {
    name: "Newsletter sign-up",
    title: "The Larkmoor newsletter",
    intro: "Once a month: new lines, racking safety notes and the dates of our showroom open days. Nothing more than that.",
    topicMode: "choose",
    topicIds: [topic.newsletter, topic.events],
    fields: [
      { field: "first_name", label: "First name", required: false },
      { field: "company", label: "Company", required: false },
    ],
    consentWording: "Yes, send me what I ticked from Larkmoor Supply Co. by email. I can unsubscribe at any time with the link in every email.",
    afterMessage: "Thank you. The first newsletter goes out at the start of next month.",
    tags: ["website"],
    allowedOrigins: [SITE],
    // This one confirms by email: its story is the confirmed, the waiting and the run-out.
    confirm: true,
  }, { via: "screen" });
  if ("error" in form) throw new Error(`Newsletter sign-up: ${form.error}`);
  const BROWSERS = [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  ];
  const HOMES = ["homemail", "postbox", "mailhouse"];
  const made: Array<{ id: string; daysAgo: number; fate: "confirmed" | "pending" | "expired" }> = [];
  for (let i = 0; i < 36; i++) {
    const first = FIRST[pick(`form-first:${i}`, FIRST.length)]!;
    const last = LAST[pick(`form-last:${i}`, LAST.length)]!;
    const email = `${first}.${last}${i}@${HOMES[i % HOMES.length]}.example`.toLowerCase();
    const values = new FormData();
    values.set("email", email);
    values.set("first_name", first);
    if (pick(`form-company:${i}`, 3) === 0) values.set("company", COMPANIES[pick(`form-co:${i}`, COMPANIES.length)]![0]);
    values.append("topic", topic.newsletter);
    if (pick(`form-events:${i}`, 3) === 0) values.append("topic", topic.events);
    values.set("consent", "yes");
    values.set("started", startStamp(form.id, Date.now() - 40_000));
    await submitSignup(db, form, { values, ip: `203.0.113.${10 + i}`, userAgent: BROWSERS[i % BROWSERS.length]!, page: i % 4 === 0 ? "embed" : "hosted" });
    const [row] = await db.select({ id: formSignups.id }).from(formSignups).innerJoin(contacts, eq(contacts.id, formSignups.contactId)).where(and(eq(formSignups.formId, form.id), eq(contacts.normalizedEmail, email))).limit(1);
    if (!row) continue;
    const fate = i >= 34 ? "expired" : i >= 28 ? "pending" : "confirmed";
    // The newest this week; the pending ones from the last few days, the expired ones older.
    made.push({ id: row.id, fate, daysAgo: fate === "pending" ? 1 + pick(`form-day:${i}`, 4) : fate === "expired" ? 12 + pick(`form-day:${i}`, 8) : pick(`form-day:${i}`, 30) });
  }
  const atOf = (m: { id: string; daysAgo: number }) => new Date(Date.now() - m.daysAgo * DAY - pick(`form-hour:${m.id}`, 20) * 3_600_000);
  // Dated back before they are confirmed: the confirmation records each sign-up's touch at the sign-up's
  // own time.
  for (const m of made) await db.update(formSignups).set({ createdAt: atOf(m) }).where(eq(formSignups.id, m.id));
  for (const m of made.filter((x) => x.fate === "confirmed")) {
    const [s] = await db.select().from(formSignups).where(eq(formSignups.id, m.id)).limit(1);
    if (s?.expiresAt) await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()));
  }
  // Their confirmation emails went on the days they signed up: none is sent again now.
  if (made.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made.map((m) => m.id)}`);
  for (const m of made) {
    const at = atOf(m);
    const confirmedAt = new Date(at.getTime() + (4 + pick(`form-wait:${m.id}`, 90)) * 60_000);
    await db
      .update(formSignups)
      .set({
        createdAt: at,
        lastMailedAt: at,
        expiresAt: new Date(at.getTime() + 7 * DAY),
        ...(m.fate === "confirmed" ? { confirmedAt } : {}),
      })
      .where(eq(formSignups.id, m.id));
    if (m.fate === "expired") {
      await db.execute(sql`UPDATE form_signups SET state = 'expired', expired_at = ${new Date(at.getTime() + 7 * DAY).toISOString()}, token_digest = NULL, evidence = evidence - 'ip' - 'user_agent' WHERE id = ${m.id}`);
    }
    if (m.fate === "confirmed") await db.execute(sql`UPDATE form_signups SET evidence = jsonb_set(evidence, '{confirmed_at}', to_jsonb(${confirmedAt.toISOString()}::text)) WHERE id = ${m.id}`);
    await db.execute(sql`UPDATE form_signups SET evidence = jsonb_set(evidence, '{at}', to_jsonb(${at.toISOString()}::text)) WHERE id = ${m.id}`);
    await db.execute(sql`UPDATE contacts SET created_at = ${at.toISOString()}, updated_at = ${at.toISOString()} WHERE id = (SELECT contact_id FROM form_signups WHERE id = ${m.id}) AND source = 'form'`);
  }
}

/**
 * Once Tamsin has released it or sent it back, the next run asks again with a reminder, so the preview
 * always has one waiting.
 */
/** Made once, by its address. */
async function agentUser(db: ReturnType<typeof getDb>): Promise<User> {
  const [found] = await db.select().from(users).where(eq(users.email, "agent@larkmoor-supply.example")).limit(1);
  return found ?? (await db.insert(users).values({ id: newId("usr"), email: "agent@larkmoor-supply.example", name: "Your agent", role: "member", kind: "agent" }).returning())[0]!;
}

async function seedWaiting(db: ReturnType<typeof getDb>, topic: { newsletter: string }) {
  const all = (await listCampaigns(db, { limit: 100 })).rows;
  if (all.some((c) => c.state === "waiting")) return;
  const ask = [
    {
      name: "Holiday hours",
      subject: "Our holiday hours, and the last day to order",
      previewLine: "The office closes from 24 December to 1 January.",
      note: "Last year's letter went out on the 20th and orders kept arriving in the closed week. This one goes on a Monday afternoon, well ahead of it: last year's wording, with this year's dates checked against the shared holiday calendar.",
    },
    {
      name: "Holiday hours, a reminder",
      subject: "A reminder: our holiday hours",
      previewLine: "The office closes from 24 December to 1 January.",
      note: "A short reminder a week before we close, which three trade customers asked for after last year. The same wording and dates as the first letter, to the newsletter.",
    },
  ].find((x) => !all.some((c) => c.name === x.name));
  if (!ask) return;
  const agent = await agentUser(db);
  const template = (await listTemplates(db)).find((x) => x.name === "Holiday hours letter");
  const made = await createCampaign(db, agent, { name: ask.name, ...(template ? { from: { kind: "template", templateId: template.id } } : {}) });
  if ("error" in made) throw new Error(`${ask.name}: ${made.error}`);
  const ready = await updateCampaign(db, agent, made.id, { subject: ask.subject, previewLine: ask.previewLine, topicId: topic.newsletter, audience: "topic" });
  if ("error" in ready) throw new Error(`${ask.name}: ${ready.error}`);
  // The Monday two weeks after next, 15:00 UTC: still ahead after the demo's first two weeks.
  const at = new Date();
  at.setUTCDate(at.getUTCDate() + ((8 - at.getUTCDay()) % 7 || 7) + 14);
  at.setUTCHours(15, 0, 0, 0);
  const asked = await releaseCampaign(db, agent, made.id, { via: "screen", at: at.toISOString(), note: ask.note });
  if ("error" in asked) console.warn(`${ask.name} was left a draft: ${asked.error}`);
}

/**
 * Made through a tool while the hold is on, so it is made switched off. Made once, by its name; once a
 * person has turned it on or sent it back, it is left as they left it.
 */
async function seedWaitingForm(db: ReturnType<typeof getDb>, topic: { product: string }) {
  const named = (f: { name: string }) => f.name === "Price book requests";
  if ((await listForms(db)).some(named) || (await listForms(db, { archived: true })).some(named)) return;
  const made = await createForm(
    db,
    await agentUser(db),
    {
      name: "Price book requests",
      title: "Get the 2027 trade price book",
      intro: "Leave your address and we will send the price book the day it is out, with what changed and why.",
      topicIds: [topic.product],
      buttonLabel: "Send me the price book",
    },
    { via: "tool", note: "People asked for the price book at the open day. This takes their address for Product updates and the book goes when it is out; turn it on once you are happy with the words." },
  );
  if ("error" in made) throw new Error(`Price book requests: ${made.error}`);
  if (made.switchedOffAt === null) console.warn("Price book requests takes sign-ups at once: the agent hold is off on this server.");
}

/**
 * The worker runs the trade show import; the seed waits for it (two minutes at most), so what follows
 * counts its contacts.
 */
async function importsDone(db: ReturnType<typeof getDb>) {
  for (let i = 0; i < 120; i++) {
    if (!(await listImports(db)).some((x) => x.state === "queued" || x.state === "running")) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.warn("The trade show import has not finished: is the worker running? Segment counts leave its contacts out.");
}

/**
 * Each record made in this run, and its activity entry, is moved to when it would have been made.
 * Entries with no target id are matched to their record by the moment they were written, which is the
 * same transaction's. Only what this run made is touched, so a second run changes nothing.
 */
async function dateTheStory(db: ReturnType<typeof getDb>, topic: { product: string; events: string; newsletter: string }) {
  const thisRun = sql`now() - interval '1 hour'`;
  const daysAgo = (n: number) => sql`now() - ${`${n} days`}::interval`;

  // Matched by moment, before their records move.
  await db.execute(sql`
    UPDATE audit_events s SET at = c.created_at + interval '3 minutes'
    FROM audit_events e JOIN contacts c ON c.id = e.target_id
    WHERE s.action = 'subscription.subscribed' AND (s.meta->>'count')::int = 1 AND s.at > ${thisRun}
      AND e.action = 'contact.created' AND e.at = s.at`);
  const listedAt = sql`CASE
      WHEN s.source = 'member' THEN now() - (10 + abs(hashtext(s.normalized_email)) % 70) * interval '1 day'
      ELSE coalesce(
        (SELECT coalesce(r.bounced_at, r.complained_at, r.report_at) FROM campaign_recipients r
          WHERE r.email = s.normalized_email AND r.state IN ('bounced', 'complained') ORDER BY 1 LIMIT 1),
        now() - (120 + abs(hashtext(s.normalized_email)) % 120) * interval '1 day')
    END`;
  await db.execute(sql`
    UPDATE audit_events a SET at = ${listedAt}
    FROM suppressions s
    WHERE a.action IN ('suppression.added', 'mail.bounced', 'mail.complained') AND a.at > ${thisRun} AND a.at = s.created_at`);
  await db.execute(sql`UPDATE suppressions s SET created_at = ${listedAt} WHERE s.created_at > ${thisRun}`);

  await db.execute(sql`UPDATE users SET created_at = ${daysAgo(560)} WHERE email = ${EMAIL} AND created_at > ${thisRun}`);
  for (const [name, made, archived] of [
    ["Newsletter", 559, null],
    ["Product updates", 420, null],
    ["Events and open days", 300, null],
    ["Trade show 2025", 400, 45],
  ] as const) {
    await db.execute(sql`
      UPDATE topics SET created_at = ${daysAgo(made)}, updated_at = ${daysAgo(archived ?? made)}, archived_at = ${archived === null ? sql`archived_at` : daysAgo(archived)}
      WHERE name = ${name} AND created_at > ${thisRun}`);
  }
  for (const [name, made, archived] of [
    ["Trade customers", 150, null],
    ["Midwest newsletter readers", 90, null],
    ["Warehousing and logistics", 45, null],
    ["Joined in the last 90 days", 30, null],
    ["Autumn open day guests", 75, 40],
  ] as const) {
    await db.execute(sql`
      UPDATE segments SET created_at = ${daysAgo(made)}, updated_at = ${daysAgo(archived ?? made)}, archived_at = ${archived === null ? sql`archived_at` : daysAgo(archived)}
      WHERE name = ${name} AND created_at > ${thisRun}`);
  }
  await db.execute(sql`UPDATE images SET created_at = ${daysAgo(10)} WHERE created_at > ${thisRun}`);
  await db.execute(sql`UPDATE sending_domains SET created_at = ${daysAgo(120)}, updated_at = ${daysAgo(120)} WHERE created_at > ${thisRun}`);
  await db.execute(sql`UPDATE senders SET created_at = ${daysAgo(119)}, updated_at = ${daysAgo(119)} WHERE created_at > ${thisRun}`);
  await db.execute(sql`UPDATE forms SET created_at = ${daysAgo(35)}, updated_at = ${daysAgo(35)} WHERE created_at > ${thisRun}`);
  await db.execute(sql`
    UPDATE imports SET created_at = ${daysAgo(24)}, confirmed_at = ${daysAgo(24)} + interval '2 minutes', started_at = ${daysAgo(24)} + interval '2 minutes',
      finished_at = ${daysAgo(24)} + interval '3 minutes'
    WHERE created_at > ${thisRun} AND finished_at IS NOT NULL`);
  await db.execute(sql`
    UPDATE contacts SET created_at = ${daysAgo(24)} + interval '3 minutes', updated_at = ${daysAgo(24)} + interval '3 minutes'
    WHERE source = 'import' AND created_at > ${thisRun}`);
  await db.execute(sql`
    UPDATE campaigns SET created_at = CASE
        WHEN started_at IS NOT NULL THEN started_at - interval '3 days'
        WHEN state = 'waiting' AND asked_at IS NOT NULL THEN asked_at - interval '20 minutes'
        WHEN state = 'scheduled' THEN now() - interval '2 days'
        ELSE now() - interval '4 days'
      END
    WHERE created_at > ${thisRun}`);
  await db.execute(sql`UPDATE campaigns SET updated_at = created_at + interval '2 hours' WHERE state = 'draft' AND updated_at > ${thisRun}`);
  await db.execute(sql`UPDATE campaigns SET updated_at = created_at + interval '1 day' WHERE state = 'scheduled' AND updated_at > ${thisRun}`);

  const entry = (actions: string[], to: ReturnType<typeof sql>, from: ReturnType<typeof sql>, where: ReturnType<typeof sql>) =>
    db.execute(sql`UPDATE audit_events a SET at = ${to} FROM ${from} WHERE a.action IN ${actions} AND a.at > ${thisRun} AND ${where}`);
  await entry(["contact.created"], sql`c.created_at`, sql`contacts c`, sql`c.id = a.target_id`);
  await entry(["template.created"], sql`t.created_at`, sql`templates t`, sql`t.id = a.target_id`);
  await entry(["template.updated"], sql`t.updated_at`, sql`templates t`, sql`t.id = a.target_id`);
  await entry(["image.uploaded"], sql`i.created_at`, sql`images i`, sql`i.id = a.target_id`);
  await entry(["segment.created"], sql`g.created_at`, sql`segments g`, sql`g.id = a.target_id`);
  await entry(["segment.archived"], sql`g.archived_at`, sql`segments g`, sql`g.id = a.target_id AND g.archived_at IS NOT NULL`);
  await entry(["topic.created"], sql`t.created_at`, sql`topics t`, sql`t.id = a.target_id`);
  await entry(["topic.archived"], sql`t.archived_at`, sql`topics t`, sql`t.id = a.target_id AND t.archived_at IS NOT NULL`);
  await entry(["domain.added"], sql`d.created_at`, sql`sending_domains d`, sql`d.id = a.target_id`);
  await entry(["sender.created"], sql`x.created_at`, sql`senders x`, sql`x.id = a.target_id`);
  await entry(["form.created"], sql`f.created_at`, sql`forms f`, sql`f.id = a.target_id`);
  await entry(["import.started"], sql`i.created_at`, sql`imports i`, sql`i.id = a.target_id`);
  await entry(["import.finished"], sql`i.finished_at`, sql`imports i`, sql`i.id = a.target_id AND i.finished_at IS NOT NULL`);
  await entry(["user.first_manager"], sql`u.created_at`, sql`users u`, sql`u.id = a.target_id`);
  await entry(["company.renamed"], sql`u.created_at + interval '10 minutes'`, sql`users u`, sql`u.email = ${EMAIL}`);
  await entry(["company.address_set"], sql`u.created_at + interval '20 minutes'`, sql`users u`, sql`u.email = ${EMAIL}`);
  await entry(["campaign.created"], sql`c.created_at`, sql`campaigns c`, sql`c.id = a.target_id`);
  await entry(["campaign.updated"], sql`c.created_at + CASE WHEN c.state = 'waiting' THEN interval '5 minutes' ELSE interval '1 hour' END`, sql`campaigns c`, sql`c.id = a.target_id`);
  await entry(["campaign.subject_test_set"], sql`c.created_at + interval '2 hours'`, sql`campaigns c`, sql`c.id = a.target_id`);
  await entry(["campaign.released"], sql`c.started_at`, sql`campaigns c`, sql`c.id = a.target_id AND c.started_at IS NOT NULL`);
  await entry(["campaign.scheduled"], sql`c.updated_at`, sql`campaigns c`, sql`c.id = a.target_id`);
  await entry(["campaign.subject_test_decided"], sql`c.test_decided_at`, sql`campaigns c`, sql`c.id = a.target_id AND c.test_decided_at IS NOT NULL`);
  await entry(["campaign.sent"], sql`c.finished_at`, sql`campaigns c`, sql`c.id = a.target_id AND c.finished_at IS NOT NULL`);
  await db.execute(sql`
    UPDATE audit_events SET at = CASE
        WHEN action = 'subscription.unsubscribed' THEN ${daysAgo(20)}
        WHEN target_id = ${topic.product} THEN ${daysAgo(60)}
        ELSE ${daysAgo(50)}
      END
    WHERE action IN ('subscription.subscribed', 'subscription.unsubscribed') AND at > ${thisRun} AND (meta->>'count')::int > 1
      AND target_id IN (${topic.product}, ${topic.events}, ${topic.newsletter})`);
}

/** In hours, most of them early: how a newsletter's readers come to it. */
const hoursAfter = (seed: string, scale: number, cap: number): number => Math.min(cap, -Math.log(1 - pick(seed, 10_000) / 10_000) * scale);
/** Never later than a few minutes ago. */
const after = (at: Date, hours: number): Date => new Date(Math.min(at.getTime() + hours * 3_600_000, Date.now() - 5 * 60_000));

/**
 * Recorded through Growth's own functions (`recordClick`, `recordOpen`, the reader's unsubscribe), so
 * every total on the pages is what the real code makes of it.
 */
async function seedResults(db: ReturnType<typeof getDb>, tamsin: User, topic: { newsletter: string }) {
  const byName = async (name: string) => (await db.select().from(campaigns).where(eq(campaigns.name, name)).limit(1))[0];
  const november = await byName("November newsletter");
  if (november?.frozen) {
    // As a release stores them: the seed marked it sent by hand. Without them every click is refused as a
    // link this server never sent.
    const links = november.frozen.tracking?.links ?? linksOf(november.frozen.document);
    if (!november.frozen.tracking) await db.update(campaigns).set({ frozen: { ...november.frozen, tracking: { links } } }).where(eq(campaigns.id, november.id));
    if (links.length) await db.insert(campaignLinks).values(links.map((l) => ({ id: l.id, campaignId: november.id, position: l.position, blockId: l.blockId, kind: l.kind, destination: l.href, words: l.words, untracked: l.untracked }))).onConflictDoNothing();
    const fresh = (await byName("November newsletter"))!;
    if (!(await hasEvents(db, fresh.id))) await readersOf(db, fresh, fresh.frozen!.tracking!.links, { open: 30, click: 7, favourite: "Book a check", unsubscribes: 3, scanners: 2 });
  }

  if (!(await byName("2027 price book, newsletter readers"))) {
    const template = (await listTemplates(db)).find((x) => x.name === "2027 price book");
    if (!template) return;
    const made = await createCampaign(db, tamsin, { from: { kind: "template", templateId: template.id }, name: "2027 price book, newsletter readers" });
    if ("error" in made) throw new Error(made.error);
    await updateCampaign(db, tamsin, made.id, { subject: "Our 2027 prices, a month ahead", topicId: topic.newsletter, audience: "topic" });
    const tested = await setSubjectTest(db, tamsin, made.id, { subject: "Your 2027 price book is ready to download", sharePercent: 30, waitMinutes: 240, pick: "auto" });
    if ("error" in tested) throw new Error(tested.error);
    const started = daysAgoAt(9, "09:30");
    const frozen = await freezeOf(db, tested, started);
    if ("error" in frozen) throw new Error(frozen.error);
    const links = frozen.tracking?.links ?? [];
    if (links.length) await db.insert(campaignLinks).values(links.map((l) => ({ id: l.id, campaignId: made.id, position: l.position, blockId: l.blockId, kind: l.kind, destination: l.href, words: l.words, untracked: l.untracked })));
    // Paused while it is written in, so the sending worker never takes it up; it is marked sent at the end.
    await db.update(campaigns).set({ state: "paused", pauseReason: "person", stage: "send", frozen, startedAt: started, watchFrom: started, releasedBy: tamsin.id, updatedAt: started }).where(eq(campaigns.id, made.id));
    while (!(await fanoutPage(db, made.id)));
    await dealTestByAddress(db, made.id);
    const sentRows = async (where: ReturnType<typeof sql>, from: Date) => {
      await db.execute(sql`
        UPDATE campaign_recipients SET state = 'sent', attempts = 1, allowance_taken = true, provider_message_id = 'seed-' || campaign_id || '-' || contact_id,
          first_attempt_at = ${from.toISOString()}::timestamptz + (abs(hashtext(contact_id)) % 600) * interval '1 second',
          sent_at = ${from.toISOString()}::timestamptz + (abs(hashtext(contact_id)) % 600) * interval '1 second'
        WHERE campaign_id = ${made.id} AND state = 'queued' AND ${where}`);
      const rows = await db.select({ contactId: campaignRecipients.contactId, email: campaignRecipients.email, sentAt: campaignRecipients.sentAt }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, made.id), eq(campaignRecipients.state, "sent")));
      // A finished send has every message's word.
      for (const r of rows) {
        await applyReport(db, { provider: "resend", type: "delivered", deliveryId: `seed_pb_${r.contactId}`, messageId: `seed-${made.id}-${r.contactId}`, tags: { app: "growth", email_type: "campaign", campaign_id: made.id, contact_id: r.contactId }, to: [r.email], at: new Date(r.sentAt!.getTime() + 20_000) });
      }
    };
    await sentRows(sql`in_test`, started);
    const halves = await db.select().from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, made.id), eq(campaignRecipients.inTest, true)));
    const download = links.find((l) => !l.untracked) ?? null;
    for (const r of halves) {
      if (!download || r.state !== "delivered") continue;
      const clicks = pick(`pb-click:${r.email.toLowerCase()}`, 100) < (r.variant === "b" ? 22 : 6);
      const opens = clicks || pick(`pb-open:${r.email.toLowerCase()}`, 100) < (r.variant === "b" ? 48 : 41);
      const openAt = after(r.sentAt!, 0.1 + hoursAfter(`pb-open-at:${r.email.toLowerCase()}`, 1.2, 3.5));
      if (opens) await recordOpen(db, { campaignId: made.id, contactId: r.contactId, at: openAt, userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1" });
      if (clicks) await recordClick(db, { linkId: download.id, contactId: r.contactId, at: after(openAt, 0.05), userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36" });
    }
    const decideAt = after(started, 4.25);
    await db.update(campaigns).set({ state: "sending", testPhase: "waiting", testDecideAt: decideAt }).where(eq(campaigns.id, made.id));
    const decided = await decideTest(db, made.id, after(decideAt, 0.01));
    await db.update(campaigns).set({ state: "paused" }).where(eq(campaigns.id, made.id));
    if (decided) {
      await sentRows(sql`NOT in_test`, after(decideAt, 0.02));
      const fresh = (await byName("2027 price book, newsletter readers"))!;
      const rest = await db.select().from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, made.id), eq(campaignRecipients.inTest, false), eq(campaignRecipients.state, "delivered")));
      await readersOf(db, fresh, links, { open: 46, click: 18, favourite: download?.words ?? "", unsubscribes: 1, scanners: 0, only: new Set(rest.map((r) => r.contactId)) });
    }
    const finished = after(decideAt, 0.3);
    await db.update(campaigns).set({ state: "sent", pauseReason: null, finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, made.id));
    const counts = await refreshCounts(db, made.id);
    await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "campaign.released", targetType: "campaign", targetId: made.id, meta: { recipients: counts.total - counts.skipped } });
    await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: made.id, meta: { count: counts.handed } });
  }
}

async function hasEvents(db: ReturnType<typeof getDb>, campaignId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`SELECT 1 AS x FROM email_events WHERE campaign_id = ${campaignId} LIMIT 1`)) as unknown as unknown[];
  return Boolean(row);
}

async function readersOf(
  db: ReturnType<typeof getDb>,
  c: typeof campaigns.$inferSelect,
  links: readonly FrozenLink[],
  how: { open: number; click: number; favourite: string; unsubscribes: number; scanners: number; only?: Set<string> },
) {
  const tracked = links.filter((l) => !l.untracked);
  if (!tracked.length) return;
  const favourite = tracked.find((l) => l.words === how.favourite) ?? tracked[0]!;
  // In address order, each reader's chances keyed by the campaign's name and their address (never a run's
  // random ids), so the same people open, click and leave on every run; nobody a story names unsubscribes.
  const rows = (await db.select().from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.state, "delivered"))))
    .filter((r) => !how.only || how.only.has(r.contactId))
    .sort((a, b) => pickKey(a.email).localeCompare(pickKey(b.email)));
  const story = await storyContacts(db);
  const browser = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
  const proxy = "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
  let scanners = how.scanners;
  // Readers who left from this email already count towards the few.
  const [gone] = (await db.execute(sql`SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = ${c.id} AND unsubscribed_at IS NOT NULL`)) as unknown as Array<{ n: number }>;
  let left = Math.max(0, how.unsubscribes - (gone?.n ?? 0));
  for (const r of rows) {
    const went = r.sentAt!;
    // A company's mail scanner: every link, seconds after the message arrived.
    if (scanners > 0 && pick(`scan:${c.name}:${r.email}`, 100) < 8) {
      scanners--;
      for (const [i, l] of tracked.entries()) await recordClick(db, { linkId: l.id, contactId: r.contactId, at: new Date(went.getTime() + 4_000 + i * 900), userAgent: "Mozilla/5.0 (compatible; link checker)" });
      continue;
    }
    const opens = pick(`open:${c.name}:${r.email}`, 100) < how.open;
    const clicks = pick(`click:${c.name}:${r.email}`, 1000) < how.click * 10;
    const firstOpen = after(went, 0.05 + hoursAfter(`open-at:${c.name}:${r.email}`, 9, 150));
    if (opens || clicks) {
      await recordOpen(db, { campaignId: c.id, contactId: r.contactId, at: firstOpen, userAgent: pick(`ua:${r.contactId}`, 3) === 0 ? proxy : browser });
      if (pick(`again:${c.name}:${r.email}`, 100) < 25) await recordOpen(db, { campaignId: c.id, contactId: r.contactId, at: after(firstOpen, 2 + hoursAfter(`again-at:${r.contactId}`, 12, 60)), userAgent: browser });
    }
    if (clicks) {
      const roll = pick(`which:${c.name}:${r.email}`, 100);
      const others = tracked.filter((l) => l.id !== favourite.id);
      const link = roll < 62 || others.length === 0 ? favourite : others[roll % others.length]!;
      await recordClick(db, { linkId: link.id, contactId: r.contactId, at: after(firstOpen, 0.02), userAgent: browser });
      if (pick(`twice:${c.name}:${r.email}`, 100) < 30) await recordClick(db, { linkId: link.id, contactId: r.contactId, at: after(firstOpen, 1.5), userAgent: browser });
    }
    if (left > 0 && opens && !clicks && !story.has(r.contactId) && pick(`leave:${c.name}:${r.email}`, 100) < 12) {
      left--;
      await unsubscribeByToken(db, unsubscribeToken({ contactId: r.contactId, topicId: c.frozen!.topic.id, campaignId: c.id }), "page");
      await db.execute(sql`UPDATE campaign_recipients SET unsubscribed_at = ${after(firstOpen, 0.01).toISOString()}::timestamptz WHERE campaign_id = ${c.id} AND contact_id = ${r.contactId} AND unsubscribed_at IS NOT NULL`);
    }
  }
}

main()
  .then(() => closeDb())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
