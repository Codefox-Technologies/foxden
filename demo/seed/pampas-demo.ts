// Demo only. Mounted into the Pampas image as scripts/demo-seed.ts and run with
// `npx tsx --tsconfig tsconfig.json scripts/demo-seed.ts <form.json>`.
//
// Larkmoor Supply Co.'s forms, published as live forms (not test mode), and the answers they have had. They go
// through createDraft, saveDraft and submitDraft like a visitor's, so validation, answers and spam signals are the
// real ones; only their times are then moved back to when each was sent, on the clock every demo seed shares, and the
// forms to when Larkmoor set them up (`dateHistory`). One enquiry is a bot's, which Pampas flags as spam.
//
// - Website enquiries (the form in <form.json>): where Fennec's leads and deals began. Each is from a person in
//   Fennec's seed (products/crm/scripts/seed-demo.ts), with the message Fennec shows as the deal's "Website message"
//   or the lead's enquiry, sent when demo/seed/fennec-demo.ts dates it; plus Priya Nand's question about late order
//   LS-2041. The newest, from Hollowmere Dental Group, arrived minutes ago and is in nobody's CRM yet.
// - Delivery problems: Hana Sato's report of the bent uprights, sent just before her support conversation
//   (demo/seed/culpeo-demo.ts).
// - Site survey requests: Elena Voss booking the visit Ruth Calder offered her on the phone (demo/seed/cape-demo.ts).
//
// - The rest of the desk (`MORE_FORMS`): quote requests, customer feedback (NPS), new customer onboarding, a showroom
//   open day registration and installer applications, each owned by Tamsin, Ruth or Jonah, with answers across about
//   five months (more of them lately, as a company that is growing has), the sources and devices a report splits by,
//   abandoned drafts, spam held back, one accepted and one deleted, invitations in every state, destinations with
//   their delivery history, and the bell's history. The three first forms take older enquiries on top.
//
// The compose provisions the demo person as "Demo User"; they are renamed here to the name every seed uses.
// Idempotent: a form that already exists is left as it is, with its answers; a form's extra answers are topped up
// once (found by the first one's email), and a run that finds everything changes nothing.
import { readFileSync } from "node:fs";
import { and, eq, sql as dsql } from "drizzle-orm";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { db, sql } from "@/lib/db/client";
import { answers as answerRows, deliveries, deliveryAttempts, destinations, forms, recipients, responses, users } from "@/lib/db/schema";
import { formHasCaptcha } from "@/lib/anti-spam/captcha";
import { defaultFennecMapping } from "@/lib/destinations/fennec-fields";
import { getPairing } from "@/lib/destinations/pairing";
import { newId } from "@/lib/ids";
import { addRecipients } from "@/lib/recipients/service";
import { writeAudit } from "@/lib/audit/write";
import { importDefinition, loadPublished } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { acceptResponseAsOperator } from "@/lib/responses/admin";
import { createDraft, saveDraft } from "@/lib/responses/drafts";
import { bumpResponsesRevision } from "@/lib/responses/revision";
import { submitDraft } from "@/lib/responses/submit";

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const today = now - (now % DAY);
/** Hours since `day` days ago at `hour` UTC: the clock demo/seed/cape-demo.ts and culpeo-demo.ts keep their days by. */
const since = (day: number, hour: number) => Math.max(0.25, (now - (today - day * DAY + hour * HOUR)) / HOUR);

/** Answers by field id, and how long ago each was sent. `bot`: sent in a second by a script, which Pampas flags as spam. */
type Answer = {
  hoursAgo: number;
  answers: Record<string, unknown>;
  bot?: true;
  /** How long they took, in seconds (default four minutes). */
  secs?: number;
  /** Where they came from: the utm_* values a report splits by. */
  utm?: Record<string, string>;
  device?: "mobile" | "desktop" | "tablet";
  /** A honeypot field filled: flagged as spam. */
  hp?: true;
  /** Flagged as spam, then accepted by a person (the held response released). */
  accepted?: true;
  /** Put in the bin (restorable for thirty days). */
  deleted?: true;
  /** Started and never finished: a draft, with what was typed so far. */
  abandoned?: true;
};

const ENQUIRIES: Answer[] = [
  {
    hoursAgo: 35 * 24,
    answers: { name: "Grace Oduya", email: "grace@orrinfield-motors.example", company: "Orrinfield Motors", reason: "quote", message: "We are refitting our service workshop: benches, racking and a tool storage wall. Could you quote?" },
  },
  {
    hoursAgo: 19 * 24,
    answers: { name: "Priya Nand", email: "priya@quillbrook-foods.example", company: "Quillbrook Foods", reason: "quote", message: "We need new shelving in the cold rooms at both our sites. Could you survey them and quote?" },
  },
  {
    hoursAgo: 9 * 24,
    answers: { name: "Lucas Brandt", email: "lucas@harnwick-events.example", company: "Harnwick Events", reason: "quote", message: "Stackable seating and storage cages for the new venue." },
  },
  {
    hoursAgo: 8 * 24,
    answers: { name: "Owen Pryce", email: "owen@dunbeck-realty.example", company: "Dunbeck Realty", reason: "quote", message: "Office move in June, looking for a furniture package." },
  },
  {
    hoursAgo: 147,
    answers: { name: "Mateo Ruiz", email: "mateo@pennard-academy.example", company: "Pennard Academy", reason: "quote", message: "We are refitting two classrooms and want a quote for desks and storage." },
  },
  {
    hoursAgo: 146,
    answers: { name: "Nina Hale", email: "nina@velmora-logistics.example", company: "Velmora Logistics", reason: "quote", message: "We are opening a second warehouse in spring and need racking and handling gear quoted." },
  },
  {
    hoursAgo: 144,
    answers: { name: "Sofia Lind", email: "sofia@saltmere-foods.example", company: "Saltmere Foods", reason: "quote", message: "We need boltless shelving for our dry store. Please call me back." },
  },
  {
    hoursAgo: 120,
    answers: { name: "Aisha Bello", email: "aisha@ravelin-freight.example", company: "Ravelin Freight", reason: "quote", message: "We are moving into a bigger depot and want racking quoted. Can someone walk the site with us?" },
  },
  {
    hoursAgo: 98,
    answers: { name: "Theo Marsh", email: "theo@tessaly-clinics.example", company: "Tessaly Clinics", reason: "quote", message: "Five waiting rooms to refit. Can you supply and install?" },
  },
  {
    hoursAgo: 96,
    answers: { name: "Elena Voss", email: "elena@costalune-imports.example", company: "Costalune Imports", reason: "quote", message: "Interested in a supply contract for our three stores." },
  },
  {
    // The enquiry Fennec's "SEO Links" lead came from, which Larkmoor disqualified as spam: filled in no time at all.
    hoursAgo: 48,
    bot: true,
    answers: { name: "Promo Bot", email: "promo@cheap-links.example", company: "SEO Links", reason: "quote", message: "Buy backlinks!!!" },
  },
  {
    hoursAgo: 50,
    answers: { name: "Priya Nand", email: "priya@quillbrook-foods.example", company: "Quillbrook Foods", reason: "order", order: "LS-2041", message: "Where is the shelving we ordered for the cold room?" },
  },
  {
    hoursAgo: 0.6,
    answers: {
      name: "Dara Adeyemi",
      email: "dara@hollowmere-dental.example",
      company: "Hollowmere Dental Group",
      reason: "quote",
      message:
        "We open our fourth clinic in January and need the reception seating, treatment-room storage and staff room " +
        "supplied and fitted, budget around $22,000. Our facilities manager needs a mutual NDA signed before we can " +
        "share the floor plans. Could you send one over?",
    },
  },
];

/** One of Larkmoor's own short forms: who is writing, then its fields, on one page in the enquiry form's look. */
function formOf(title: string, thanks: string, fields: Array<Record<string, unknown>>, opts: { company?: false } = {}): Record<string, unknown> {
  const who = [
    { id: "name", key: "name", type: "short_text", label: "Your name", required: true, autocomplete: "name", validation: { maxLength: 200 } },
    { id: "email", key: "email", type: "email", label: "Email", required: true, autocomplete: "email" },
    ...(opts.company === false ? [] : [{ id: "company", key: "company", type: "short_text", label: "Company", required: true, autocomplete: "organization", validation: { maxLength: 200 } }]),
  ];
  return {
    schemaVersion: 1,
    pages: [{ id: "p1", title }],
    fields: [...who, ...fields].map((field) => ({ ...field, pageId: "p1" })),
    logic: [],
    variables: [],
    hiddenFields: ["source"],
    screens: { thankYou: { title: "Thanks, @{field.name|friend}.", message: thanks } },
    layout: "focus",
    theme: { density: "regular" },
    settings: { privacy: { url: "https://example.com/privacy" }, captureUtm: true, locale: "en" },
  };
}

const DELIVERY = formOf("Report a delivery problem", "A person replies within two working hours, Monday to Friday.", [
  {
    id: "problem",
    key: "problem",
    type: "select",
    label: "What went wrong?",
    required: true,
    options: [
      { id: "damaged", label: "Something arrived damaged" },
      { id: "missing", label: "Something is missing" },
      { id: "late", label: "The delivery is late" },
    ],
  },
  { id: "order", key: "order", type: "short_text", label: "Order number (optional)", validation: { maxLength: 50 } },
  { id: "details", key: "details", type: "long_text", label: "Tell us what you see", required: true, validation: { maxLength: 5000 } },
]);

const SURVEY = formOf("Book a site survey", "We will confirm a date for the visit within one business day.", [
  { id: "sites", key: "sites", type: "short_text", label: "How many sites?", required: true, validation: { maxLength: 20 } },
  { id: "when", key: "when", type: "short_text", label: "When suits you?", validation: { maxLength: 200 } },
  { id: "details", key: "details", type: "long_text", label: "Anything we should know before we come", validation: { maxLength: 5000 } },
]);

// ---------------------------------------------------------------------------------------------------------------
// The rest of the desk. Everything below is generated from fixed seeds, so every run (and every machine) writes the
// same answers; only their ages move with the clock.
// ---------------------------------------------------------------------------------------------------------------

/** Mulberry32: a small seeded generator, so the demo's answers never change from one run to the next. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const chance = (r: () => number, p: number) => r() < p;

/**
 * The `i`th of `n` answers between `newest` and `oldest` days ago, thinning out the further back it goes (a company
 * that is growing has more to show for last month than for the one before), at a working hour.
 */
function when(r: () => number, i: number, n: number, oldest: number, newest = 0): number {
  const days = newest + (oldest - newest) * Math.pow(1 - (i + 0.5) / n, 1.35);
  return since(Math.floor(days), 8 + r() * 9.5);
}

const FIRST = ["Maren", "Idris", "Calla", "Bram", "Nuala", "Soren", "Tove", "Emeka", "Linnea", "Rafferty", "Odile", "Kasim", "Wren", "Anselm", "Petra", "Dmitri", "Imogen", "Joaquin", "Sunita", "Fergus", "Lotte", "Barnaby", "Zadie", "Cormac", "Ines", "Hollis", "Marit", "Tobias", "Yasmin", "Leif"];
const LAST = ["Aldous", "Brennock", "Castellan", "Dovey", "Ellery", "Fairweather", "Garrity", "Hollis", "Ingram", "Jessop", "Kerrigan", "Lowell", "Mossop", "Naylor", "Ostrander", "Penhale", "Quennell", "Radley", "Sutcliffe", "Tolland", "Upton", "Verity", "Whitlock", "Yardley", "Zeller"];
const COMPANIES = ["Aldermoor Hotels", "Brackenridge Dental", "Calderwick Print", "Dunmere Cycles", "Eastholm Pharmacy", "Fenwick Bakery", "Garnet Hill School", "Halvorsen Fitness", "Ironbridge Vets", "Juniper Row Cafe", "Kestrel Print Works", "Lindenhall Care Homes", "Marlowe Books", "Northcote Garden Centre", "Oakfield Surgery", "Pelham Cycles", "Quarry Lane Studios", "Rosemount Hotel", "Stannard Tools", "Thistledown Nursery", "Underhill Brewing", "Vantage Gym", "Wexcombe Farm Shop", "Yarrow Opticians", "Zephyr Coworking"];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");

/** Larkmoor's customers and prospects the other seeds name, who turn up again and again. */
const KNOWN: Array<{ name: string; company: string; email: string }> = [
  { name: "Grace Oduya", company: "Orrinfield Motors", email: "grace@orrinfield-motors.example" },
  { name: "Priya Nand", company: "Quillbrook Foods", email: "priya@quillbrook-foods.example" },
  { name: "Theo Marsh", company: "Tessaly Clinics", email: "theo@tessaly-clinics.example" },
  { name: "Lucas Brandt", company: "Harnwick Events", email: "lucas@harnwick-events.example" },
  { name: "Nina Hale", company: "Velmora Logistics", email: "nina@velmora-logistics.example" },
  { name: "Hana Sato", company: "Brennow Textiles", email: "hana@brennow-textiles.example" },
];
/** A person at a company: one of the known ones now and then, otherwise made up (the same one for the same index). */
function someone(r: () => number, index: number, knownShare = 0.18): { name: string; company: string; email: string } {
  if (chance(r, knownShare)) return pick(r, KNOWN);
  const company = COMPANIES[index % COMPANIES.length]!;
  const first = pick(r, FIRST);
  const last = pick(r, LAST);
  return { name: `${first} ${last}`, company, email: `${first.toLowerCase()}@${slug(company)}.example` };
}

const SOURCES: Array<Record<string, string>> = [
  { utm_source: "google", utm_medium: "cpc", utm_campaign: "pallet-racking" },
  { utm_source: "google", utm_medium: "cpc", utm_campaign: "pallet-racking" },
  { utm_source: "google", utm_medium: "organic" },
  { utm_source: "google", utm_medium: "organic" },
  { utm_source: "linkedin", utm_medium: "social", utm_campaign: "fit-out-case-study" },
  { utm_source: "newsletter", utm_medium: "email", utm_campaign: "autumn-price-book" },
  { utm_source: "referral", utm_medium: "partner", utm_campaign: "installers" },
  {},
  {},
];
const DEVICES: Array<"mobile" | "desktop" | "tablet"> = ["desktop", "desktop", "desktop", "mobile", "mobile", "tablet"];
const look = (r: () => number) => ({ utm: pick(r, SOURCES), device: pick(r, DEVICES) });

/** Spam in its three shapes: a script that filled in a hidden box, one that was far too quick, and a throwaway address. */
const BOT_NAMES = ["Alex Promo", "Seo Expert", "Crypto Deals", "Mia Marketing", "Web Rank Team", "Quick Loans"];
const BOT_MESSAGES = ["Rank #1 on Google in 7 days, guaranteed. Reply for a free audit.", "Hi, we can supply cheaper racking from overseas. Click here: http://deals.example.invalid", "Your website qualifies for a free redesign. Contact us today!!!", "Earn passive income with our trading platform."];
function spam(r: () => number, hoursAgo: number, base: Record<string, unknown>, kind: "hp" | "fast" | "disposable", extra: Partial<Answer> = {}): Answer {
  const name = pick(r, BOT_NAMES);
  const answers: Record<string, unknown> = { ...base, name, company: "Web Promo Ltd", email: kind === "disposable" ? `${name.split(" ")[0]!.toLowerCase()}@mailinator.com` : `${name.split(" ")[0]!.toLowerCase()}@bulk-promo.example` };
  if ("message" in base) answers.message = pick(r, BOT_MESSAGES);
  if ("details" in base) answers.details = pick(r, BOT_MESSAGES);
  if (base.reason === "") answers.reason = pick(r, BOT_MESSAGES);
  return { hoursAgo, answers, ...(kind === "hp" ? { hp: true as const } : kind === "fast" ? { bot: true as const } : {}), ...extra };
}

// ----- Website enquiries: older ones, from before the story the other seeds tell -----

const QUOTE_TEXT = [
  "We are fitting out a new unit and need shelving for about 40 bays. What is the lead time?",
  "Looking for a quote on pallet racking for a 600 square metre warehouse. Drawings available.",
  "Our stockroom is out of space. Could someone visit and advise on boltless shelving?",
  "We need seating for a 120 seat function room, stackable, in a dark grey fabric.",
  "A refit of our reception and waiting area, with seating and display shelving. Budget is flexible.",
  "Replacing racking after a flood. We need the same specification as the old bays, around 80 pallet positions.",
  "Can you supply and install? We are opening a second site in the spring.",
  "Looking for a price on mezzanine shelving and a small picking area.",
];
const ORDER_TEXT = ["Could you confirm the delivery date for our order?", "One carton of beam clips was short on delivery, can you send the rest?", "We need a copy of the invoice for last month's order."];
const OTHER_TEXT = ["We are a trade magazine and would like to feature your fit-out work. Who should we speak to?", "Do you take on apprentice installers this year?", "Is there a trade account for builders who fit shops and cafes?"];
const OPEN_ENQUIRIES: Answer[] = (() => {
  const r = rng(101);
  const out: Answer[] = [];
  const n = 15;
  for (let i = 0; i < n; i++) {
    const p = someone(r, i + 3, 0.05);
    const kind = r();
    const answers: Record<string, unknown> =
      kind < 0.66
        ? { ...p, reason: "quote", message: pick(r, QUOTE_TEXT) }
        : kind < 0.86
          ? { ...p, reason: "order", order: `LS-${1900 + Math.floor(r() * 130)}`, message: pick(r, ORDER_TEXT) }
          : { ...p, reason: "other", message: pick(r, OTHER_TEXT) };
    out.push({ hoursAgo: when(r, i, n, 150, 40), answers, secs: 60 + r() * 240, ...look(r) });
  }
  out.push(spam(r, since(120, 10), { reason: "quote", message: "" }, "hp"), spam(r, since(97, 14), { reason: "quote", message: "" }, "disposable"), spam(r, since(83, 3), { reason: "quote", message: "" }, "hp"), spam(r, since(58, 16), { reason: "quote", message: "" }, "fast", { secs: 1 }));
  // A genuine enquiry the spam filter held back (a throwaway address), which a person found and let through.
  out.push({ hoursAgo: since(22, 11), answers: { name: "Colm Rafferty", email: "colm.rafferty@mailinator.com", company: "Rafferty Joinery", reason: "quote", message: "I use a throwaway address for suppliers. We are a joinery firm and need racking for a new workshop, around 20 bays." }, accepted: true, secs: 200, ...look(r) });
  // Held back and put in the bin.
  out.push({ ...spam(r, since(12, 15), { reason: "quote", message: "" }, "hp"), deleted: true });
  // The newest spam, still waiting for someone to look at it.
  out.push(spam(r, since(1, 4), { reason: "quote", message: "" }, "hp"));
  return out;
})();

// ----- Delivery problems and site surveys: more of both -----

const DELIVERY_TEXT = {
  damaged: ["A pallet of shelving uprights has crushed corners on three of the packs. Photos attached to the driver's sheet.", "Two beams are bent, they look like they were stacked under something heavy.", "The carton of seat frames was split open and two frames are scratched."],
  missing: ["The delivery note says 24 beam clips and the box holds 12.", "We received the uprights but not the base plates that were on the same order.", "Four chairs short of the quantity ordered."],
  late: ["The delivery was booked for Tuesday and has not arrived. Our fitters are waiting on site.", "Two days late and nobody called to tell us.", "The driver says the lorry broke down. We need a new date today."],
};
const DELIVERY_EXTRA: Answer[] = (() => {
  const r = rng(202);
  const out: Answer[] = [];
  const n = 9;
  for (let i = 0; i < n; i++) {
    const p = someone(r, i + 7, 0.35);
    const problem = pick(r, ["damaged", "damaged", "missing", "late", "late"] as const);
    out.push({ hoursAgo: when(r, i, n, 140, 3), answers: { ...p, problem, order: `LS-${2000 + Math.floor(r() * 110)}`, details: pick(r, DELIVERY_TEXT[problem]) }, secs: 90 + r() * 200, ...look(r) });
  }
  return out;
})();
const SURVEY_EXTRA: Answer[] = (() => {
  const r = rng(303);
  const out: Answer[] = [];
  const n = 12;
  const whens = ["Any morning next week", "Weekdays after 2pm", "As soon as you can", "Early next month", "Thursday or Friday", "We close on Mondays, any other day"];
  const details = ["Loading dock is round the back, ring the bell.", "Two floors, no lift. Our manager will meet you.", "Please bring a laser measure, the plans are out of date.", "Cold store on site, wear warm clothes.", "Parking is limited, use the visitor spaces."];
  for (let i = 0; i < n; i++) {
    const p = someone(r, i + 11, 0.3);
    out.push({ hoursAgo: when(r, i, n, 130, 2), answers: { ...p, sites: String(1 + Math.floor(r() * 3)), when: pick(r, whens), ...(chance(r, 0.7) ? { details: pick(r, details) } : {}) }, secs: 120 + r() * 160, ...look(r) });
  }
  return out;
})();

// ----- Quote requests -----

const PROJECTS = [
  { id: "shelving", text: ["Boltless shelving for a stockroom, about 30 bays, delivered flat-packed.", "Shelving for a new retail unit, wall runs and two free-standing islands.", "Archive shelving for a records room, grey, 2.4 m high."], budgets: ["under_5k", "5_15k", "5_15k"] },
  { id: "racking", text: ["Pallet racking for a warehouse extension, 3 levels, about 150 pallet positions.", "Replacement beams and uprights after a forklift strike, need the same make.", "Narrow-aisle racking for a new distribution unit. Drawings to follow."], budgets: ["15_50k", "15_50k", "over_50k"] },
  { id: "seating", text: ["Stackable seating for a function room, 200 chairs in a dark fabric.", "Waiting-room seating for a clinic, wipe-clean upholstery, 40 seats.", "Bench seating and low tables for a cafe, oak top."], budgets: ["5_15k", "5_15k", "15_50k"] },
  { id: "fitout", text: ["Full fit-out of a new showroom: shelving, seating, display and storage.", "Office move in the new year, furniture and storage for 35 people.", "A refit of three waiting rooms with seating, side tables and display shelving."], budgets: ["15_50k", "over_50k", "15_50k"] },
  { id: "other", text: ["Do you make bespoke storage cages? We have an unusual loading bay.", "Trade account enquiry for a firm of shopfitters.", "Looking for second-hand racking, if you ever have any."], budgets: ["unsure", "under_5k", "unsure"] },
];
const QUOTE_REQUESTS: Answer[] = (() => {
  const r = rng(404);
  const out: Answer[] = [];
  const n = 33;
  for (let i = 0; i < n; i++) {
    const p = someone(r, i, 0.15);
    const project = pick(r, PROJECTS);
    const k = Math.floor(r() * 3);
    out.push({
      hoursAgo: when(r, i, n, 150, 0),
      answers: {
        ...p,
        ...(chance(r, 0.55) ? { phone: `+1415555${String(1000 + Math.floor(r() * 8999))}` } : {}),
        project: project.id,
        sites: 1 + Math.floor(r() * 3),
        budget: project.budgets[k]!,
        timeline: pick(r, ["now", "now", "quarter", "quarter", "later"]),
        survey: chance(r, 0.6),
        details: project.text[k]!,
      },
      secs: 150 + r() * 330,
      ...look(r),
    });
  }
  out.push(spam(r, since(70, 13), { project: "other", sites: 1, budget: "unsure", timeline: "now", survey: false, details: "" }, "hp"));
  out.push(spam(r, since(31, 9), { project: "other", sites: 1, budget: "unsure", timeline: "now", survey: false, details: "" }, "disposable"));
  out.push(spam(r, since(2, 2), { project: "other", sites: 1, budget: "unsure", timeline: "now", survey: false, details: "" }, "fast", { secs: 1 }));
  // Someone started a quote and stopped at the budget.
  out.push({ hoursAgo: since(1, 10), abandoned: true, answers: { name: "Idris Penhale", email: "idris@juniper-row-cafe.example", company: "Juniper Row Cafe", project: "seating" }, device: "mobile" });
  out.push({ hoursAgo: since(4, 15), abandoned: true, answers: { name: "Calla Whitlock", email: "calla@vantage-gym.example", company: "Vantage Gym", project: "shelving", sites: 1 }, device: "desktop" });
  out.push({ hoursAgo: since(9, 12), abandoned: true, answers: { name: "Bram Ostrander", email: "bram@stannard-tools.example", company: "Stannard Tools" }, device: "desktop" });
  return out;
})();

// ----- Customer feedback: a score, how the last delivery went, and why -----

const PROMOTER = ["The racking arrived when they said and the installers had everything they needed.", "Ruth sorted a missing part the same day. That is why I keep ordering from Larkmoor.", "Good prices, honest lead times and the quality is better than the last supplier's.", "Easy to order, easy to reorder. The price book is clear.", "The fit-out finished a day early and the site was left clean."];
const PASSIVE = ["Products are good, but delivery windows are wide and we lose half a day waiting.", "Fine overall. I would like order tracking without having to phone.", "Prices went up this year and the invoice format is hard to reconcile.", "Quality is good. Communication when something is late could be better."];
const DETRACTOR = ["Our delivery was late twice in a month and we found out from the driver, not from you.", "Uprights arrived bent and it took a week to get replacements.", "Nobody answered the phone on the day the order was due.", "The quote and the invoice did not match and it took three emails to get a credit note."];
const ASPECTS = ["quality", "price", "speed", "install", "comms"];
const FEEDBACK: Answer[] = (() => {
  const r = rng(505);
  const out: Answer[] = [];
  const n = 52;
  for (let i = 0; i < n; i++) {
    const p = someone(r, i + 5, 0.3);
    const daysAgo = 150 * Math.pow(1 - (i + 0.5) / n, 1.2);
    // The score climbs as the year goes on: late deliveries were fixed in the summer.
    const mean = 6.1 + 2.3 * (1 - daysAgo / 150);
    const score = Math.max(0, Math.min(10, Math.round(mean + (r() - 0.5) * 6)));
    const reason = score >= 9 ? pick(r, PROMOTER) : score >= 7 ? pick(r, PASSIVE) : pick(r, DETRACTOR);
    const picks = ASPECTS.filter(() => chance(r, 0.35));
    out.push({
      hoursAgo: since(Math.floor(daysAgo), 8 + r() * 9.5),
      answers: {
        ...p,
        score,
        delivery: Math.max(1, Math.min(5, Math.round(score / 2 + (r() - 0.5) * 2))),
        aspects: picks.length ? picks : ["quality"],
        reason,
        follow_up: score <= 6 ? chance(r, 0.8) : chance(r, 0.2),
      },
      secs: 25 + r() * 80,
      ...look(r),
    });
  }
  out.push(spam(r, since(40, 11), { score: 10, delivery: 5, aspects: ["price"], reason: "", follow_up: false }, "hp"));
  return out;
})();

// ----- New customer onboarding -----

const ONBOARD_PEOPLE: Array<{ name: string; company: string; email: string; daysAgo: number }> = [
  { name: "Hana Sato", company: "Brennow Textiles", email: "hana@brennow-textiles.example", daysAgo: 44 },
  { name: "Dara Whitlock", company: "Marlowe Books", email: "dara@marlowe-books.example", daysAgo: 38 },
  { name: "Fergus Naylor", company: "Stannard Tools", email: "fergus@stannard-tools.example", daysAgo: 29 },
  { name: "Imogen Radley", company: "Rosemount Hotel", email: "imogen@rosemount-hotel.example", daysAgo: 21 },
  { name: "Tobias Ingram", company: "Kestrel Print Works", email: "tobias@kestrel-print-works.example", daysAgo: 9 },
  { name: "Petra Sutcliffe", company: "Northcote Garden Centre", email: "petra@northcote-garden-centre.example", daysAgo: 3 },
];
const ONBOARDING: Answer[] = (() => {
  const r = rng(606);
  const notes = ["Deliveries go to the side gate, not reception.", "Please invoice to accounts, not to me.", "We have a forklift but no loading ramp.", "Our fitters work Tuesdays and Thursdays.", "", "Can the price book discount be applied from the first order?"];
  return ONBOARD_PEOPLE.map((p, i) => ({
    hoursAgo: since(p.daysAgo, 9 + r() * 7),
    answers: {
      name: p.name,
      email: p.email,
      company: p.company,
      sites: 1 + Math.floor(r() * 3),
      order_by: ["email", "po", ...(chance(r, 0.4) ? ["phone"] : []), ...(chance(r, 0.3) ? ["portal"] : [])],
      delivery_day: pick(r, ["tue", "wed", "thu"]),
      invoice_email: `accounts@${p.email.split("@")[1]}`,
      kickoff: new Date(Date.now() - (p.daysAgo - 4) * DAY).toISOString().slice(0, 10),
      ...(notes[i] ? { notes: notes[i] } : {}),
    },
    secs: 240 + r() * 300,
    ...look(r),
  }));
})();
/** The invitations the onboarding form went out with, by the state each is in. */
const ONBOARD_INVITES: Array<{ email: string; name: string; status: "created" | "sent" | "opened" | "started" | "submitted" | "expired"; daysAgo: number; reminders?: number }> = [
  ...ONBOARD_PEOPLE.map((p) => ({ email: p.email, name: p.name, status: "submitted" as const, daysAgo: p.daysAgo + 3 })),
  { email: "priya@quillbrook-foods.example", name: "Priya Nand", status: "sent", daysAgo: 4, reminders: 1 },
  { email: "grace@orrinfield-motors.example", name: "Grace Oduya", status: "opened", daysAgo: 2 },
  { email: "lucas@harnwick-events.example", name: "Lucas Brandt", status: "started", daysAgo: 1 },
  { email: "theo@tessaly-clinics.example", name: "Theo Marsh", status: "created", daysAgo: 0 },
  { email: "owen@underhill-brewing.example", name: "Owen Marsh", status: "expired", daysAgo: 36, reminders: 3 },
];

// ----- The showroom open day -----

const DIETARY = ["Vegetarian", "No nuts please", "Gluten free", "Halal", "", "", "", ""];
const OPEN_DAY: Answer[] = (() => {
  const r = rng(707);
  const out: Answer[] = [];
  const n = 30;
  for (let i = 0; i < n; i++) {
    const p = someone(r, i + 2, 0.2);
    // Registrations pick up as the day gets closer.
    const days = 26 * Math.pow(1 - (i + 0.5) / n, 1.8);
    const diet = pick(r, DIETARY);
    out.push({
      hoursAgo: since(Math.floor(days), 8 + r() * 12),
      answers: { ...p, session: pick(r, ["racking", "seating", "both", "both"]), guests: 1 + Math.floor(r() * 3), heard: pick(r, ["email", "email", "rep", "linkedin", "other"]), ...(diet ? { dietary: diet } : {}) },
      secs: 40 + r() * 100,
      ...look(r),
    });
  }
  out.push(spam(r, since(8, 5), { session: "both", guests: 1, heard: "other" }, "hp"));
  out.push(spam(r, since(3, 16), { session: "both", guests: 1, heard: "other" }, "disposable"));
  return out;
})();

// ----- Installer applications -----

const INSTALLER: Answer[] = (() => {
  const r = rng(808);
  const out: Answer[] = [];
  const n = 8;
  const why = ["I have fitted racking for six years and want to work for a company that supplies good kit.", "I am a time-served joiner moving into shopfitting.", "Looking for steady work close to home. I hold a forklift licence.", "I fitted out hotels for a national firm and want smaller, varied jobs.", "I am returning to work after a break and have all my tickets current."];
  for (let i = 0; i < n; i++) {
    const first = pick(r, FIRST);
    const last = pick(r, LAST);
    out.push({
      hoursAgo: when(r, i, n, 110, 4),
      answers: {
        name: `${first} ${last}`,
        email: `${first.toLowerCase()}.${last.toLowerCase()}@mail.example`,
        phone: `+1415555${String(2000 + Math.floor(r() * 7999))}`,
        role: pick(r, ["installer", "installer", "driver", "picker"]),
        years: 1 + Math.floor(r() * 14),
        available: new Date(Date.now() + (7 + Math.floor(r() * 50)) * DAY).toISOString().slice(0, 10),
        tickets: ["forklift", "first_aid", "ipaf", "heights"].filter(() => chance(r, 0.5)),
        why: pick(r, why),
      },
      secs: 300 + r() * 360,
      ...look(r),
    });
  }
  return out;
})();

const opt = (...pairs: Array<[string, string]>) => pairs.map(([id, label]) => ({ id, label }));

const QUOTE = formOf("Request a quote", "A person replies within one working day, usually with questions about the site.", [
  { id: "phone", key: "phone", type: "phone", label: "Phone (optional)" },
  { id: "project", key: "project", type: "select", label: "What do you need?", required: true, options: opt(["shelving", "Shelving"], ["racking", "Pallet racking"], ["seating", "Seating"], ["fitout", "A full fit-out"], ["other", "Something else"]) },
  { id: "sites", key: "sites", type: "number", label: "How many sites?", required: true, validation: { min: 1, max: 50 } },
  { id: "budget", key: "budget", type: "select", label: "Roughly what is the budget?", required: true, options: opt(["under_5k", "Under $5,000"], ["5_15k", "$5,000 to $15,000"], ["15_50k", "$15,000 to $50,000"], ["over_50k", "Over $50,000"], ["unsure", "Not sure yet"]) },
  { id: "timeline", key: "timeline", type: "select", label: "When do you need it?", required: true, options: opt(["now", "As soon as possible"], ["quarter", "This quarter"], ["later", "Later than that"]) },
  { id: "survey", key: "survey", type: "yes_no", label: "Would a site survey help?" },
  { id: "details", key: "details", type: "long_text", label: "Tell us about the project", required: true, validation: { maxLength: 5000 } },
]);

const FEEDBACK_FORM = formOf("How are we doing?", "Thank you. Ruth reads every answer on Monday morning.", [
  { id: "score", key: "score", type: "opinion_scale", label: "How likely are you to recommend Larkmoor to a colleague?", required: true, scale: { min: 0, max: 10, minLabel: "Not at all likely", maxLabel: "Extremely likely" } },
  { id: "delivery", key: "delivery", type: "rating", label: "How was your last delivery?", required: true, scale: { min: 1, max: 5 } },
  { id: "aspects", key: "aspects", type: "multi_select", label: "What mattered most?", options: opt(["quality", "Product quality"], ["price", "Price"], ["speed", "Speed of delivery"], ["install", "Help with installation"], ["comms", "Communication"]) },
  { id: "reason", key: "reason", type: "long_text", label: "What led you to give us @{field.score|that score} out of 10?", required: true, validation: { maxLength: 2500 } },
  { id: "follow_up", key: "follow_up", type: "yes_no", label: "May Ruth contact you about this?" },
]);

const ONBOARDING_FORM = formOf("Welcome to Larkmoor", "Thank you. Ruth will call within two working days to set up your account.", [
  { id: "sites", key: "sites", type: "number", label: "How many sites do we deliver to?", required: true, validation: { min: 1, max: 50 } },
  { id: "order_by", key: "order_by", type: "multi_select", label: "How will you place orders?", required: true, options: opt(["email", "By email"], ["phone", "By phone"], ["portal", "On the portal"], ["po", "With a purchase order"]) },
  { id: "delivery_day", key: "delivery_day", type: "select", label: "Which weekday suits deliveries best?", required: true, options: opt(["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"]) },
  { id: "invoice_email", key: "invoice_email", type: "email", label: "Where should invoices go?", required: true },
  { id: "kickoff", key: "kickoff", type: "date", label: "When should the account start?", required: true },
  { id: "notes", key: "notes", type: "long_text", label: "Anything we should know about your sites?", validation: { maxLength: 3000 } },
]);

const OPEN_DAY_FORM = formOf("Showroom open day", "You are on the list. A reminder with directions and parking follows the week before.", [
  { id: "session", key: "session", type: "select", label: "Which session would you like?", required: true, options: opt(["racking", "Racking and handling masterclass, 10:00"], ["seating", "Seating and fit-out walk-through, 13:00"], ["both", "Both sessions"]) },
  { id: "guests", key: "guests", type: "number", label: "How many are coming from your company?", required: true, validation: { min: 1, max: 10 } },
  { id: "heard", key: "heard", type: "select", label: "How did you hear about it?", required: true, options: opt(["email", "Larkmoor's email"], ["rep", "From Ruth or Tamsin"], ["linkedin", "LinkedIn"], ["other", "Somewhere else"]) },
  { id: "dietary", key: "dietary", type: "short_text", label: "Dietary needs (optional)", validation: { maxLength: 200 } },
]);

const INSTALLER_FORM = formOf(
  "Join the install crew",
  "Thank you. Jonah reads applications on Fridays and calls the people he would like to meet.",
  [
    { id: "phone", key: "phone", type: "phone", label: "Phone", required: true },
    { id: "role", key: "role", type: "select", label: "Which role?", required: true, options: opt(["installer", "Racking installer"], ["driver", "Delivery driver"], ["picker", "Warehouse picker"]) },
    { id: "years", key: "years", type: "number", label: "Years of experience", required: true, validation: { min: 0, max: 50 } },
    { id: "available", key: "available", type: "date", label: "When could you start?", required: true },
    { id: "tickets", key: "tickets", type: "multi_select", label: "Which tickets do you hold?", options: opt(["forklift", "Forklift licence"], ["first_aid", "First aid at work"], ["ipaf", "Powered access (IPAF)"], ["heights", "Working at height"]) },
    { id: "why", key: "why", type: "long_text", label: "Why Larkmoor?", required: true, validation: { maxLength: 3000 } },
  ],
  { company: false },
);

type Owner = "tamsin" | "ruth" | "jonah";
/**
 * Each form, its definition (null: the file given on the command line), who made it, when, and its answers. `more` are
 * the older and further answers that the forms of the story take on top, once.
 */
const FORMS: Array<{ key: string; name: string; definition: Record<string, unknown> | null; answers: Answer[]; more?: Answer[]; owner: Owner; setUpDays: number }> = [
  { key: "website-enquiries", name: "Website enquiries", definition: null, answers: ENQUIRIES, more: OPEN_ENQUIRIES, owner: "tamsin", setUpDays: 170 },
  {
    key: "delivery-problems",
    name: "Delivery problems",
    definition: DELIVERY,
    owner: "jonah",
    setUpDays: 150,
    more: DELIVERY_EXTRA,
    answers: [
      {
        hoursAgo: since(1, 9.2),
        answers: {
          name: "Hana Sato",
          email: "hana@brennow-textiles.example",
          company: "Brennow Textiles",
          problem: "damaged",
          details: "Two of the twelve racking uprights in this morning's delivery are bent at the base plate. Our installers are on site and cannot finish the run without them.",
        },
      },
    ],
  },
  {
    key: "site-surveys",
    name: "Site survey requests",
    definition: SURVEY,
    owner: "ruth",
    setUpDays: 140,
    more: SURVEY_EXTRA,
    answers: [
      {
        hoursAgo: since(1, 12.4),
        answers: {
          name: "Elena Voss",
          email: "elena@costalune-imports.example",
          company: "Costalune Imports",
          sites: "3",
          when: "Next week, any morning",
          details: "Booking the visit Ruth offered on the phone. Our first store first, then the other two if the layout works.",
        },
      },
    ],
  },
  { key: "quote-requests", name: "Quote requests", definition: QUOTE, answers: QUOTE_REQUESTS, owner: "tamsin", setUpDays: 160 },
  { key: "customer-feedback", name: "Customer feedback", definition: FEEDBACK_FORM, answers: FEEDBACK, owner: "ruth", setUpDays: 158 },
  { key: "customer-onboarding", name: "New customer onboarding", definition: ONBOARDING_FORM, answers: ONBOARDING, owner: "ruth", setUpDays: 60 },
  { key: "open-day-registration", name: "Showroom open day", definition: OPEN_DAY_FORM, answers: OPEN_DAY, owner: "jonah", setUpDays: 30 },
  { key: "installer-applications", name: "Installer applications", definition: INSTALLER_FORM, answers: INSTALLER, owner: "jonah", setUpDays: 115 },
];

async function submitAll(formKey: string, answers: Answer[], acceptedBy: string | null): Promise<void> {
  const published = await loadPublished(formKey);
  const finalPageId = published!.version.definition.pages.at(-1)!.id;
  for (const { hoursAgo, answers: values, bot, secs, utm, device, hp, accepted, deleted, abandoned } of answers) {
    const draft = await createDraft({ formKey, hidden: { source: "website" }, utm: utm ?? {} });
    if ("error" in draft) throw new Error(`draft failed (${draft.error})`);
    // A visitor takes a few minutes over the form; one that took none (the bot) is flagged as one.
    const tookMs = bot ? 1_000 : Math.round((secs ?? 240) * 1000);
    const sentAt = new Date(Date.now() - hoursAgo * HOUR);
    const startedAt = new Date(sentAt.getTime() - tookMs);
    if (!bot) await db.update(responses).set({ startedAt }).where(eq(responses.id, draft.responseId));
    const saved = await saveDraft(draft.resumeToken, { answers: values as never, currentPageId: abandoned ? published!.version.definition.pages[0]!.id : finalPageId, updatedAt: new Date().toISOString() });
    if ("error" in saved) throw new Error(`save failed (${saved.error})`);
    if (abandoned) {
      // Typed some of it and left: a draft, last touched when they stopped.
      await db.update(responses).set({ startedAt, updatedAt: sentAt, meta: dsql`${responses.meta} || ${JSON.stringify({ startedAt: startedAt.toISOString(), ...(device ? { deviceClass: device } : {}) })}::jsonb` }).where(eq(responses.id, draft.responseId));
      console.log(`  + ${formKey}: ${values.company ?? values.name} (left unfinished)`);
      continue;
    }
    const submitted = await submitDraft(draft.resumeToken, { answers: values as never, ...(hp ? { hp: "http://bulk-promo.example" } : {}) }, { nowDate: new Date().toISOString().slice(0, 10) });
    if (!submitted.ok) throw new Error(`submit failed (${submitted.code})`);
    await db
      .update(responses)
      .set({
        startedAt,
        submittedAt: sentAt,
        updatedAt: sentAt,
        meta: dsql`${responses.meta} || ${JSON.stringify({ startedAt: startedAt.toISOString(), submittedAt: sentAt.toISOString(), durationMs: tookMs, ...(device ? { deviceClass: device } : {}) })}::jsonb`,
      })
      .where(eq(responses.id, submitted.responseId));
    if (accepted && acceptedBy) await acceptResponseAsOperator(published!.form.id, submitted.responseId, { type: "user", id: acceptedBy }, { reviewed: true });
    if (deleted) {
      const at = new Date(sentAt.getTime() + DAY);
      await db.update(responses).set({ deletedAt: at }).where(eq(responses.id, submitted.responseId));
      await db.execute(dsql`insert into audit_events (id, actor_type, actor_id, action, target_type, target_id, meta, at) values (${newId("aud")}, 'user', ${acceptedBy}, 'response.delete', 'response', ${submitted.responseId}, ${JSON.stringify({ formId: published!.form.id })}::jsonb, ${at.toISOString()}::timestamptz)`);
    }
    console.log(`  + ${formKey}: ${values.company ?? values.name}${bot || hp || (typeof values.email === "string" && values.email.endsWith("@mailinator.com") && !accepted) ? " (flagged as spam)" : ""}`);
  }
}

/**
 * The forms' own history, on the same clock as their answers: each form was made and published when Larkmoor set it
 * up, well before its first answer, and what Pampas recorded about each answer (its activity line, the bell) is dated
 * when it was sent. The services stamp the present, so without this every form reads as published today, after
 * answers from weeks ago, and Admin's Activity puts every submission on today.
 */
async function dateHistory(made: Array<{ id: string; setUpDays: number }>, touched: string[]): Promise<void> {
  for (const { id, setUpDays } of made) {
    const setUp = new Date(now - setUpDays * DAY);
    const published = new Date(setUp.getTime() + 10 * 60_000);
    await db.execute(dsql`update forms set created_at = ${setUp.toISOString()}::timestamptz, updated_at = ${published.toISOString()}::timestamptz where id = ${id}`);
    await db.execute(dsql`update form_versions set published_at = ${published.toISOString()}::timestamptz where form_id = ${id}`);
    await db.execute(dsql`
      update audit_events set at = case when action = 'form.create' then ${setUp.toISOString()}::timestamptz else ${published.toISOString()}::timestamptz end
      where target_type = 'form' and target_id = ${id}`);
  }
  if (touched.length === 0) return;
  const ids = dsql`(${dsql.join(touched.map((id) => dsql`${id}`), dsql`, `)})`;
  await db.execute(dsql`
    update audit_events a set at = r.submitted_at from responses r
    where a.action = 'response.submit' and a.target_type = 'response' and a.target_id = r.id and r.form_id in ${ids} and r.submitted_at is not null`);
  await db.execute(dsql`
    update audit_events a set at = r.submitted_at + interval '3 hours' from responses r
    where a.action = 'response.spam_accept' and a.target_type = 'response' and a.target_id = r.id and r.form_id in ${ids} and r.submitted_at is not null`);
  // The bell keeps one unread notice per form and kind (its group key is "<event>:<form id>"): it rang for the newest
  // answer of that kind.
  await db.execute(dsql`
    update inbox_notices n set created_at = coalesce(
      (select max(r.submitted_at) from responses r
        where r.form_id = split_part(n.group_key, ':', 2) and r.suspected_spam = (split_part(n.group_key, ':', 1) = 'response.spam') and r.deleted_at is null),
      n.created_at)
    where n.read_at is null and split_part(n.group_key, ':', 1) in ('response.submitted', 'response.spam') and split_part(n.group_key, ':', 2) in ${ids}`);
}

// ---------------------------------------------------------------------------------------------------------------
// What each form carries once it has answers: invitations, destinations with their delivery history, the bell.
// ---------------------------------------------------------------------------------------------------------------

/** Invitations to the onboarding form in every state, the submitted ones tied to the answers they sent. */
async function inviteOnboarding(formId: string, actor: { type: "user"; id: string }): Promise<void> {
  for (const inv of ONBOARD_INVITES) {
    const created = new Date(now - inv.daysAgo * DAY - 2 * HOUR);
    await addRecipients(formId, actor, [{ email: inv.email, name: inv.name }], { authMode: "link", singleUse: true, expiresAt: new Date(created.getTime() + 30 * DAY) });
    const [rcp] = await db.select({ id: recipients.id }).from(recipients).where(and(eq(recipients.formId, formId), eq(recipients.email, inv.email))).limit(1);
    const changed = new Date(inv.status === "created" ? created.getTime() : created.getTime() + (inv.status === "sent" ? 1 : inv.status === "opened" ? 6 : 26) * HOUR);
    await db
      .update(recipients)
      .set({
        status: inv.status,
        createdAt: created,
        updatedAt: changed,
        reminderCount: inv.reminders ?? 0,
        lastRemindedAt: inv.reminders ? new Date(created.getTime() + inv.reminders * 3 * DAY) : null,
        ...(inv.status === "expired" ? { expiresAt: new Date(created.getTime() + 30 * DAY) } : {}),
      })
      .where(eq(recipients.id, rcp!.id));
    if (inv.status === "submitted") {
      // Their answers, sent from their link: the response carries the invitation.
      const [match] = await db
        .select({ id: responses.id })
        .from(responses)
        .innerJoin(answerRows, eq(answerRows.responseId, responses.id))
        .where(and(eq(responses.formId, formId), eq(answerRows.fieldKey, "email"), eq(answerRows.text, inv.email)))
        .limit(1);
      if (match) await db.update(responses).set({ recipientId: rcp!.id }).where(eq(responses.id, match.id));
    }
  }
  await db.execute(dsql`update audit_events set at = (select min(created_at) from recipients where form_id = ${formId}) where action = 'recipient.add' and target_id = ${formId}`);
}

interface DestinationSpec {
  type: "email_notify" | "auto_reply" | "webhook" | "fennec";
  config: Record<string, unknown>;
  frequency?: "immediate" | "hourly" | "daily";
  /** `ok`: every answer was delivered. `dead`: delivered at first, then the receiver went away and it gave up. */
  history?: "ok" | "dead" | "retry";
  disabledReason?: string;
}
/**
 * Where each form's answers go (the receivers are mailboxes and hooks that exist only in the demo). An auto-reply is
 * here only when the form could send one (it needs a captcha), and Quote requests goes to Fennec where the two are
 * connected, so a quote asked for in the demo is a lead a moment later.
 */
function destinationsOf(key: string, fieldIds: { email: string }, mail: { tamsin: string; ruth: string; jonah: string }, can: { reply: boolean; lead: boolean }): DestinationSpec[] {
  const notify = (to: string[], extra: Partial<DestinationSpec> = {}): DestinationSpec => ({ type: "email_notify", config: { type: "email_notify", to, subject: "New answer" }, history: "ok", ...extra });
  const reply: DestinationSpec[] = can.reply ? [{ type: "auto_reply", config: { type: "auto_reply", emailFieldId: fieldIds.email, includeAnswers: true, includeRightsLink: true }, history: "ok" }] : [];
  const lead: DestinationSpec[] = can.lead ? [{ type: "fennec", config: { type: "fennec", mapping: defaultFennecMapping(QUOTE.fields as Array<{ key: string; label: string; type: string }>) } }] : [];
  const hook = (url: string, extra: Partial<DestinationSpec> = {}): DestinationSpec => ({ type: "webhook", config: { type: "webhook", url, events: ["response.submitted"], profile: "standard" }, history: "ok", ...extra });
  switch (key) {
    case "website-enquiries":
      return [notify([mail.tamsin, mail.ruth]), ...reply, hook("https://hooks.example.com/larkmoor/crm-sync", { history: "dead", disabledReason: "receiver gone (410)" })];
    case "quote-requests":
      return [notify([mail.tamsin], { frequency: "daily", history: undefined }), ...reply, ...lead];
    case "customer-feedback":
      return [hook("https://hooks.example.com/larkmoor/nps", { history: "retry" }), notify([mail.ruth])];
    case "delivery-problems":
      return [notify([mail.jonah, mail.ruth])];
    case "site-surveys":
      return [notify([mail.ruth]), ...reply];
    case "customer-onboarding":
      return [notify([mail.ruth]), ...reply];
    case "open-day-registration":
      return [...reply, notify([mail.jonah], { frequency: "daily", history: undefined })];
    case "installer-applications":
      return [notify([mail.jonah])];
    default:
      return [];
  }
}

async function addDestinations(formId: string, key: string, actor: { type: "user"; id: string }, mail: { tamsin: string; ruth: string; jonah: string }, createdAt: Date): Promise<number> {
  const [form] = await db.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId)).limit(1);
  const can = { reply: await formHasCaptcha(form?.settings), lead: (await getPairing("fennec")) !== null };
  const specs = destinationsOf(key, { email: "email" }, mail, can);
  const sent = await db.select({ id: responses.id, at: responses.submittedAt }).from(responses).where(and(eq(responses.formId, formId), eq(responses.status, "submitted"), eq(responses.suspectedSpam, false), dsql`${responses.deletedAt} is null`)).orderBy(dsql`${responses.submittedAt} asc`);
  let failed = 0;
  for (const spec of specs) {
    const id = newId("dst");
    const config = spec.type === "webhook" ? { ...spec.config, secretEnc: encryptSecret(`whsec_${newId("dst")}${newId("dst")}`) } : spec.config;
    const dead = spec.history === "dead";
    await db.insert(destinations).values({
      id, formId, type: spec.type, config: config as never, frequency: spec.frequency ?? "immediate", enabled: !dead, disabledReason: dead ? (spec.disabledReason ?? "disabled") : null,
      consecutiveFailures: dead ? 5 : 0, createdAt, updatedAt: dead ? sent.at(-1)?.at ?? createdAt : createdAt,
      ...(spec.frequency === "daily" ? { lastDigestAt: new Date(today + 7 * HOUR > now ? today - DAY + 7 * HOUR : today + 7 * HOUR) } : {}),
    });
    await writeAudit(db, { actor, action: "destination.create", targetType: "destination", targetId: id, meta: { formId, type: spec.type } });
    await db.execute(dsql`update audit_events set at = ${createdAt.toISOString()}::timestamptz where action = 'destination.create' and target_id = ${id}`);
    if (!spec.history) continue;
    // The newest sixty are kept: a delivery log is a recent thing.
    const recent = sent.slice(-60);
    for (const [i, r] of recent.entries()) {
      const bad = dead ? i >= recent.length - 5 : spec.history === "retry" && i >= recent.length - 2;
      const at = r.at ?? createdAt;
      const status = bad ? (dead ? "dead" : "failed") : "delivered";
      const code = spec.type === "webhook" ? (bad ? (dead ? 410 : 503) : 200) : null;
      const deliveryId = newId("dlv");
      await db.insert(deliveries).values({
        id: deliveryId, destinationId: id, event: "response.submitted", responseId: r.id, status, attempts: bad ? (dead ? 5 : 3) : 1, lastStatusCode: code,
        lastError: bad ? (dead ? "receiver gone (410)" : "HTTP 503 from the receiver") : null, payloadHash: newId("dlv") + newId("dlv"), createdAt: at, updatedAt: new Date(at.getTime() + (bad ? 40 : 1) * 60_000),
      });
      if (spec.type === "webhook") {
        const tries = bad ? (dead ? 5 : 3) : 1;
        for (let t = 0; t < tries; t++) {
          await db.insert(deliveryAttempts).values({
            id: newId("att"), deliveryId, at: new Date(at.getTime() + t * 8 * 60_000), statusCode: code, durationMs: bad ? 900 + t * 150 : 180 + (i % 7) * 20,
            requestHeaders: { "content-type": "application/json", "user-agent": "Pampas-Webhook/1" }, responseHeaders: { "content-type": "text/plain" }, responseBody: bad ? (dead ? "gone" : "upstream unavailable") : "ok", error: null,
          });
        }
      }
      if (bad) failed++;
    }
  }
  return failed;
}

/**
 * The bell, for each of the three: what they would be told of the forms they made (the admin's own bell hears every
 * form), with a read history behind each unread notice, and a failed delivery on the form that has one.
 */
async function bellHistory(): Promise<void> {
  await db.execute(dsql`
    insert into inbox_notices (id, user_id, topic, title, body, href, actor_name, tone, group_key, count, in_inbox, read_at, created_at)
    select 'ntc_' || substr(md5(random()::text || n.id || u.id), 1, 24), u.id, n.topic, n.title, n.body, n.href, n.actor_name, n.tone, n.group_key, n.count, true, null, n.created_at
    from inbox_notices n
    join users demo on demo.id = n.user_id and demo.role = 'admin'
    join forms f on f.id = split_part(n.group_key, ':', 2)
    join users u on u.id = f.created_by and u.role <> 'admin' and u.kind = 'person'
    where n.read_at is null and n.group_key is not null
    on conflict do nothing`);
  // The read history behind each unread notice, worded and linked as Pampas words a notice that counts several events.
  await db.execute(dsql`
    insert into inbox_notices (id, user_id, topic, title, body, href, actor_name, tone, group_key, count, in_inbox, read_at, created_at)
    select 'ntc_h' || substr(md5(n.id), 1, 23), n.user_id, n.topic,
      case split_part(n.group_key, ':', 1)
        when 'response.submitted' then h.n || ' new responses on ' || f.name
        when 'response.spam' then h.n || ' responses on ' || f.name || ' held as suspected spam'
        when 'recipient.completed' then h.n || ' invited people completed ' || f.name
        when 'delivery.failed' then 'Webhook gave up on ' || h.n || ' deliveries for ' || f.name
        else n.title end,
      null,
      case split_part(n.group_key, ':', 1)
        when 'response.submitted' then '/forms/' || f.id || '/responses'
        when 'recipient.completed' then '/forms/' || f.id || '/responses'
        when 'response.spam' then '/forms/' || f.id || '/responses?filter=spam'
        else n.href end,
      n.actor_name, n.tone, null, h.n, true, n.created_at - interval '4 days' + interval '5 hours', n.created_at - interval '4 days'
    from inbox_notices n
    join forms f on f.id = split_part(n.group_key, ':', 2)
    cross join lateral (select 3 + (length(f.name) % 6) as n) h
    where n.read_at is null and n.group_key is not null
    on conflict do nothing`);
}

async function ensureColleague(name: string, address: string): Promise<string> {
  const [found] = await db.select({ id: users.id }).from(users).where(dsql`lower(${users.email}) = ${address}`).limit(1);
  if (found) return found.id;
  const id = newId("usr");
  await db.insert(users).values({ id, email: address, name, role: "member" });
  console.log(`  + member ${address}`);
  return id;
}

async function main(): Promise<void> {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error("usage: demo-seed.ts <form.json>");
  const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
  if (email) await db.update(users).set({ name: VISITOR }).where(eq(users.email, email));
  const [demoPerson] = email ? await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1) : [];
  // Ruth and Jonah sign in through Codefox Admin as members; their rows are made here so the forms they run are theirs.
  const owners: Record<Owner, string | undefined> = {
    tamsin: demoPerson?.id,
    ruth: await ensureColleague("Ruth Calder", "ruth@example.com"),
    jonah: await ensureColleague("Jonah Pell", "jonah@example.com"),
  };
  const mail = { tamsin: email ?? "tamsin@example.com", ruth: "ruth@example.com", jonah: "jonah@example.com" };

  const made: Array<{ id: string; setUpDays: number; key: string; owner: Owner }> = [];
  const touched: string[] = [];
  for (const form of FORMS) {
    const existing = await loadPublished(form.key);
    if (existing) {
      // A form of the story that is already here takes its extra answers once, found by the first one's email.
      const known = new Set(KNOWN.map((k) => k.email));
      const first = form.more?.map((m) => m.answers.email).find((e) => typeof e === "string" && !known.has(e));
      if (form.more && typeof first === "string") {
        const [seen] = await db.select({ id: answerRows.id }).from(answerRows).where(and(eq(answerRows.formId, existing.form.id), eq(answerRows.fieldKey, "email"), eq(answerRows.text, first))).limit(1);
        if (!seen) {
          await submitAll(form.key, form.more, owners.tamsin ?? null);
          touched.push(existing.form.id);
          continue;
        }
      }
      console.log(`  the ${form.name} form already exists, skipping`);
      continue;
    }
    const definition = form.definition ?? JSON.parse(readFileSync(file, "utf8"));
    const { formId } = await importDefinition(definition, { key: form.key, name: form.name, dev: false, createdBy: owners[form.owner] });
    // The same explicit retention choice scripts/import-form.ts makes.
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await submitAll(form.key, [...form.answers, ...(form.more ?? [])], owners.tamsin ?? null);
    made.push({ id: formId, setUpDays: form.setUpDays, key: form.key, owner: form.owner });
    touched.push(formId);
  }
  if (touched.length > 0) await bumpResponsesRevision(db, touched);
  await dateHistory(made, touched);

  const actor = { type: "user" as const, id: owners.tamsin ?? "" };
  for (const m of made) {
    if (m.key === "customer-onboarding") await inviteOnboarding(m.id, actor);
    const failed = await addDestinations(m.id, m.key, { type: "user", id: owners[m.owner] ?? actor.id }, mail, new Date(now - (m.setUpDays - 1) * DAY));
    if (failed > 0) {
      // A delivery that gave up is news to the people who run the form.
      const [form] = await db.select({ name: forms.name, createdBy: forms.createdBy }).from(forms).where(eq(forms.id, m.id)).limit(1);
      for (const userId of new Set([owners.tamsin, form?.createdBy].filter((x): x is string => Boolean(x)))) {
        const title = failed > 1 ? `Webhook gave up on ${failed} deliveries for ${form!.name}` : `Webhook gave up on a delivery for ${form!.name}`;
        await db.execute(dsql`
          insert into inbox_notices (id, user_id, topic, title, href, tone, group_key, count, created_at)
          values ('ntc_' || substr(md5(random()::text), 1, 24), ${userId}, 'deliveries', ${title}, ${`/forms/${m.id}/destinations`}, 'danger', ${`delivery.failed:${m.id}`}, ${failed}, ${new Date(now - 2 * HOUR).toISOString()}::timestamptz)
          on conflict do nothing`);
      }
    }
  }
  if (made.length > 0) await bellHistory();
}

main()
  .then(() => sql.end())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await sql.end();
    process.exit(1);
  });
