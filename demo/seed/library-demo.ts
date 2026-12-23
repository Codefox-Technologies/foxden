// Demo only. Mounted into the Library image as scripts/demo-seed.ts and run with
// `node --import tsx scripts/demo-seed.ts` after the migrations (see demo/compose.yml).
//
// The demo person, Library's first admin with the published password, in an organisation named
// Larkmoor Supply Co.; then the company knowledge an agent answering for Larkmoor reads first:
//
// - Handbook (shared with everyone): pricing and discounts, NDAs and contracts, the onboarding
//   checklist, and returns, damaged deliveries and billing errors, the policy the support inbox's three
//   bad conversations (demo/seed/culpeo-demo.ts) each break a line of.
// - A client space each for Brennow Textiles, Quillbrook Foods and Norvik Retail, the three customers
//   behind those conversations, and Velmora Logistics, the deal the README follows, with their account notes.
// - Two files filed under the returns policy, uploaded as Library uploads a file: the LR-90 racking
//   specification (a PDF) and a picture of an upright bent at its base plate, the damage the support inbox's
//   Brennow conversation reports (demo/seed/files, mounted at scripts/demo-files).
// - The client loop, as agents leave it for a person (`seedClientLoop`, hardening H17): in Quillbrook Foods, the
//   notes of this week's cold room call (Arctic's demo meeting, rendered as the brain files a call), the proposal
//   deck in two versions (the second named as sent), and a room for Priya Nand held until a person publishes it; a
//   client page for Quillbrook and for Brennow, each line citing its page; in Company (first setup's), the decision
//   the call made; and three changes a colleague's agent suggested, waiting in Waiting for you.
//
// - The company wiki (`seedWiki`, below): onboarding, a sales playbook with the price list in three editions, a product
//   catalogue with a folder per range, operations procedures and installation guides, support macros, a private
//   leadership space, meeting notes, a files store (PDF, Word, Excel, PowerPoint, CSV, images, SVG and text, from
//   demo/seed/files), templates, three more client spaces, a private space each for Ruth Calder and Jonah Pell,
//   comments and their answers, favourites, recents, pinned spaces, watches, and suggestions waiting for review. The
//   pages are written by each of the three people the demo can be entered as, and dated over the last weeks.
//
// Every page goes through Library's own write path (as an import), so it is versioned, indexed for
// search and linked like any other; the client loop through the MCP tools an agent calls, as AI writes in one
// session. /setup refuses while CODEFOX_AUTH_ISSUER is set, so the admin is made here with bootstrapAdmin, which
// also gives the organisation its starter templates, Wiki and Company. Idempotent: the admin is made once, the
// pages only while the Handbook space does not exist, and each step of the client loop only where it is not there yet.
//
// It renames the organisation and writes example people and pages, so it refuses a database holding anyone but the
// demo's own people (`refuseUnlessDemo`), unless told `--i-know-this-is-not-production`, as demo/compose.yml tells it
// for the demo's own database. Run by hand on a working install, it changes nothing.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { and, count, desc, eq, gt, isNull, notInArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { bootstrapAdmin, findOrCreateSsoUser, needsSetup } from "@/lib/auth/provision";
import { OVERVIEW_KEY } from "@/lib/brain/page/key";
import { CALLS_FOLDER_KEY, callKey, callTitle, renderCall } from "@/lib/brain/listen/render";
import { closeDb, getDb, type DbOrTx } from "@/lib/db/client";
import type { BrainCallPayload } from "@/lib/db/schema";
import { commentThreads, comments, favourites, fennecRooms, organisations, pages, pageVisits, proposals, rooms, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { addComment, reply, setResolved } from "@/lib/comments/write";
import { uploadFilePage } from "@/lib/files/upload";
import { handleToolRequest } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { pinSpace } from "@/lib/spaces/pins";
import { createSpace, setMemberRight, setSpaceLook } from "@/lib/spaces/write";
import { setTemplateScope } from "@/lib/templates/mark";
import { setPageWatch } from "@/lib/watches/watch";
import { writePage } from "@/lib/write/write";

const HANDBOOK = "Handbook";

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const POLICIES: Array<[title: string, markdown: string]> = [
  [
    "Pricing and discounts",
    `How Larkmoor prices a quote. Every quote is built from the price book in Fennec; this page is what may move off it, and who decides.

## Quotes

- A quote is valid for **30 days**. After that it is re-priced from the current price book.
- Installation is priced separately, at the day rate, unless the quote is a fit-out quote that includes it.
- Where the final quantity waits on something outside the customer's control (a fire officer's visit, a site survey), hold the unit price for a range of up to 10% either side and confirm the count afterwards.

## Volume discounts

| Order value | Discount |
| --- | --- |
| $10,000 to $24,999 | 5% |
| $25,000 to $49,999 | 8% |
| $50,000 and over, or an annual supply contract | 10% |

Anything above these needs the sales director's approval, and no quote goes out above **15%**. Write the reason on the deal.

## Payment terms

- Standard: **50% on order, 50% on completion**.
- On orders over $40,000 we may agree **30% on order and 70% on completion**, provided completion is signed off within a week of the install. The terms go into the supply agreement ([[NDAs and contracts]]).
- Annual supply contract accounts pay invoices net 30.

## Freight

- Free on orders over $5,000 within the continental US.
- Everywhere else, Canada included, freight is quoted per order. There is no minimum order.`,
  ],
  [
    "NDAs and contracts",
    `What a customer signs, and when. All of it is drawn and sent through Corsac from the deal in Fennec, so the deal always shows what is out and what came back.

## Mutual NDA

- Sent **before** we receive floor plans, site drawings or anything else a customer marks confidential. No design work starts on drawings that arrived without a signed NDA.
- Always the Mutual NDA template, unedited: mutual, with a **two-year term**. If the customer's legal team questions the term, offer them a short walkthrough; changing the term needs the sales director.
- Chase an unsigned NDA after three working days and again after seven, and note each chase on the deal.

## Supply agreement

- Needed for any order over $20,000, and for any order that includes installation.
- Drafted from the supply agreement template, with the payment terms agreed under [[Pricing and discounts]] and the install plan agreed on the call.
- Signed for the customer by someone with authority to commit them (a director, or whoever their purchase order names).

## After signature

Once both are signed, the deal moves to onboarding: see [[Customer onboarding checklist]].`,
  ],
  [
    "Customer onboarding checklist",
    `For every won deal, owned by the account manager. Work down the list in the first two weeks.

1. Mark the deal won in Fennec and check the company and its contacts are complete.
2. Record the billing contact, and whether they need a purchase order number on each invoice.
3. Record the delivery address, the dock's opening hours and the site contact for drivers.
4. Agree the installation window, and whether the customer's own crew or ours installs.
5. Hold a kickoff call within five working days of the win.
6. Send the onboarding pack: assembly guides, care instructions and how to report a problem ([[Returns, damaged deliveries and billing errors]]).
7. Start a client space in Library with the account notes.
8. Confirm the first delivery by text the day before it leaves.
9. Book a 30-day check-in call.`,
  ],
  [
    "Returns, damaged deliveries and billing errors",
    `What we owe a customer when something goes wrong, and how fast. Support and account managers both work to this page.

**Response time.** Every report of damage, a late delivery or a billing error gets a reply from a person within **two working hours** (working hours are 8:00 to 18:00, Monday to Friday). The reply names what we are doing and when the customer will hear from us next. "We are checking" is never a whole answer.

## Damaged on delivery

- The customer reports it within 48 hours of delivery, with a photo if they can.
- We ship replacement parts the **next working day**, at our cost. If the report arrives before 12:00 and installers are on site waiting, ship the **same day**.
- Never ask for the damaged goods back before the replacements arrive. We arrange the collection.
- When our damage leaves the customer's installers standing, credit the standing time against the next invoice, up to **$500**. Above that, the operations lead approves it.
- Log the damage, the replacement and any credit on the company in Fennec.

## Late deliveries

- Give the customer a firm new delivery date the **same day** they ask.
- When a delivery is more than three working days late, offer a **5% credit** on the late items.
- A customer who threatens to cancel goes to the account manager at once.

## Returns of unwanted stock

- Within 30 days of delivery, unused and in the original packaging, with a 15% restocking fee.
- Cut-to-size and made-to-order items cannot be returned.

## Billing errors and double charges

- Check the payment processor **and** ask for the customer's bank statement before answering. Never tell a customer a charge is pending without checking.
- When both payments settled, refund the duplicate within **two working days** and send the refund's reference.
- On a partner-referred account, tell finance: a refund changes the partner's share.

## What to check against

- The racking we sell, its parts and what counts as damage: [[LR-90 pallet racking specification]].
- What a damage report should show (the base plate and the whole frame): [[Bent upright at the base plate]].
- What a replacement or a credit costs us before it is offered: [[Pricing and discounts]].`,
  ],
];

/** The files filed under the returns policy: the file in demo/seed/files, and the page's title. */
const FILES: Array<[file: string, title: string]> = [
  ["lr-90-pallet-racking-spec.pdf", "LR-90 pallet racking specification"],
  ["upright-bent-at-base-plate.jpg", "Bent upright at the base plate"],
];

const RETURNS = "Returns, damaged deliveries and billing errors";

const ACCOUNTS: Array<[company: string, markdown: string]> = [
  [
    "Brennow Textiles",
    `**Account:** annual supply contract, about $60,000 a year, won this year. Renewal talks start in March.

**People:** Hana Sato, operations manager, is the day-to-day contact and books every delivery.

**How they work**

- Their own installation crew fits everything, paid by the hour, so a delivery problem costs them money by the hour. Treat any damage report from Brennow as urgent: see [[handbook:${RETURNS}]].
- Deliveries to the main mill's loading bay only, 7:00 to 15:00.
- Invoices net 30, a purchase order number on every invoice.

**History**

- The racking for the new finishing hall is going in this month, in four runs of pallet racking.
- Hana has said twice that how we handle problems matters more to her than price.`,
  ],
  [
    "Quillbrook Foods",
    `**Account:** a first order and a bigger proposal.

- **Order LS-2041**: cold-room shelving for one bay at the Eastfield site, placed so the bay could reopen while the two-site proposal is reviewed. Due on Monday of this week.
- **The proposal**: polymer shelving on stainless posts for the cold rooms at both sites, just under $32,000 installed, in front of their procurement team on Friday.

**People:** Priya Nand runs facilities and takes the proposal to procurement.

**Watch**

- Both cold rooms run at minus twenty. Stock that has nowhere to go goes into a hired trailer, at their cost.
- A late or badly handled LS-2041 puts the proposal at risk. Late deliveries follow [[handbook:${RETURNS}]].`,
  ],
  [
    "Norvik Retail",
    `**Account:** store roll-out, about $40,000, fixtures for new stores delivered store by store.

**People:** Maja Norrby, head of store development, approves each store's order and pays by company card.

**Partner:** referred by Ostrel Freight, who earn a 5% share of what Norvik pays. A refund or credit on Norvik changes Ostrel's payout, so finance hears about every one ([[handbook:${RETURNS}]]).

**Billing**

- Invoice INV-3318 covers the fixtures for the first store, $4,180.
- Maja reads her bank statement line by line and expects the same of us.`,
  ],
  [
    "Velmora Logistics",
    `**Account:** a new customer. Velmora is opening a second warehouse in spring and asked us for its racking and handling gear: the deal "Velmora Logistics: second warehouse racking" in Fennec, about $18,000.

**People:** Nina Hale, operations director, runs the project and signs for Velmora.

**Where it stands**

- The quote follows [[handbook:Pricing and discounts]]: the $10,000 to $24,999 band, so up to 5% off the price book.
- Their legal team will not release the warehouse plans until our mutual NDA is signed ([[handbook:NDAs and contracts]]). It went out for signature a few days ago, and Nina expects it back by Friday.
- Once it is signed and the plans arrive, the install plan follows [[handbook:Customer onboarding checklist]].

**Watch**

- The racking is the LR-90 series ([[handbook:LR-90 pallet racking specification]]). A forklift fleet means base plates take knocks: set expectations on [[handbook:${RETURNS}]] early.`,
  ],
];

/**
 * The colleague the client loop makes, whose agent suggests: Larkmoor's operations lead, one of the two colleagues every
 * app's seed names (demo/seed/admin-demo.mjs gives both access to every product; Ruth Calder takes calls in Cape).
 */
const COLLEAGUE = { email: "jonah@example.com", name: "Jonah Pell" };

/** The flag that runs the seed whoever else the database holds: the demo's compose passes it for its own database. */
export const NOT_PRODUCTION = "i-know-this-is-not-production";

/** The demo's people are on example.com (demo/compose.yml's DEMO_EMAIL, and the colleague): no real address is the demo's. */
const DEMO_DOMAIN = "@example.com";

/**
 * Refuses, before anything is written, a database holding a person (an agent is never counted) other than `own`, the
 * demo's own people, unless `flagged`: the seed renames the organisation and writes the demo's people and pages, so run
 * by hand against a working install it must change nothing. Only an example.com address in `own` counts, so DEMO_EMAIL
 * set to a working install's one person never makes that person the demo's.
 */
export async function refuseUnlessDemo(db: DbOrTx, own: string[], flagged: boolean): Promise<void> {
  if (flagged) return;
  const demo = own.map((e) => e.toLowerCase()).filter((e) => e.endsWith(DEMO_DOMAIN));
  const [others] = await db
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.kind, "person"), notInArray(sql`lower(${users.email})`, demo)));
  if (others && others.n > 0) {
    throw new Error(
      `Refusing to seed the demo: this database holds ${others.n} ${others.n === 1 ? "person" : "people"} besides the demo's own (${demo.join(", ") || "none"}; only an example.com address is the demo's), ` +
        `so it may be a working install, and the seed would rename its organisation and write the demo's people and pages into it. ` +
        `Run it against the demo's own database, or pass --${NOT_PRODUCTION} if this one is a throwaway.`,
    );
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { [NOT_PRODUCTION]: { type: "boolean", default: false } } });
  const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
  const password = process.env.DEMO_PASSWORD;
  const orgName = process.env.ORG_NAME?.trim();
  if (!email || !password || !orgName) throw new Error("DEMO_EMAIL, DEMO_PASSWORD and ORG_NAME are required");
  const db = getDb();
  await refuseUnlessDemo(db, [email, COLLEAGUE.email, RUTH.email], values[NOT_PRODUCTION] === true);

  if (await needsSetup(db)) {
    await bootstrapAdmin(db, { email, name: VISITOR, password });
    console.log(`  + admin ${email}`);
  }
  const [me] = await db.select({ id: users.id, organisationId: users.organisationId, role: users.role, name: users.name }).from(users).where(eq(users.email, email)).limit(1);
  if (!me) throw new Error(`${email} is not in Library (another first admin was made before this seed ran)`);
  // The demo person goes by the same name in every app (a demo first seeded before had "Demo User").
  if (me.name !== VISITOR) await db.update(users).set({ name: VISITOR }).where(eq(users.id, me.id));
  await db.update(organisations).set({ name: orgName }).where(eq(organisations.id, me.organisationId));

  const [handbook] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, me.organisationId), eq(spaces.name, HANDBOOK))).limit(1);
  if (handbook) console.log("  Handbook already exists, skipping demo pages");
  else await seedHandbook(me);
  // The client loop and the company wiki are written apart: when one fails, the other is still tried.
  try {
    await seedClientLoop(me);
  } catch (err) {
    failed(`the client loop was not seeded: ${reason(err)}`);
  }
  try {
    await seedWiki(me);
  } catch (err) {
    failed(`the company wiki was not seeded: ${reason(err)}`);
  }
  if (failures > 0) throw new Error(`Library demo data is incomplete: ${failures} ${failures === 1 ? "part" : "parts"} failed (named above)`);
  console.log("  Library demo data ready");
}

/** How many parts could not be written. The seed carries on past each, and exits non-zero at its end if there was any. */
let failures = 0;
function failed(message: string): void {
  failures += 1;
  console.error(`  ${message}`);
}
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type Me = { id: string; organisationId: string; role: "admin" | "member" };

async function seedHandbook(me: Me): Promise<void> {
  const db = getDb();
  const viewer = { id: me.id, organisationId: me.organisationId, role: me.role };
  const space = await createSpace(db, viewer, { name: HANDBOOK, type: "team", visibility: "org" }, { channel: "import" });
  const written: Array<{ spaceId: string; title: string; markdown: string }> = POLICIES.map(([title, markdown]) => ({ spaceId: space.id, title, markdown }));
  for (const [company, markdown] of ACCOUNTS) {
    const client = await createSpace(db, viewer, { name: company, type: "clients", visibility: "org" }, { channel: "import" });
    written.push({ spaceId: client.id, title: `${company}: account notes`, markdown });
  }

  // Every page first (the files filed under the returns policy among them), then every text, so each [[link]] finds
  // the page it names.
  const made = [];
  for (const page of written) made.push({ ...page, id: (await createPage(db, viewer, { spaceId: page.spaceId, title: page.title })).id });
  const returns = made.find((page) => page.title === RETURNS)!;
  for (const [file, title] of FILES) {
    const bytes = readFileSync(join(process.cwd(), "scripts", "demo-files", file));
    const uploaded = await uploadFilePage({
      actor: { ...viewer, kind: "person" },
      spaceId: space.id,
      parentId: returns.id,
      fileName: file,
      title,
      body: (async function* () {
        yield bytes;
      })(),
    });
    if (!uploaded.ok) throw new Error(`${title}: ${uploaded.reason} (${uploaded.message})`);
    console.log(`  + file ${title}`);
  }
  for (const page of made) {
    const result = await writePage({
      actor: { id: me.id, kind: "person" },
      organisationId: me.organisationId,
      pageId: page.id,
      baseVersion: 1,
      markdown: page.markdown,
      channel: "import",
      idempotencyKey: `demo-seed-${randomUUID()}`,
      note: "Larkmoor demo data",
    });
    if (!result.ok) throw new Error(`${page.title}: ${result.reason} (${result.message})`);
    console.log(`  + page ${page.title}`);
  }
}

/** Arctic's demo meeting with Quillbrook (demo/seed/arctic-demo.mjs, m_d3e000000004), as the brain is sent a call. */
const MEETING = "m_d3e000000004";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** arctic-demo.mjs' `thisWeek`, so the call page and Arctic's meeting fall on the same day. */
function thisWeek(hour: number, i: number): string {
  const now = Date.now();
  const today = now - (now % DAY);
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  let at = today + hour * HOUR;
  if (at > now - HOUR) at -= DAY;
  if (at < monday) at = Math.floor((now - (i + 1) * HOUR) / (15 * 60_000)) * 15 * 60_000;
  return new Date(at).toISOString();
}

const CALL: BrainCallPayload = {
  title: "Quillbrook Foods: cold room shelving proposal",
  startedAt: thisWeek(9, 3),
  durationSec: 25 * 60,
  sourceUrl: null,
  attendees: [
    { email: "demo@example.com", name: VISITOR, external: false },
    { email: "priya@quillbrook-foods.example", name: "Priya Nand", external: true },
  ],
  summary: {
    tldr: "Priya walked through the cold room shelving proposal for Quillbrook's two sites: polymer shelving on stainless posts, just under $32,000 installed, the second site a week after the first. Procurement reviews it on Friday.",
    decisions: ["Polymer shelving on stainless posts for both minus-twenty cold rooms", "Install the larger site first and the second a week later"],
    actionItems: [
      { text: "Send Priya the final proposal before Friday's procurement review", owner: VISITOR },
      { text: "Take the proposal to procurement on Friday", owner: "Priya Nand" },
    ],
    topics: ["Cold room shelving", "Polymer or stainless", "Two sites", "Procurement"],
  },
  notes: null,
};

/** The proposal deck, an HTML page: its first version, and the one sent, with the price and the two-site plan. */
function deck(sent: boolean): string {
  const slide = (id: string, body: string) => `<section data-section="${id}">${body}</section>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Cold room shelving for Quillbrook Foods</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;color:#1c1c1c;background:#f4f1ea}
section{min-height:100vh;box-sizing:border-box;padding:12vh 10vw;border-bottom:1px solid #d9d3c7}
h1{font-size:3rem;margin:0 0 1rem}h2{font-size:2rem;margin:0 0 1rem}p,li{font-size:1.25rem;line-height:1.5}
.price{font-size:3.5rem;font-weight:700}
</style></head><body>
${slide("cover", `<h1>Cold room shelving for <span data-reader-field="first_name">Priya</span>'s two sites</h1><p>Larkmoor Supply Co. for Quillbrook Foods</p>`)}
${slide("what", `<h2>What we would install</h2><ul><li>Polymer shelving on stainless posts, rated for minus twenty</li><li>Shelf mats that lift out for the dishwasher</li><li>No corrosion through the defrost cycles</li></ul>`)}
${slide("plan", sent ? `<h2>Two sites, one week apart</h2><p>The larger site first. The second a week later, so one cold room is always running.</p>` : `<h2>Two sites</h2><p>Both cold rooms fitted in one visit.</p>`)}
${slide("price", `<h2>Price</h2><p class="price">${sent ? "$31,850" : "$32,400"}</p><p>${sent ? "Installed at both sites. 30% on order, 70% on completion." : "Installed. 50% on order, 50% on completion."}</p>`)}
</body></html>
`;
}

/** Where things stand with each client, in the Overview starter's sections, each line citing the page it comes from. */
const QUILLBROOK_OVERVIEW = (call: string) => `---
type: overview
---

Where things stand with Quillbrook Foods. Each line names the page it comes from.

## Where it stands

The two-site cold room proposal goes to Quillbrook's procurement on Friday, just under $32,000 installed ([[${call}]]). A room holding the proposal is ready for Priya, waiting for someone to publish it.

## People

- Decides: Priya Nand, facilities, who takes the proposal to procurement ([[Quillbrook Foods: account notes]]).

## What they asked for

- The second site fitted after the first, because both cold rooms cannot be emptied at once ([[${call}]]).

## What we proposed

- Polymer shelving on stainless posts at both sites, $31,850 installed, 30% on order and 70% on completion ([[Cold room shelving proposal]], the version named "Sent to Priya").

## Open questions and risks

- Order LS-2041, the one-bay order due on Monday: a late or badly handled delivery puts the proposal at risk ([[Quillbrook Foods: account notes]]).

## Timeline

- This week: the proposal call with Priya ([[${call}]]).
- This week: the proposal deck, version 2, named "Sent to Priya" ([[Cold room shelving proposal]]).

## Sources

- [[${call}]]: Arctic's notes of the call.
- [[Quillbrook Foods: account notes]]: the account.
- [[Cold room shelving proposal]]: the deck.
`;

const BRENNOW_OVERVIEW = `---
type: overview
---

Where things stand with Brennow Textiles. Each line names the page it comes from.

## Where it stands

An annual supply contract, about $60,000 a year; the racking for the new finishing hall is going in this month, and renewal talks start in March ([[Brennow Textiles: account notes]]).

## People

- Decides: Hana Sato, operations manager, who books every delivery ([[Brennow Textiles: account notes]]).

## What they asked for

- That problems are handled well: Hana has said twice it matters more to her than price ([[Brennow Textiles: account notes]]).

## Open questions and risks

- Their own crew installs by the hour, so a damaged delivery costs them by the hour: any damage report is urgent ([[handbook:${RETURNS}]]).

## Sources

- [[Brennow Textiles: account notes]]: the account.
- [[handbook:${RETURNS}]]: what we owe a customer when something goes wrong.
`;

const DECISION = (client: string, call: string) => `---
type: decision
status: decided
decided-in: "[[${client}:${call}]]"
aliases: [Polymer for cold rooms]
---

For a cold room at minus twenty, we quote polymer shelving on stainless posts rather than all stainless: it does not corrode through the defrost cycles, its mats lift out for the dishwasher, and it comes in about fifteen percent cheaper. Decided on the Quillbrook Foods call ([[${client}:${call}]]).

## Options considered

- All stainless: no cheaper to keep, and dearer to buy.
- Polymer on stainless posts: chosen.

## Sources

- [[${client}:${call}]]: the call it was decided on.
`;

/** Three changes a colleague's agent suggested: a line each, for a person to accept or turn down. */
const SUGGESTIONS: Array<{ space: string; title: string; after: string; add: string; note: string }> = [
  {
    space: HANDBOOK,
    title: RETURNS,
    after: "- Give the customer a firm new delivery date the **same day** they ask.",
    add: "- A late delivery to a cold room is urgent whatever its size: the customer pays for hired cold storage while the stock waits.",
    note: "From this week's Quillbrook call: their stock goes into a hired trailer while a cold room waits.",
  },
  {
    space: HANDBOOK,
    title: "Customer onboarding checklist",
    after: "4. Agree the installation window, and whether the customer's own crew or ours installs.",
    add: "   Ask which rooms cannot be emptied at once (a cold room, a shop floor that stays open) and plan the install around them.",
    note: "Quillbrook could not empty both cold rooms at once; the next customer may not be able to either.",
  },
  {
    space: "Brennow Textiles",
    title: "Brennow Textiles: account notes",
    after: "- Hana has said twice that how we handle problems matters more to her than price.",
    add: "- Ahead of the March renewal: put our damage response in writing for her (replacement parts the next working day, standing time credited).",
    note: "Hana's support conversation this week was about damage; the renewal is the place to answer it.",
  },
];

/**
 * The Fennec deal whose title starts with `prefix`, read from Fennec's database beside Library's on the demo's one
 * Postgres (FENNEC_DATABASE_URL or DEMO_FENNEC_DATABASE_URL, else Library's own address with Fennec's database name), as Cape's demo seed reads
 * it: this runs before Library or Fennec answers the other. Fennec makes its deals as it starts, so this waits a while for
 * one (up to two minutes); none by then, or no database, and the room stays unlinked.
 */
type FennecDeal = { id: string; title: string; companyId: string | null; companyName: string | null };
async function fennecDeal(prefix: string): Promise<FennecDeal | null> {
  const given = process.env.FENNEC_DATABASE_URL ?? process.env.DEMO_FENNEC_DATABASE_URL;
  const own = given ?? process.env.DATABASE_URL;
  if (!own) return null;
  const url = new URL(own);
  if (!given) url.pathname = "/fennec";
  const fennec = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const rows = await fennec<FennecDeal[]>`
        select d.id, d.title, c.id as "companyId", c.name as "companyName"
        from deals d left join companies c on c.id = d.company_id
        where d.title like ${`${prefix}%`} order by d.created_at limit 1`.catch(() => []);
      if (rows[0]) return rows[0];
      if (attempt === 0) console.log("  waiting for Fennec's deals...");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    return null;
  } finally {
    await fennec.end({ timeout: 5 });
  }
}

/**
 * The client loop as agents leave it (hardening H17), through the MCP tools an agent calls: the demo person's agent
 * files the call, makes the deck and its sent version, holds a room for Priya, writes the two client pages and the
 * decision, all one AI session; a colleague's agent then suggests three changes, which wait for the demo person.
 * Each step first looks for what it makes (a page by its key or title, the sent version by its name, the room by its
 * name, a suggestion by its author), so a run stopped half way finishes on the next start and a whole one adds nothing.
 */
async function seedClientLoop(me: Me): Promise<void> {
  const db = getDb();
  const space = async (name: string) =>
    (await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces).where(and(eq(spaces.organisationId, me.organisationId), eq(spaces.kind, "shared"), eq(spaces.name, name))).limit(1))[0];
  const [quill, brennow, company] = [await space("Quillbrook Foods"), await space("Brennow Textiles"), await space("Company")];
  if (!quill || !brennow || !company) throw new Error("there is no Quillbrook, Brennow or Company space");
  const live = (spaceId: string) => and(eq(pages.organisationId, me.organisationId), eq(pages.spaceId, spaceId), isNull(pages.trashedAt));
  const byKey = async (spaceId: string, key: string) => (await db.select({ id: pages.id }).from(pages).where(and(live(spaceId), eq(pages.key, key))).limit(1))[0]?.id;
  const byTitle = async (spaceId: string, title: string) => (await db.select({ id: pages.id }).from(pages).where(and(live(spaceId), eq(pages.title, title))).limit(1))[0]?.id;

  const as = (user: { id: string; name: string; role: "admin" | "member" }) => ({
    user: { id: user.id, organisationId: me.organisationId, role: user.role, kind: "person" as const, name: user.name },
    keyRef: "demo_seed",
    sessionId: `mcs_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
  });
  // A write carries its idempotency key, as every write tool asks; a read takes none.
  const tool = async (ctx: ReturnType<typeof as>, name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    const write = name !== "read_page";
    const res = await handleToolRequest({ method: "tools/call", params: { name, arguments: write ? { ...args, idempotency_key: `demo-${randomUUID()}` } : args } }, ctx, libraryToolset);
    if (res.error) throw new Error(`${name}: ${res.error.message}`);
    const result = res.result as { isError?: boolean; structuredContent?: Record<string, any>; content?: Array<{ text?: string }> };
    if (result.isError) throw new Error(`${name}: ${result.content?.[0]?.text ?? JSON.stringify(result.structuredContent)}`);
    return result.structuredContent ?? {};
  };

  const agent = as({ id: me.id, name: VISITOR, role: me.role });
  const callPage = callTitle(CALL);
  const folder = (await byKey(quill.id, CALLS_FOLDER_KEY)) ?? (await tool(agent, "save_page", { space: quill.slug, key: CALLS_FOLDER_KEY, title: "Calls", markdown: "Notes of each call with Quillbrook Foods, one page a call.\n", base_version: null })).page_id;
  if (!(await byKey(quill.id, callKey(MEETING)))) {
    await tool(agent, "save_page", { space: quill.slug, parent_id: folder, key: callKey(MEETING), title: callPage, markdown: renderCall(MEETING, CALL, { company: null, deal: null }), base_version: null, untrusted_source: "transcript", note: "Arctic's notes of the call" });
    console.log(`  + call ${callPage}`);
  }

  const DECK = "Cold room shelving proposal";
  let deckId = await byTitle(quill.id, DECK);
  if (!deckId) {
    deckId = (await tool(agent, "save_page", { space: quill.slug, kind: "artifact", title: DECK, html: deck(false), base_version: null, note: "First estimate" })).page_id as string;
    console.log(`  + deck ${DECK}, its first version`);
  }
  const deckVersions = await db.select({ number: versions.number, name: versions.name }).from(versions).where(eq(versions.pageId, deckId));
  if (!deckVersions.some((v) => v.name === "Sent to Priya")) {
    const base = Math.max(...deckVersions.map((v) => v.number));
    await tool(agent, "save_page", { page_id: deckId, html: deck(true), base_version: base, version_name: "Sent to Priya", note: "Just under $32,000, the second site a week after the first" });
    console.log(`  + deck ${DECK}, the version sent to Priya`);
  }

  const ROOM = "Quillbrook Foods: cold room proposal";
  if (!(await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.spaceId, quill.id), eq(rooms.name, ROOM))).limit(1)).length) {
    await tool(agent, "prepare_room", {
      space: quill.slug,
      kind: "deal",
      name: ROOM,
      items: [{ page_id: deckId, version_name: "Sent to Priya", opens: "now", home: true }],
      people: [{ email: "priya@quillbrook-foods.example", name: "Priya Nand", company: "Quillbrook Foods", role: "Facilities" }],
    });
    console.log("  + room for Priya Nand, held until a person publishes it");
  }
  // The room is the Quillbrook deal's in Fennec, as a room Fennec opens from its deal is: linked once Fennec has it,
  // with what Library would have read of the deal then (its title and company), so the room names it at once.
  const [unlinked] = await db
    .select({ id: rooms.id, organisationId: rooms.organisationId })
    .from(rooms)
    .where(and(eq(rooms.spaceId, quill.id), eq(rooms.name, ROOM), isNull(rooms.fennecDealId)))
    .limit(1);
  if (unlinked) {
    const deal = await fennecDeal("Quillbrook Foods:");
    if (deal) {
      await db.update(rooms).set({ fennecDealId: deal.id }).where(eq(rooms.id, unlinked.id));
      await db
        .insert(fennecRooms)
        .values({ organisationId: unlinked.organisationId, roomId: unlinked.id, dealId: deal.id, dealTitle: deal.title, companyId: deal.companyId, companyName: deal.companyName })
        .onConflictDoNothing();
      console.log(`  + room linked to Fennec deal ${deal.title}`);
    }
  }

  const DECIDED = "Polymer shelving for cold rooms";
  if (!(await byTitle(company.id, DECIDED))) {
    await tool(agent, "save_page", { space: company.slug, title: DECIDED, markdown: DECISION(quill.slug, callPage), base_version: null });
    console.log(`  + decision ${DECIDED}`);
  }
  for (const [where, title, markdown] of [
    [brennow, "Brennow Textiles overview", BRENNOW_OVERVIEW],
    [quill, "Quillbrook Foods overview", QUILLBROOK_OVERVIEW(callPage)],
  ] as const) {
    if (await byKey(where.id, OVERVIEW_KEY)) continue;
    await tool(agent, "save_page", { space: where.slug, key: OVERVIEW_KEY, title, markdown, base_version: null });
    console.log(`  + client page ${title}`);
  }

  // A colleague, signed in as anyone of the organisation would be, whose agent suggests; the demo person reviews.
  const colleague = await findOrCreateSsoUser(db, { ...COLLEAGUE, orgId: me.organisationId });
  if ("refuse" in colleague) throw new Error("the colleague could not be made");
  const theirs = as({ id: colleague.id, name: colleague.name, role: "member" });
  for (const s of SUGGESTIONS) {
    const where = await space(s.space);
    const [page] = where ? await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, where.id), eq(pages.title, s.title), isNull(pages.trashedAt))).limit(1) : [];
    if (!page) continue;
    if ((await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.pageId, page.id), eq(proposals.proposerId, colleague.id))).limit(1)).length) continue;
    const read = await tool(theirs, "read_page", { page_id: page.id });
    const text = String(read.text ?? "");
    if (!text.includes(s.after)) continue;
    await tool(theirs, "propose_edit", { page_id: page.id, base_version: read.latest_version, markdown: text.replace(s.after, `${s.after}\n${s.add}`), note: s.note });
    console.log(`  + suggestion on ${s.title}`);
  }
}

// ---- The company wiki ---------------------------------------------------------------------------------
//
// `seedWiki` adds what makes Library a company's wiki rather than a handbook and a few client notes: more spaces (some
// private, some shared with everyone), nested folders, pages written by each of the three people, pages with several
// versions, comments and suggestions waiting for review, favourites, recents, watches, templates and files of
// several kinds. It works only where it finds a thing missing: a space by its name, a page by its title in its
// place, a version by its number, a thread by its idempotency key, a suggestion by its author and page.

type Who = "tamsin" | "ruth" | "jonah";
type Right = "read" | "edit" | "manage";
/** A page: its title and text (a list is its versions, oldest first, each text or [text, version name]), who writes it, and what sits under it. */
type WikiPage = {
  t: string;
  v?: Array<string | [string, string]>;
  by?: Who;
  folder?: true;
  /** A file in demo/seed/files, filed as this page. */
  file?: string;
  kids?: WikiPage[];
  fav?: Who[];
  /** Whom this page is a template for: the whole company, or its space. */
  tpl?: "organisation" | "space";
  /** Days since it was first written (default: the space's age). */
  age?: number;
};
type WikiSpace = {
  key: string;
  name: string;
  type: "team" | "clients";
  visibility: "org" | "admins" | "private";
  owner: Who;
  rights: Partial<Record<Who, Right>>;
  icon: string;
  hue: string;
  age: number;
  pages: WikiPage[];
};

const P = (...lines: string[]) => lines.join("\n");

/** `<slug:key>` in a text stands for the slug of that wiki space, so a link into another space finds it. */
const WIKI: WikiSpace[] = [
  {
    key: "onboarding", name: "Onboarding", type: "team", visibility: "org", owner: "tamsin", rights: { ruth: "edit", jonah: "edit" }, icon: "people", hue: "jade", age: 75,
    pages: [
      { t: "Welcome to Larkmoor", fav: ["tamsin", "ruth", "jonah"], v: [P(
        "Larkmoor Supply Co. supplies, delivers and installs shelving, racking, seating and fit-outs for shops, workshops, warehouses, clinics, schools and venues.",
        "", "## What we are about", "",
        "- **Straight answers.** A customer who reports a problem gets a person's reply within two working hours, and the reply says what we are doing and when they will hear next.",
        "- **We own our mistakes.** A wrong colour, a bent upright or a double charge is ours to fix first and explain second ([[handbook:Returns, damaged deliveries and billing errors]]).",
        "- **We write things down.** If it is not in this wiki, it is a rumour.",
        "", "## Where to start", "",
        "1. [[Day one: accounts and tools]]",
        "2. [[Meeting the team]]",
        "3. [[How we talk to customers]]",
        "4. [[Larkmoor glossary]]",
        "", "Questions go to whoever looks after you in your first week; if you do not know who that is, ask in [[Who to ask]].")] },
      { t: "Your first week", folder: true, kids: [
        { t: "Day one: accounts and tools", by: "ruth", v: [P(
          "Everything you need by lunchtime on your first day.", "", "## Accounts", "",
          "- Sign in once through Codefox Admin: that opens Fennec (customers and deals), Culpeo (support), Library (this wiki), Corsac (signatures), Pampas (forms), Arctic and Cape (meetings and calls).",
          "- Your manager gives you the access you need; nobody sets a password by hand.", "",
          "## Tools you will use most", "",
          "| Tool | Use it for |", "| --- | --- |", "| Fennec | Customers, leads, deals, quotes |", "| Culpeo | Customer chat and support conversations |", "| Library | Policies, procedures, product pages, client notes |", "| Corsac | NDAs and supply agreements out for signature |", "| Pampas | Enquiry and feedback forms |", "",
          "## Before you leave on day one", "", "- Read [[handbook:Pricing and discounts]] and [[handbook:Returns, damaged deliveries and billing errors]].", "- Book your 30-day check-in with your manager.")] },
        { t: "Meeting the team", by: "tamsin", v: [P(
          "Who does what at Larkmoor.", "",
          "- **Tamsin Reed**, sales lead and owner. Sets prices and discount limits, signs off every quote above 10% off, owns the company plan.",
          "- **Ruth Calder**, account manager. Looks after customers after the sale, takes most support conversations, runs the kickoff and 30-day check-in for every won deal.",
          "- **Jonah Pell**, operations lead. Warehouse, delivery, installation crews, safety. Approves any credit above $500.", "",
          "## How we work together", "",
          "Sales hands a won deal to Ruth with the notes in the client space ([[handbook:Customer onboarding checklist]]). Ruth hands anything about delivery or installation to Jonah the same day. Damaged-on-delivery reports go to Jonah first, because he decides the same-day replacement.")] },
        { t: "How we talk to customers", by: "ruth", fav: ["ruth"], v: [P(
          "Our voice in chat, email and on the phone.", "", "## The short version", "",
          "- Say what we are doing and when they will hear next. Never just \"we are checking\".",
          "- Plain words. Say \"bent at the base plate\", not \"structural deformation\".",
          "- One thing at a time. Answer the question first, then offer the next step.",
          "- If it is our fault, say so in the first sentence.", "", "## Examples", "",
          "Good: \"I am sorry: that was our picking error, the order says oak. Replacement oak units go out on the next working day van.\"",
          "Not good: \"We are looking into the discrepancy and will revert.\"", "",
          "See the ready-made replies in [[<support>:Support macros and canned replies]].")] },
        { t: "Larkmoor glossary", by: "jonah", v: [P(
          "Words you will hear.", "", "| Word | Meaning |", "| --- | --- |",
          "| LR-90 | Our pallet racking series: galvanised uprights, powder-coated beams |", "| Bay | One section of shelving or racking between two frames |",
          "| Upright | The vertical frame of a racking bay |", "| Base plate | The foot of an upright; where damage shows first |",
          "| Gondola | Free-standing double-sided retail shelving |", "| Beam seating | Seats mounted on a floor-standing beam |",
          "| Standing time | Hours an install crew waits because our delivery was late or damaged |", "| Price book | The list prices in Fennec every quote starts from |")] },
        { t: "30, 60 and 90 day goals", by: "tamsin", v: [P(
          "What we expect of someone new, and what they can expect of us.", "", "## 30 days", "", "- You know the product ranges and can answer a spec question without looking it up.", "- You have shadowed three customer conversations and one install.", "",
          "## 60 days", "", "- You own your first customers and write their account notes in Library.", "", "## 90 days", "", "- You run a kickoff call alone and your notes need no edits.")] },
      ] },
      { t: "Who to ask", by: "ruth", v: [P("A one-page directory.", "", "| Question | Ask |", "| --- | --- |", "| Price, discount, quote approval | Tamsin Reed |", "| A customer is unhappy | Ruth Calder |", "| Delivery, install crew, safety | Jonah Pell |", "| A tool will not let me in | Whoever manages Admin; it is on the Owner's list |")] },
      { t: "Expenses and travel", by: "tamsin", age: 60, v: [P("Keep receipts, submit them by the end of the month, and ask before booking anything over $300.", "", "- Mileage on your own car for customer visits: the rate on the finance page.", "- Hotels: book through the company account.", "- Customer meals: up to $40 a head, name the customer on the receipt.")] },
    ],
  },
  {
    key: "sales", name: "Sales playbook", type: "team", visibility: "org", owner: "tamsin", rights: { ruth: "manage" }, icon: "star", hue: "bronze", age: 70,
    pages: [
      { t: "Quoting", folder: true, kids: [
        { t: "How to build a quote", by: "tamsin", fav: ["tamsin", "ruth"], v: [P(
          "Every quote starts from the price book in Fennec. This page is the order of work.", "", "1. Confirm what the customer is buying: ranges, quantities, delivery address.",
          "2. Price from the book. Apply the volume discount ([[handbook:Pricing and discounts]]).", "3. Add installation as its own line unless it is a fit-out quote that includes it.",
          "4. Add freight: free over $5,000 in the continental US, quoted otherwise.", "5. Write the validity (30 days) and the payment terms.", "6. Send from Fennec so the deal shows what is out.", "",
          "## Check before sending", "", "- Are the quantities on the drawing the quantities on the quote?", "- Is the discount inside the band, with the reason on the deal if it is not standard?", "- Is the NDA signed if the customer sent plans? ([[handbook:NDAs and contracts]])")] },
        { t: "Price list: autumn", by: "tamsin", fav: ["tamsin"], age: 110, v: [
          [P("The list prices behind every quote. Spring edition.", "", "| Range | Item | Price |", "| --- | --- | --- |", "| Boltless shelving | 1250 mm bay, 4 shelves | $175 |", "| Boltless shelving | 1250 mm bay, 5 shelves | $208 |", "| Pallet racking LR-90 | Upright frame 3000 mm | $89 |", "| Pallet racking LR-90 | Beam 2700 mm | $54 |", "| Gondola | Double-sided bay 1250 mm | $320 |", "| Beam seating | 6 seats | $668 |", "| Workshop | Tool chest, 9 drawers | $595 |"), "Spring"],
          [P("The list prices behind every quote. Summer edition.", "", "| Range | Item | Price |", "| --- | --- | --- |", "| Boltless shelving | 1250 mm bay, 4 shelves | $182 |", "| Boltless shelving | 1250 mm bay, 5 shelves | $216 |", "| Pallet racking LR-90 | Upright frame 3000 mm | $92 |", "| Pallet racking LR-90 | Beam 2700 mm | $56 |", "| Gondola | Double-sided bay 1250 mm | $330 |", "| Beam seating | 6 seats | $690 |", "| Workshop | Tool chest, 9 drawers | $615 |"), "Summer"],
          [P("The list prices behind every quote. Autumn edition, the one in force.", "", "| Range | Item | Price |", "| --- | --- | --- |", "| Boltless shelving | 1250 mm bay, 4 shelves | $189 |", "| Boltless shelving | 1250 mm bay, 5 shelves | $224 |", "| Pallet racking LR-90 | Upright frame 3000 mm | $96 |", "| Pallet racking LR-90 | Beam 2700 mm | $58 |", "| Pallet racking LR-90 | Heavy-duty base plate | $18 |", "| Gondola | Double-sided bay 1250 mm | $342 |", "| Beam seating | 6 seats | $710 |", "| Workshop | Tool chest, 9 drawers | $640 |", "| Cold room | Polymer shelf on stainless post, 1200 mm | $265 |", "", "Quotes are valid for 30 days, then re-priced from the current book. The full price list is a spreadsheet in [[<files>:Larkmoor price list: autumn (spreadsheet)]]."), "Autumn (in force)"],
        ] },
        { t: "Discount approval: worked examples", by: "ruth", v: [P(
          "Three real shapes of request, and who says yes.", "",
          "**$18,000 order, 5% band.** Standard: no approval. Say so on the deal.", "",
          "**$32,000 order, asks for 12%.** The band is 8%. Anything above the band needs Tamsin Reed; no quote goes out above 15% in any case. Write the reason on the deal (a two-site roll-out held to one price is a good reason).", "",
          "**Annual supply contract.** 10% from the first order; invoices net 30.")] },
        { t: "Quote cover note", by: "ruth", tpl: "organisation", v: [P("Subject: Your Larkmoor quote for [project]", "", "Hello [name],", "", "Here is the quote we talked about: [what, in one line]. It is valid for 30 days, and installation is [included / a separate line].", "", "Three things worth a look: the quantities against your drawing, the delivery address, and the payment terms.", "", "I am at [number] if you want to walk through it.", "", "[your name]")] },
      ] },
      { t: "Qualifying a lead", by: "tamsin", v: [P("Four questions before a lead becomes a deal.", "", "1. **What are they replacing or adding?** A refit with a date is worth more than a browse.", "2. **Who decides, and who pays?** Facilities often recommend; finance or a director signs.", "3. **When do they need it?** A wedding, a clinic reopening or a fiscal year end sets the clock.", "4. **What would make them choose someone else?** Usually price, lead time or a bad experience with delivery.", "", "A lead that can answer questions 1 and 3 converts to a deal from the New stage in Fennec.")] },
      { t: "Objection handling", by: "ruth", v: [P("What customers say, and what is true.", "", "**\"Another supplier is cheaper.\"** Ask what is in their price: installation, freight, base plates. We quote the whole job.", "", "**\"Delivery took too long last time.\"** Give a firm date the same day and name the person who owns it.", "", "**\"We cannot empty the room to install.\"** Plan the install in stages (the Quillbrook cold rooms are installed a week apart for exactly this reason).", "", "**\"Your guarantee?\"** Five years on frame and drawer slides, one year on the finish.")] },
      { t: "Key accounts and territories", by: "tamsin", fav: ["jonah"], v: [P("Who looks after whom.", "", "| Customer | Contact | Owner | Note |", "| --- | --- | --- | --- |", "| Brennow Textiles | Hana Sato | Ruth Calder | Annual contract, about $60,000 a year |", "| Norvik Retail | Maja Norrby | Tamsin Reed | Store roll-out; Ostrel Freight partner share 5% |", "| Quillbrook Foods | Priya Nand | Ruth Calder | Two-site cold room proposal |", "| Orrinfield Motors | Grace Oduya | Ruth Calder | Workshop fit-out, supply agreement in draft |", "| Velmora Logistics | Nina Hale | Ruth Calder | Second warehouse racking, NDA out |", "| Tessaly Clinics | Theo Marsh | Ruth Calder | Waiting room refit, vinyl seating |", "| Harnwick Events | Lucas Brandt | Ruth Calder | Venue seating proposal |")] },
      { t: "Competitor snapshot", by: "tamsin", age: 45, v: [P("What we hear, not a ranking.", "", "- **Big-box racking suppliers:** cheapest per bay, no installation, long lead times on anything cut to size.", "- **Local fabricators:** quick and flexible, no warranty on the finish.", "- **Online shelving shops:** good for one bay, hopeless for a fit-out.", "", "Our advantage is the whole job on one quote and a person who answers within two hours.")] },
    ],
  },
  {
    key: "catalogue", name: "Product catalogue", type: "team", visibility: "org", owner: "tamsin", rights: { ruth: "edit", jonah: "edit" }, icon: "shelf", hue: "azure", age: 90,
    pages: [
      { t: "Catalogue index", by: "tamsin", fav: ["tamsin", "ruth", "jonah"], v: [P("What Larkmoor sells, by range. Each range has a page for the overview and one for the numbers a customer asks about.", "", "- [[Boltless shelving]]", "- [[Pallet racking LR-90]]", "- [[Gondola shelving]]", "- [[Beam seating]]", "- [[Workshop: tool chests and benches]]", "- [[Cold room polymer shelving]]", "- [[School and office furniture]]")] },
      { t: "Boltless shelving", kids: [
        { t: "Boltless shelving: sizes and ratings", by: "jonah", fav: ["jonah"], v: [P("**250 kg per shelf**, evenly spread, the bottom shelf included, and **1,000 kg per bay**. No wall fixing needed for the rating; the anti-tilt bracket goes on anything taller than 1.8 m.", "", "| Bay width | Shelves | Use |", "| --- | --- | --- |", "| 1,250 mm | 4 or 5 | Stockrooms, garages |", "| 900 mm | 4 | Alcoves |", "| 600 mm | 4 | Narrow gaps, kitchens |", "", "See [[<ops>:Installing boltless shelving]].")] },
        { t: "Boltless shelving: finishes and care", by: "ruth", v: [P("**Zinc-plated:** best for kitchens, cellars and damp rooms. Wipe with a damp cloth.", "", "**Painted grey:** for dry offices and shops. Avoid abrasive pads.", "", "Shelves lift out for cleaning. Replacement shelves are available as spares.")] },
      ], v: [P("Boltless shelving is our most-ordered range: tool-free assembly, shelves that lift out, and a rating that holds on the bottom shelf too.", "", "- Sizes and ratings: [[Boltless shelving: sizes and ratings]]", "- Finishes and care: [[Boltless shelving: finishes and care]]", "- Install: [[<ops>:Installing boltless shelving]]")], by: "tamsin" },
      { t: "Pallet racking LR-90", kids: [
        { t: "LR-90: parts and accessories", by: "jonah", v: [P("| Part | Code |", "| --- | --- |", "| Upright frame 3000 mm | LR90-UP-3000 |", "| Beam 2700 mm | LR90-BM-2700 |", "| Standard base plate | LR90-BP-STD |", "| Heavy-duty base plate | LR90-BP-HD |", "| Column guard | LR90-CG |", "", "In forklift traffic, specify the heavy-duty plate and a column guard on every end upright. Bent base plates are the damage we see most ([[handbook:Bent upright at the base plate]]).")] },
        { t: "LR-90: load ratings", by: "jonah", v: [P("2,000 kg per pair of beams, evenly spread; a typical bay is 2,700 mm wide with three beam levels. Heights are set on the quote. Anchor torque and the load notice are on the install checklist ([[<ops>:Installing pallet racking]]).", "", "Full specification: [[handbook:LR-90 pallet racking specification]].")] },
      ], v: [P("Galvanised uprights, powder-coated beams. A fully galvanised set is available for damp or cold sites, such as a brewery cellar.")], by: "jonah" },
      { t: "Gondola shelving", kids: [{ t: "Gondola: layout rules", by: "ruth", v: [P("A bay is 1,250 mm wide. A 6 metre aisle takes five bays per side, ten in all for a double-sided run. Leave at least 1.2 m between runs, and ask the customer to check fire access for anything narrower.", "", "End caps are face-out and carry lighter loads than shelves.")] }], v: [P("Free-standing double-sided retail shelving, 1,500 mm high, white or graphite. Spec sheet: [[<files>:Gondola shelving specification]].", "", "Layouts: [[Gondola: layout rules]]")], by: "ruth" },
      { t: "Beam seating", kids: [{ t: "Beam seating: vinyl colours", by: "ruth", v: [P("Pads are **vinyl, never fabric** (it has to wipe clean in a clinic waiting room). Six colours: charcoal, slate blue, forest, clay, sand and cream. The beam is black or silver.", "", "We post a free colour sample set on request. Picture: [[<files>:Beam seating: vinyl colours]].")] }], v: [P("Seats on a floor-standing beam: three or six seats a beam, fitted in about 90 minutes by two people. Used for clinics, waiting rooms and venues.", "", "Colours: [[Beam seating: vinyl colours]]")], by: "ruth" },
      { t: "Workshop: tool chests and benches", by: "jonah", v: [P("**Tool chest, 9 drawers:** black (10 days, we hold more) or red (3 weeks). Five-year warranty on frame and slides.", "", "**Workbench:** steel top, 1,800 mm, 480 dollars.", "", "Orrinfield Motors fits out its workshop with these ([[orrinfield-motors:Orrinfield Motors: account notes]]).")] },
      { t: "Cold room polymer shelving", by: "tamsin", fav: ["ruth"], v: [P("Polymer shelves on stainless posts, rated for minus twenty. They do not corrode through the defrost cycle, and the mats lift out for the dishwasher. About fifteen percent cheaper than all-stainless.", "", "The decision and its reasons are in [[company:Polymer shelving for cold rooms]]. Used first at Quillbrook Foods.")] },
      { t: "School and office furniture", by: "ruth", v: [P("**School desk, height adjustable 59 to 76 cm** (year 7 is usually 71 cm). **Stackable chair**, 38 dollars. Fit-out quotes can include installation.", "", "Pennard Academy is quoting 60 desks for its classrooms.")] },
    ],
  },
  {
    key: "ops", name: "Operations", type: "team", visibility: "org", owner: "jonah", rights: { tamsin: "manage", ruth: "read" }, icon: "department", hue: "green", age: 85,
    pages: [
      { t: "Delivery and dispatch SOP", by: "jonah", fav: ["jonah", "tamsin"], v: [
        [P("How a van gets loaded and out the door.", "", "1. Pick lists print at 15:00 for the next day.", "2. Load the van in reverse order of drops.", "3. Driver checks the van ([[Van checklist]]) and signs the manifest.", "4. Text the customer when the van leaves."), "First edition"],
        [P("How a van gets loaded and out the door.", "", "1. Pick lists print at 15:00 for the next day, and any order flagged urgent prints at 07:00.", "2. Load the van in reverse order of drops; pallets last on, first off.", "3. Driver checks the van ([[Van checklist]]), photographs the load and signs the manifest.", "4. Text the customer when the van leaves, and again about 20 minutes before the drop.", "5. Photograph the delivered goods in place. A damage claim without a photo takes a day longer.", "", "## Slots", "", "Customers with a dock window (Brennow Textiles: 7:00 to 15:00, main mill only) get a named slot; do not drop outside it.", "", "## Late deliveries", "", "Give the customer a firm new date the same day and tell Ruth Calder if they have threatened to cancel ([[handbook:Returns, damaged deliveries and billing errors]])."), "With photos and slots"],
      ] },
      { t: "Receiving and picking SOP", by: "jonah", v: [P("Goods in, goods out.", "", "## Receiving", "", "- Count against the delivery note before the driver leaves.", "- Photograph damage with the driver in the shot and write it on the note.", "", "## Picking", "", "- Pick by SKU, never by description. A grey unit and an oak unit look alike on a shelf; the order says which.", "- Second person checks every order over $5,000 before it is wrapped.")] },
      { t: "Installation guides", folder: true, kids: [
        { t: "Installing boltless shelving", by: "jonah", v: [P("Two people, a mallet and a level.", "", "Full guide: the PDF filed under this page. In short: lay the end frames, slot the lower beams, stand the frame and level it, add beams bottom to top, drop in the shelves. Torque for end frame bolts is 40 Nm (two spares in the pack).")], kids: [{ t: "Boltless shelving installation guide (PDF)", file: "boltless-shelving-install-guide.pdf", by: "jonah" }] },
        { t: "Installing pallet racking", by: "jonah", v: [P("Never erect racking above 2 m by climbing the frames. Use a platform or tower and two people for every beam lift.", "", "The checklist to work down is filed under this page. Photograph each upright's base plate before fitting: that is the evidence for a damage claim ([[handbook:Bent upright at the base plate]]).")], kids: [{ t: "Pallet racking installation checklist (PDF)", file: "pallet-racking-install-checklist.pdf", by: "jonah" }] },
        { t: "Installing gondola shelving", by: "jonah", v: [P("Free-standing on levellers; anchor the end bays in public areas. Leave a 1.2 m customer aisle. Layout rules: [[<catalogue>:Gondola: layout rules]].")] },
        { t: "Installing beam seating", by: "jonah", v: [P("The beam stands on its own legs, so the wall does not matter. Check the floor level under the old seating, fit the beam, then the seat pads. Two people fit a six-seat beam in about 90 minutes. Evening installs are available for clinics that cannot close.")] },
      ] },
      { t: "Warehouse safety policy", by: "jonah", fav: ["jonah"], age: 100, v: [
        [P("What we do to keep people safe in the warehouse.", "", "- Lift anything over 20 kg with two people or a trolley.", "- Only licensed operators drive forklifts.", "- Walk only in marked aisles."), "Reviewed last autumn"],
        [P("What we do to keep people safe in the warehouse and on customer sites.", "", "- Lift anything over 20 kg with two people or a trolley.", "- Only licensed operators drive forklifts; walk only in marked aisles.", "- Racking above 2 m is assembled from a platform or tower.", "- On a customer site, stop work and call the operations lead if an upright, beam or base plate is bent.", "- Every injury and near miss goes on the incident form within 24 hours ([[Incident reporting]])."), "Reviewed this autumn"],
      ], kids: [{ t: "Health and safety policy (Word)", file: "health-and-safety-policy.docx", by: "jonah" }] },
      { t: "Incident reporting", by: "jonah", v: [P("Anything that hurt somebody, nearly did, or damaged a customer's goods.", "", "1. Make it safe.", "2. Tell Jonah Pell straight away if anyone is injured or a customer is waiting.", "3. Fill in the incident form the same day: what, where, who, photos.", "4. Review at the weekly ops meeting ([[<meetings>:Ops weekly: delivery slots and the Eastfield order]]).")] },
      { t: "Van checklist", by: "jonah", v: [P("Before every run.", "", "- [ ] Tyres and lights", "- [ ] Load straps and corner guards", "- [ ] First aid kit and fire extinguisher", "- [ ] Hand pallet truck and tail-lift working", "- [ ] Spare fixing packs and a small parts box", "- [ ] Customer manifest signed")] },
      { t: "Supplier list", by: "jonah", age: 50, v: [P("Who makes what for us.", "", "| Supplier | What | Lead time | Contact |", "| --- | --- | --- | --- |", "| Harlan Steelworks | LR-90 uprights and beams | 10 days | orders at the supplier |", "| Tarn Polymers | Cold room polymer shelves | 3 weeks | account desk |", "| Quillon Textiles | Vinyl for beam seat pads | 2 weeks | sales line |", "| Northgate Freight | Pallet carrier | next day | dispatch desk |")] },
      { t: "Stock counts and reorder points", by: "jonah", v: [P("A count each Friday afternoon, the spreadsheet in [[<files>:Weekly stock levels (spreadsheet)]]. Reorder when on-hand drops below the reorder point; the tool chests in red are the usual miss (3-week lead).")] },
    ],
  },
  {
    key: "support", name: "Customer support", type: "team", visibility: "org", owner: "ruth", rights: { tamsin: "manage", jonah: "edit" }, icon: "bookmark", hue: "rose", age: 65,
    pages: [
      { t: "Support macros and canned replies", by: "ruth", fav: ["tamsin", "ruth"], v: [P(
        "Ready-made replies for Culpeo. Edit them to fit the customer; never send them unchanged.", "",
        "## Order status", "", "\"I checked [order]: it left the depot this morning and the driver will text you an hour before arrival. Tracking is on the order page.\"", "",
        "## Damaged on delivery", "", "\"I am sorry about that. Replacement parts ship the next working day at our cost (the same day if you tell us before 12:00 and your crew is waiting). Please send a photo of the base plate and the whole frame, and keep the damaged part until the new one arrives; we arrange the collection.\"", "",
        "## Late delivery", "", "\"I am sorry it is late. Your new delivery date is [date], confirmed with the driver. If it slips again I will call you myself.\"", "",
        "## Double charge", "", "\"I will check the payment processor now. Could you send your bank statement line so I can match the two payments? If both have settled, I will refund the duplicate within two working days and send you the reference.\"", "",
        "## Returns", "", "\"Unused items in their original packaging can come back within 30 days, with a 15% restocking fee. Cut-to-size and made-to-order items cannot be returned.\"", "",
        "## Freight to Canada", "", "\"Yes, we deliver to every province with no minimum order. Freight is quoted per order: send me the items and the postcode.\"")] },
      { t: "Escalation guide", by: "ruth", v: [P("Who to bring in.", "", "- A customer threatens to cancel: Ruth Calder, at once.", "- Damage with installers on site: Jonah Pell authorises the same-day replacement.", "- A credit above $500, or standing time above it: Jonah Pell.", "- Discount above the band: Tamsin Reed.", "- A refund on a partner-referred account (Norvik Retail, via Ostrel Freight): tell finance the same day, because it changes the partner's share.")] },
      { t: "Answering a damage report", by: "ruth", v: [P("A report of damage is never answered with \"we are checking\".", "", "1. Reply within two working hours (8:00 to 18:00, Monday to Friday).", "2. Ask for the photo: the base plate and the whole frame for racking.", "3. Tell the customer what ships and when. Same day if before 12:00 with a crew waiting.", "4. Tell Jonah. Log the damage, replacement and any credit on the company in Fennec.", "5. Offer the standing-time credit if our damage idled their crew (up to $500).", "", "Reference: [[handbook:Returns, damaged deliveries and billing errors]]; the image of a bent upright is [[handbook:Bent upright at the base plate]].")] },
      { t: "Tone of voice", by: "ruth", age: 40, v: [P("Warm, brief, specific. See [[<onboarding>:How we talk to customers]].")] },
      { t: "Writing knowledge for the agent", by: "ruth", v: [P("Culpeo answers from the knowledge sources the team publishes. Write one fact per paragraph, in the customer's words, and never publish a draft that quotes a price list that has changed. The agent hands off to a person when a customer asks for one or when the knowledge does not cover the question.")] },
      { t: "Support numbers we watch", by: "tamsin", v: [P("- **First reply:** under two working hours, median well under one.", "- **Waiting over an hour:** keep the count at zero on weekdays.", "- **Unassigned:** nothing unassigned at the end of the day.", "- **Resolved per person:** a spread, not a hero.", "", "These are the Overview and People screens in Culpeo.")] },
    ],
  },
  {
    key: "leadership", name: "Leadership", type: "team", visibility: "private", owner: "tamsin", rights: { jonah: "edit" }, icon: "building", hue: "bronze", age: 55,
    pages: [
      { t: "Board update: November", by: "tamsin", fav: ["tamsin"], v: [P("Private to the leadership group.", "", "## Where we are", "", "- Revenue ahead of plan on the Brennow annual contract and the Norvik roll-out.", "- Pipeline: Quillbrook two-site cold rooms ($32k), Orrinfield workshop ($45k), Velmora second warehouse ($18k), Harnwick venue seating ($15k), Tessaly waiting room ($25k).", "- Service: a late order and a damaged delivery this week show our response is the weak point, not the product.", "", "## Asks", "", "- Approve a second van driver for the autumn peak.")] },
      { t: "Pricing review: draft", by: "tamsin", v: [P("Draft, not for circulation.", "", "- Steel up 4% at Harlan; absorb two quarters, then pass on 2%.", "- Polymer cold room shelves: hold price to Quillbrook for the two-site job.", "- Standing-time credit: raise the $500 cap? Jonah to cost it.")] },
      { t: "Plan for next year: draft", by: "tamsin", age: 30, v: [P("Three bets: cold rooms, venue seating, and an annual supply contract for every account over $30,000 a year. Hire an install lead in the spring.")] },
      { t: "Partner programme: Ostrel Freight", by: "jonah", v: [P("Ostrel earns a 5% share of what a referred account pays (Norvik Retail). Any refund or credit on a referred account changes the payout, so finance hears about each one. Review the share at year end.")] },
    ],
  },
  {
    key: "meetings", name: "Meetings", type: "team", visibility: "org", owner: "tamsin", rights: { ruth: "edit", jonah: "edit" }, icon: "project", hue: "azure", age: 40,
    pages: [
      { t: "Weekly sales", folder: true, kids: [
        { t: "Sales weekly: Quillbrook proposal and Harnwick quote", by: "tamsin", age: 6, v: [P("**Present:** Tamsin Reed, Ruth Calder, Jonah Pell.", "", "## Decisions", "", "- Quillbrook two-site proposal goes out before Friday's procurement review, install the larger site first.", "- Harnwick quote holds 30 days; Ruth sends the one-page summary.", "", "## Actions", "", "- Ruth: send Priya the final proposal.", "- Tamsin: approve the Harnwick discount band.", "- Jonah: check that the first Quillbrook delivery fits the Monday van.")] },
        { t: "Sales weekly: Velmora NDA and the Orrinfield agreement", by: "ruth", age: 13, v: [P("**Present:** Tamsin Reed, Ruth Calder.", "", "- Velmora's legal will not release warehouse plans until the NDA is back. Ruth chases Thursday.", "- Orrinfield supply agreement is in draft in Corsac; Grace expects it this week.", "- Aisha Bello at Ravelin Freight wants a depot survey: booked Wednesday.")] },
        { t: "Sales weekly: pipeline review", by: "tamsin", age: 20, v: [P("**Present:** all three.", "", "Five open deals, about $135,000 in the pipeline. Biggest risk is a bad first delivery to a new account. Agreed to review every first delivery on the Friday before.")] },
      ] },
      { t: "Weekly ops", folder: true, kids: [
        { t: "Ops weekly: delivery slots and the Eastfield order", by: "jonah", age: 5, v: [P("**Present:** Jonah Pell, Ruth Calder.", "", "- Quillbrook order LS-2041 slipped: the van was reallocated. Jonah to call Priya, new firm date today.", "- Brennow's finishing hall racking: two uprights bent at the base plate in transit. Replacements out the next working day.", "- Reorder tool chests in red: three weeks.", "", "## Decision", "", "Any damage report from Brennow is urgent; Ruth rings Hana the same hour.")] },
        { t: "Ops weekly: van capacity and the autumn peak", by: "jonah", age: 12, v: [P("Two vans cannot cover the Monday and Thursday peaks. Options: a second driver, or move Thursday deliveries to Friday for customers who allow it (Ostrel Freight's dock is closed on Thursdays anyway).")] },
        { t: "Ops weekly: safety review", by: "jonah", age: 26, v: [P("One near miss in the yard, a pallet jack and a pedestrian. Added a marked pedestrian route; reviewed in [[<ops>:Warehouse safety policy]].")] },
      ] },
      { t: "Customer reviews", folder: true, kids: [
        { t: "Brennow Textiles: 30-day check-in", by: "ruth", age: 30, v: [P("Hana is happy with the racking; wants installation timings written down. Renewal talks start in March.", "", "Action: put our damage response in writing for the renewal.")] },
        { t: "Quillbrook Foods: cold room kickoff", by: "ruth", age: 17, v: [P("Priya runs facilities and takes the proposal to procurement. Both cold rooms run at minus twenty, so install in stages. First order LS-2041 is one bay at Eastfield.")] },
      ] },
      { t: "Company all-hands notes", by: "tamsin", age: 22, v: [P("What we covered: the pipeline, the autumn peak, and the two things customers praise most: answering fast and owning mistakes. Next: a damaged-delivery drill with the install crews.")] },
    ],
  },
  {
    key: "files", name: "Files and downloads", type: "team", visibility: "org", owner: "tamsin", rights: { ruth: "edit", jonah: "edit" }, icon: "folder", hue: "jade", age: 50,
    pages: [
      { t: "Price lists", folder: true, kids: [
        { t: "Larkmoor price list: autumn (spreadsheet)", file: "larkmoor-price-list-autumn.xlsx", by: "tamsin" },
        { t: "Larkmoor price list: autumn (CSV)", file: "larkmoor-price-list-autumn.csv", by: "tamsin" },
      ] },
      { t: "Spec sheets and guides", folder: true, kids: [
        { t: "Gondola shelving specification", file: "gondola-shelving-spec-sheet.pdf", by: "ruth" },
        { t: "Cold room shelving proposal summary (slides)", file: "quillbrook-proposal-summary.pptx", by: "ruth" },
      ] },
      { t: "Photos and plans", folder: true, kids: [
        { t: "Showroom: gondola display", file: "showroom-gondola-display.png", by: "ruth" },
        { t: "Beam seating: vinyl colours", file: "beam-seating-vinyl-colours.png", by: "ruth" },
        { t: "Cold room polymer shelving detail", file: "cold-room-shelf-detail.jpg", by: "tamsin" },
        { t: "Showroom floor plan", file: "showroom-floor-plan.svg", by: "tamsin" },
      ] },
      { t: "Forms and templates", folder: true, kids: [
        { t: "Supply agreement (template)", file: "supply-agreement-template.docx", by: "tamsin" },
      ] },
      { t: "Operations sheets", folder: true, kids: [
        { t: "Weekly stock levels (spreadsheet)", file: "stock-levels-weekly.xlsx", by: "jonah" },
        { t: "This week's delivery run sheet", file: "delivery-run-sheet.csv", by: "jonah" },
        { t: "Site survey notes: Ravelin Freight depot", file: "site-survey-notes.txt", by: "ruth" },
      ] },
      { t: "Meeting notes template", by: "tamsin", tpl: "organisation", v: [P("**Present:**", "", "**Purpose:**", "", "## Decisions", "", "- ", "", "## Actions", "", "- Owner: action, by when")] },
      { t: "SOP template", by: "jonah", tpl: "organisation", v: [P("**What this procedure is for:**", "", "**Who does it:**", "", "## Steps", "", "1. ", "", "## When it goes wrong", "", "Whom to tell, and what to write down.")] },
    ],
  },
  {
    key: "orrinfield-motors", name: "Orrinfield Motors", type: "clients", visibility: "org", owner: "tamsin", rights: { ruth: "manage" }, icon: "building", hue: "bronze", age: 34,
    pages: [
      { t: "Orrinfield Motors: account notes", by: "ruth", fav: ["ruth"], v: [P("**Account:** workshop fit-out, about $45,000, in negotiation. The supply agreement is in draft in Corsac.", "", "**People:** Grace Oduya runs operations and signs for Orrinfield; the workshop manager decides the layout.", "", "- Tool chests: 9-drawer, black (10 days) preferred over red (3 weeks); six more added to the order ([[<catalogue>:Workshop: tool chests and benches]]).", "- Payment: standard 50/50, they asked about 30/70 (over $40,000 it is allowed if completion is signed within a week).", "- The bay layout moved from the north wall to the east wall; the drawing was redone.")] },
      { t: "Workshop fit-out: bay layout notes", by: "ruth", age: 12, v: [P("East wall: four tool chests, two benches. North wall: boltless shelving, two 1,250 mm bays and one 900 mm. Customer aisle 1.2 m.", "", "Open: whether the hoist track needs a clear zone (ask the workshop manager).")] },
    ],
  },
  {
    key: "tessaly-clinics", name: "Tessaly Clinics", type: "clients", visibility: "org", owner: "tamsin", rights: { ruth: "manage" }, icon: "building", hue: "azure", age: 20,
    pages: [
      { t: "Tessaly Clinics: account notes", by: "ruth", v: [P("**Account:** waiting room refit across two clinics, about $25,000. Qualified; quote in preparation.", "", "**People:** Theo Marsh, practice manager, asked for vinyl colour samples before choosing.", "", "- Seating is vinyl, never fabric: it must wipe clean ([[<catalogue>:Beam seating: vinyl colours]]).", "- Evening install is possible; clinics cannot close in daytime.")] },
      { t: "Waiting room refit: seating options", by: "ruth", age: 8, v: [P("Three options: 6-seat beam in slate blue, 3-seat beam in forest, or a mixed run. Samples posted this week. A six-seat beam installs in about 90 minutes, two people.")] },
    ],
  },
  {
    key: "harnwick-events", name: "Harnwick Events", type: "clients", visibility: "org", owner: "tamsin", rights: { ruth: "manage" }, icon: "building", hue: "rose", age: 12,
    pages: [
      { t: "Harnwick Events: account notes", by: "ruth", v: [P("**Account:** venue seating, about $15,000, in proposal. Lucas Brandt wants 40 stackable chairs now and 20 later at the same price.", "", "- The quote holds 30 days; the council signs off the budget inside that window.", "- Hall hosts a wedding; first chairs must land well before the date.", "- Second venue: a 12 by 9 metre room, around 120 seats, floor plan requested.")] },
    ],
  },
];

/** Pages to add to spaces that already exist (the Handbook, a client space, Tamsin's own space), by their space's name. */
const ADDED: Array<{ space: string; node: WikiPage }> = [
  { space: "Handbook", node: { t: "Company values", by: "tamsin", v: [P("Four things we do, and what each looks like on a Tuesday.", "", "1. **Answer fast.** Two working hours, always.", "2. **Own it.** A mistake is fixed first, explained second.", "3. **Write it down.** In Library, not in someone's head.", "4. **Leave it tidy.** Install sites and shared documents both.")] } },
  { space: "Handbook", node: { t: "Holidays and leave", by: "tamsin", v: [P("Twenty-five days a year plus public holidays. Book through your manager; cover for deliveries and the support inbox is agreed first.", "", "At peak (the autumn weeks before the holiday break) leave needs two weeks' notice.")] } },
  { space: "Handbook", node: { t: "Code of conduct", by: "tamsin", age: 80, v: [P("Treat customers, suppliers and each other as you would like to be treated. Raise a concern with your manager or with Tamsin Reed; nothing you raise in good faith is held against you.")] } },
  { space: "Quillbrook Foods", node: { t: "Eastfield site notes", by: "ruth", age: 14, v: [P("**Eastfield cold room:** minus twenty, one bay emptied for LS-2041. Dock open 7:00 to 16:00. Stock goes into a hired trailer while the bay is out.", "", "Contact for the dock: Priya Nand. Polymer shelving was chosen for the defrost cycle ([[company:Polymer shelving for cold rooms]]).")] } },
  { space: "Brennow Textiles", node: { t: "Finishing hall install plan", by: "jonah", age: 20, v: [P("Four runs of LR-90 racking, heavy-duty base plates on the forklift aisle, column guards on every end upright. Deliveries to the main mill's loading bay 7:00 to 15:00 only. Their crew fits it and is paid by the hour, so a damaged upright idles a crew: replacements ship same day when reported before 12:00 ([[handbook:Returns, damaged deliveries and billing errors]]).")] } },
];

/** What each person keeps for themselves: a private space of their own. */
const PRIVATE: Array<{ who: "ruth" | "jonah"; name: string; icon: string; hue: string; pages: WikiPage[] }> = [
  { who: "ruth", name: "Ruth's account notes", icon: "person", hue: "rose", pages: [
    { t: "Check-in calls to make", v: [P("- Hana Sato (Brennow): ring the hour any damage report lands.", "- Priya Nand (Quillbrook): firm Monday date for LS-2041.", "- Nina Hale (Velmora): NDA back by Friday?", "- Grace Oduya (Orrinfield): supply agreement.")] },
    { t: "Customer moods", v: [P("Hana: patient but counts the hours. Priya: precise, will cancel before chasing twice. Maja: reads her bank statement line by line. Lucas: relaxed, deadline-driven.")] },
  ] },
  { who: "jonah", name: "Jonah's ops notebook", icon: "person", hue: "green", pages: [
    { t: "Vans this week", v: [P("Van 1: Monday Brennow, Tuesday Harnwick. Van 2: Wednesday Norvik, Thursday Quillbrook, Friday Ostrel. Spare driver on call for the Monday peak.")] },
    { t: "Replacement parts to chase", v: [P("- Two LR-90 uprights for Brennow, next working day.", "- Heavy-duty base plates, Velmora: confirm quantity with Nina.", "- Red tool chests: reorder, three-week lead.")] },
  ] },
];

/** Threads on pages, by `space: page title`: who started it, what they said, the answers, and whether it is settled. Comments are about the page, not a passage. */
const THREADS: Array<{ page: string; by: Who; body: string; replies?: Array<[Who, string]>; resolved?: boolean; days: number }> = [
  { page: "Pricing and discounts", by: "ruth", body: "Customers keep asking whether the 5% band applies to an order that includes installation. I read it as yes, on the whole quote. Is that right?", replies: [["tamsin", "Yes: the band is on the whole quote, installation included. I will add a line."], ["ruth", "Thanks, I will tell Tobias."]], resolved: true, days: 18 },
  { page: "Returns, damaged deliveries and billing errors", by: "jonah", body: "The same-day replacement rule needs a name against it. I suggest the operations lead authorises it, so a support person is not left guessing.", replies: [["tamsin", "Agreed. Put it in the escalation guide first, then we edit the policy."]], days: 9 },
  { page: "Delivery and dispatch SOP", by: "tamsin", body: "Can we add the Saturday slot fee here? Customers are asking and the macro already mentions it.", replies: [["jonah", "Yes, I will add it after the ops meeting; it is a small fee shown on the quote."]], days: 7 },
  { page: "Warehouse safety policy", by: "ruth", body: "Do install crews on customer sites carry the incident form too, or is it only the warehouse?", replies: [["jonah", "Both. I will add that line this week."]], resolved: true, days: 14 },
  { page: "Price list: autumn", by: "jonah", body: "The heavy-duty base plate is $18 here and $17 on the Velmora quote. Which is right?", replies: [["tamsin", "$18 is the book price. Velmora's quote had a typo; Ruth is correcting it."]], resolved: true, days: 10 },
  { page: "Support macros and canned replies", by: "tamsin", body: "The damage macro is good. Please add the standing-time credit sentence: customers rarely ask for it themselves.", replies: [["ruth", "Adding it today, with the $500 cap."]], days: 6 },
  { page: "Boltless shelving: sizes and ratings", by: "ruth", body: "A customer asked about a garage wall. Can we say outright that no wall fixing is needed for the rating?", replies: [["jonah", "Yes, and add that we include the anti-tilt bracket for tall units."]], resolved: true, days: 22 },
  { page: "Beam seating: vinyl colours", by: "tamsin", body: "Theo Marsh at Tessaly will ask for the sample set. Is the free sample offer in the price book?", replies: [["ruth", "It is the BSEAT-SAMPLE line at $0. I posted a set on Monday."]], days: 4 },
  { page: "Ops weekly: delivery slots and the Eastfield order", by: "ruth", body: "Priya still has no new date for LS-2041. Who is ringing her?", replies: [["jonah", "I am, this morning. I will post the date here."]], days: 3 },
  { page: "Board update: November", by: "jonah", body: "The second driver ask should show the cost of standing time we have credited this quarter. I can pull the figure.", replies: [], days: 5 },
  { page: "Quillbrook Foods: account notes", by: "ruth", body: "Added the Eastfield site notes beside this page. The trailer cost is theirs, but I would mention it to procurement on Friday.", replies: [["tamsin", "Good thought. I will raise it."]], days: 2 },
  { page: "Brennow Textiles: account notes", by: "tamsin", body: "Hana's renewal is in March. Can we put our damage response in writing before then, as the suggestion on this page says?", replies: [["ruth", "Yes. I will draft it after the Brennow check-in."]], days: 8 },
];

/** Changes a colleague suggested on a page they cannot edit, waiting for a manager to accept or turn down. */
const SUGGEST: Array<{ by: "ruth" | "jonah"; space: string; page: string; after: string; add: string; note: string }> = [
  { by: "jonah", space: "Sales playbook", page: "How to build a quote", after: "4. Add freight: free over $5,000 in the continental US, quoted otherwise.", add: "   For heavy racking, check the dock can take a lorry before quoting free freight.", note: "Two drops this quarter had no lorry access; the freight was lost." },
  { by: "jonah", space: "Product catalogue", page: "Boltless shelving: sizes and ratings", after: "| 600 mm | 4 | Narrow gaps, kitchens |", add: "| 450 mm | 3 | Under stairs (special order, 3 weeks) |", note: "We have sold three of these to customers; it is not in the catalogue." },
  { by: "ruth", space: "Operations", page: "Delivery and dispatch SOP", after: "2. Load the van in reverse order of drops; pallets last on, first off.", add: "   Hold back any order for a customer who has an open damage report until the replacement is on the same van.", note: "Brennow got a second delivery before the first problem was answered." },
  { by: "ruth", space: "Operations", page: "Warehouse safety policy", after: "- Only licensed operators drive forklifts; walk only in marked aisles.", add: "- Visitors and installers on our site wear hi-vis in the yard.", note: "From the near miss in the yard review." },
  { by: "jonah", space: "Sales playbook", page: "Objection handling", after: "**\"Your guarantee?\"** Five years on frame and drawer slides, one year on the finish.", add: "\n**\"Can you hold the price?\"** Yes, for the 30 days of the quote; beyond that we re-price from the current book.", note: "Anders Holt and Lucas Brandt both asked this week." },
];

/** What each person opened lately (recents), newest first: [page, hours ago]. */
const VISITS: Record<Who, Array<[string, number]>> = {
  tamsin: [["Welcome to Larkmoor", 30], ["Price list: autumn", 5], ["Pricing and discounts", 26], ["Board update: November", 3], ["Delivery and dispatch SOP", 50], ["Sales weekly: Quillbrook proposal and Harnwick quote", 70], ["Support macros and canned replies", 100], ["Quillbrook Foods: account notes", 8]],
  ruth: [["Support macros and canned replies", 2], ["How to build a quote", 20], ["Quillbrook Foods: account notes", 6], ["Escalation guide", 40], ["Boltless shelving: sizes and ratings", 60], ["Ops weekly: delivery slots and the Eastfield order", 4]],
  jonah: [["Delivery and dispatch SOP", 3], ["Warehouse safety policy", 20], ["Installing pallet racking", 28], ["Brennow Textiles: account notes", 5], ["LR-90: parts and accessories", 70], ["Returns, damaged deliveries and billing errors", 9]],
};
const WATCH: Record<Who, string[]> = {
  tamsin: ["Pricing and discounts", "Warehouse safety policy", "Price list: autumn"],
  ruth: ["Returns, damaged deliveries and billing errors", "Support macros and canned replies", "Quillbrook Foods: account notes"],
  jonah: ["Delivery and dispatch SOP", "Returns, damaged deliveries and billing errors", "Brennow Textiles: account notes"],
};
const FAV_HANDBOOK: Record<Who, string[]> = {
  tamsin: ["Pricing and discounts", "NDAs and contracts"],
  ruth: ["Customer onboarding checklist", "Returns, damaged deliveries and billing errors"],
  jonah: ["Returns, damaged deliveries and billing errors", "LR-90 pallet racking specification"],
};
const PINNED: Record<Who, string[]> = { tamsin: ["Handbook", "Sales playbook", "Product catalogue", "Meetings"], ruth: ["Customer support", "Quillbrook Foods", "Brennow Textiles"], jonah: ["Operations", "Handbook", "Files and downloads"] };

const RUTH = { email: "ruth@example.com", name: "Ruth Calder" };
const DAY_MS = 24 * 60 * 60 * 1000;

/** A deterministic number from a string, so a page's age and hour never change between runs. */
function spread(seed: string, modulo: number): number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Math.abs(h) % modulo;
}

async function seedWiki(me: Me): Promise<void> {
  const db = getDb();
  const org = me.organisationId;
  const make = async (identity: { email: string; name: string }) => {
    const found = await findOrCreateSsoUser(db, { ...identity, orgId: org });
    if ("refuse" in found) throw new Error(`${identity.name} could not be made`);
    return { id: found.id, name: found.name };
  };
  const people: Record<Who, { id: string; name: string }> = { tamsin: { id: me.id, name: VISITOR }, ruth: await make(RUTH), jonah: await make(COLLEAGUE) };
  const viewer: Record<Who, Viewer> = {
    tamsin: { id: me.id, organisationId: org, role: me.role },
    ruth: { id: people.ruth.id, organisationId: org, role: "member" },
    jonah: { id: people.jonah.id, organisationId: org, role: "member" },
  };
  const actor = (who: Who) => ({ id: viewer[who].id, kind: "person" as const });

  // ---- spaces
  const findSpace = async (name: string) =>
    (await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.kind, "shared"), eq(spaces.name, name))).limit(1))[0];
  const slugs: Record<string, string> = {};
  for (const [name, key] of [["Handbook", "handbook"], ["Company", "company"]] as const) {
    const found = await findSpace(name);
    if (found) slugs[key] = found.slug;
  }
  const all: WikiSpace[] = [
    ...WIKI,
    ...PRIVATE.map((p): WikiSpace => ({ key: `private-${p.who}`, name: p.name, type: "team", visibility: "private", owner: p.who, rights: {}, icon: p.icon, hue: p.hue, age: 30, pages: p.pages.map((n) => ({ ...n, by: p.who })) })),
  ];
  const spaceOf = new Map<string, { id: string; slug: string; age: number }>();
  let anyNew = false;
  for (const s of all) {
    let sp = await findSpace(s.name);
    let age = s.age;
    if (!sp) {
      sp = await createSpace(db, viewer[s.owner], { name: s.name, type: s.type, visibility: s.visibility }, { channel: "import" });
      anyNew = true;
      for (const [who, right] of Object.entries(s.rights) as Array<[Who, Right]>) {
        if (who !== s.owner) await setMemberRight(db, viewer[s.owner], sp.id, people[who].id, right);
      }
      await setSpaceLook(db, viewer[s.owner], sp.id, { icon: s.icon, hue: s.hue });
      await db.update(spaces).set({ createdAt: new Date(Date.now() - s.age * DAY_MS) }).where(eq(spaces.id, sp.id)).catch((err) => failed(`the date of ${s.name}: ${reason(err)}`));
    }
    slugs[s.key] = sp.slug;
    spaceOf.set(s.name, { id: sp.id, slug: sp.slug, age });
  }
  // Existing spaces the extra pages go to, and Tamsin's own.
  for (const name of new Set(ADDED.map((a) => a.space))) {
    const found = await findSpace(name);
    if (found) spaceOf.set(name, { id: found.id, slug: found.slug, age: 60 });
  }
  const [personal] = await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.kind, "personal"), eq(spaces.ownerId, me.id))).limit(1);
  if (personal) spaceOf.set("@me", { id: personal.id, slug: personal.slug, age: 20 });

  // `[[space-key:Title]]` and `<space-key>` stand for a space's real slug.
  const keys = [...Object.keys(slugs)].sort((a, b) => b.length - a.length);
  const words = (text: string) =>
    text.replace(/<([a-z][a-z-]*)>/g, (whole, key: string) => slugs[key] ?? whole).replace(new RegExp(`\\[\\[(${keys.join("|")}):`, "g"), (_m, key: string) => `[[${slugs[key]}:`);

  // ---- pages: first every one (so links find their page), then every text
  type Made = { id: string; node: WikiPage; by: Who; spaceName: string; spaceId: string; created: boolean; age: number };
  const made: Made[] = [];
  const place = async (spaceName: string, nodes: WikiPage[], parentId: string | null, defaultBy: Who) => {
    const sp = spaceOf.get(spaceName);
    if (!sp) return;
    for (const node of nodes) {
      const by = node.by ?? defaultBy;
      const where = and(eq(pages.organisationId, org), eq(pages.spaceId, sp.id), eq(pages.title, node.t), parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId), isNull(pages.trashedAt));
      let id = (await db.select({ id: pages.id }).from(pages).where(where).limit(1))[0]?.id;
      const created = !id;
      if (!id) {
        if (node.file) {
          const bytes = readFileSync(join(process.cwd(), "scripts", "demo-files", node.file));
          const up = await uploadFilePage({ actor: { ...viewer[by], kind: "person" }, spaceId: sp.id, parentId, fileName: node.file, title: node.t, body: (async function* () { yield bytes; })() });
          if (!up.ok) throw new Error(`${node.t}: ${up.reason} (${up.message})`);
          id = up.pageId;
        } else {
          id = (await createPage(db, viewer[by], { spaceId: sp.id, parentId, title: node.t, folder: node.folder })).id;
        }
        anyNew = true;
      }
      made.push({ id, node, by, spaceName, spaceId: sp.id, created, age: node.age ?? Math.max(2, sp.age - spread(node.t, Math.max(2, Math.floor(sp.age / 2)))) });
      if (node.kids) await place(spaceName, node.kids, id, by);
    }
  };
  for (const s of all) await place(s.name, s.pages, null, s.owner);
  // A colleague who writes in a client space or the Handbook (made before them) is given the right to edit it first.
  for (const a of ADDED) {
    const by = a.node.by ?? "tamsin";
    const sp = spaceOf.get(a.space);
    if (sp && by !== "tamsin" && !(await db.select({ u: spaceMembers.userId }).from(spaceMembers).where(and(eq(spaceMembers.spaceId, sp.id), eq(spaceMembers.userId, viewer[by].id))).limit(1)).length) {
      await setMemberRight(db, viewer.tamsin, sp.id, viewer[by].id, "edit");
    }
    await place(a.space, [a.node], null, "tamsin");
  }
  await place("@me", [
    { t: "Q4 priorities", v: [P("1. Land the Quillbrook two-site proposal.", "2. Get Velmora's NDA back and the plans in.", "3. Fix our first-delivery process so a late or damaged first order never reaches a new account.", "4. Decide the second driver.")] },
    { t: "Reading list", v: [P("- Fire officer guidance on aisle widths in shops.", "- A supplier's note on polymer shelf load ratings at minus twenty.")] },
  ], null, "tamsin");

  for (const m of made) {
    if (!m.node.v) continue;
    const [{ n: have }] = await db.select({ n: count() }).from(versions).where(eq(versions.pageId, m.id));
    for (let i = Math.max(0, (have ?? 1) - 1); i < m.node.v.length; i += 1) {
      const entry = m.node.v[i]!;
      const [text, name] = typeof entry === "string" ? [entry, null] : entry;
      const [latest] = await db.select({ n: versions.number }).from(versions).where(eq(versions.pageId, m.id)).orderBy(desc(versions.number)).limit(1);
      const result = await writePage({
        actor: actor(m.by), organisationId: org, pageId: m.id, baseVersion: latest?.n ?? 1, markdown: words(text), channel: "import",
        idempotencyKey: `demo-wiki-${m.id}-${i}`, note: i === 0 ? "Larkmoor demo data" : name ? `Edition: ${name}` : "Updated",
      });
      if (!result.ok) throw new Error(`${m.node.t}: ${result.reason} (${result.message})`);
      if (name && result.outcome !== "unchanged") await db.update(versions).set({ name }).where(and(eq(versions.pageId, m.id), eq(versions.number, result.version), isNull(versions.name)));
      anyNew = true;
    }
    if (m.node.tpl) await setTemplateScope(db, viewer.tamsin, m.id, m.node.tpl);
  }
  console.log(`  + wiki: ${made.length} pages in ${all.length} new or existing spaces`);

  // A title two pages share (a catalogue page and its picture) means the text, on every run.
  const pageNamed = async (title: string) => (await db.select({ id: pages.id, spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.title, title), isNull(pages.trashedAt))).orderBy(pages.kind, pages.createdAt).limit(1))[0];

  // ---- favourites, recents, pins and watches: each person's own corner
  const now = Date.now();
  const favourite = async (who: Who, title: string, k: number) => {
    const page = await pageNamed(title);
    if (page) await db.insert(favourites).values({ organisationId: org, userId: viewer[who].id, pageId: page.id, createdAt: new Date(now - (3 + spread(`${who}${title}`, 40) + k) * DAY_MS) }).onConflictDoNothing();
  };
  for (const m of made) for (const [k, who] of (m.node.fav ?? []).entries()) await favourite(who, m.node.t, k);
  for (const who of Object.keys(FAV_HANDBOOK) as Who[]) for (const [k, title] of FAV_HANDBOOK[who].entries()) await favourite(who, title, k);
  for (const who of Object.keys(VISITS) as Who[]) {
    for (const [title, hoursAgo] of VISITS[who]) {
      const page = await pageNamed(title);
      if (!page) continue;
      const [latest] = await db.select({ n: versions.number }).from(versions).where(eq(versions.pageId, page.id)).orderBy(desc(versions.number)).limit(1);
      await db.insert(pageVisits).values({ organisationId: org, userId: viewer[who].id, pageId: page.id, visitedAt: new Date(now - hoursAgo * 3_600_000), seenVersion: latest?.n ?? 1 }).onConflictDoNothing();
    }
  }
  for (const who of Object.keys(PINNED) as Who[]) {
    for (const name of PINNED[who]) {
      const sp = await findSpace(name);
      if (sp) await pinSpace(db, viewer[who], sp.id, true);
    }
  }
  if (anyNew) {
    for (const who of Object.keys(WATCH) as Who[]) {
      for (const title of WATCH[who]) {
        const page = await pageNamed(title);
        if (page) await setPageWatch(db, viewer[who], page.id, "page").catch((err) => failed(`${people[who].name}'s watch on ${title}: ${reason(err)}`));
      }
    }
  }

  // ---- threads: comments and their answers
  const backdate: Array<{ commentId: string; threadId: string; days: number }> = [];
  for (const [i, t] of THREADS.entries()) {
    const page = await pageNamed(t.page);
    if (!page) continue;
    const first = await addComment({ actor: actor(t.by), organisationId: org, pageId: page.id, body: t.body, anchor: { kind: "page" }, idempotencyKey: `demo-wiki-thread-${i}` });
    // Its key is used: the thread is there, on the page its title led to on an earlier run.
    if (!first.ok && first.reason === "idempotency-key-reused") continue;
    if (!first.ok) { failed(`thread on ${t.page}: ${first.reason}`); continue; }
    if (first.replayed) continue;
    backdate.push({ commentId: first.commentId, threadId: first.threadId, days: t.days });
    for (const [j, [who, body]] of (t.replies ?? []).entries()) {
      const r = await reply({ actor: actor(who), organisationId: org, threadId: first.threadId, body, idempotencyKey: `demo-wiki-thread-${i}-r${j}` });
      if (r.ok) backdate.push({ commentId: r.commentId, threadId: first.threadId, days: Math.max(0, t.days - 1 - j * 0.3) });
      else failed(`reply on ${t.page}: ${r.reason}`);
    }
    if (t.resolved) await setResolved({ actor: actor(t.replies?.[t.replies.length - 1]?.[0] ?? t.by), organisationId: org, threadId: first.threadId, resolved: true });
  }

  // ---- suggestions from colleagues' agents, waiting for review
  const as = (who: Who) => ({ user: { id: viewer[who].id, organisationId: org, role: viewer[who].role, kind: "person" as const, name: people[who].name }, keyRef: "demo_seed", sessionId: `mcs_${randomUUID().replace(/-/g, "").slice(0, 16)}` });
  const tool = async (ctx: ReturnType<typeof as>, name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    const res = await handleToolRequest({ method: "tools/call", params: { name, arguments: name === "read_page" ? args : { ...args, idempotency_key: `demo-${randomUUID()}` } } }, ctx, libraryToolset);
    if (res.error) throw new Error(`${name}: ${res.error.message}`);
    const result = res.result as { isError?: boolean; structuredContent?: Record<string, any>; content?: Array<{ text?: string }> };
    if (result.isError) throw new Error(`${name}: ${result.content?.[0]?.text ?? JSON.stringify(result.structuredContent)}`);
    return result.structuredContent ?? {};
  };
  const suggested: Array<{ pageId: string; by: "ruth" | "jonah" }> = [];
  for (const s of SUGGEST) {
    const where = spaceOf.get(s.space);
    const [page] = where ? await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, where.id), eq(pages.title, s.page), isNull(pages.trashedAt))).limit(1) : [];
    if (!page) continue;
    if ((await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.pageId, page.id), eq(proposals.proposerId, viewer[s.by].id))).limit(1)).length) continue;
    const ctx = as(s.by);
    const read = await tool(ctx, "read_page", { page_id: page.id });
    const text = String(read.text ?? "");
    if (!text.includes(s.after)) continue;
    await tool(ctx, "propose_edit", { page_id: page.id, base_version: read.latest_version, markdown: text.replace(s.after, `${s.after}\n${s.add}`), note: s.note });
    suggested.push({ pageId: page.id, by: s.by });
    console.log(`  + suggestion from ${people[s.by].name} on ${s.page}`);
  }

  // ---- give the story a past: dated by the day, not by when the seed ran. Needs the database owner (as the demo's is).
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      for (const m of made.filter((x) => x.created)) {
        const rows = await tx.select({ number: versions.number }).from(versions).where(eq(versions.pageId, m.id)).orderBy(versions.number);
        const last = rows.length > 1 ? Math.max(1, m.age * 0.15) : m.age;
        const at = (days: number) => new Date(now - days * DAY_MS - spread(`${m.id}${days}`, 9 * 3600) * 1000);
        await tx.update(pages).set({ createdAt: at(m.age) }).where(eq(pages.id, m.id));
        for (const [k, row] of rows.entries()) {
          const days = rows.length > 1 ? m.age - (k / (rows.length - 1)) * (m.age - last) : m.age;
          await tx.update(versions).set({ createdAt: at(days) }).where(and(eq(versions.pageId, m.id), eq(versions.number, row.number)));
        }
      }
      for (const b of backdate) {
        const when = new Date(now - b.days * DAY_MS - spread(b.commentId, 8 * 3600) * 1000);
        await tx.update(comments).set({ createdAt: when }).where(eq(comments.id, b.commentId));
        await tx.update(commentThreads).set({ createdAt: when, updatedAt: when }).where(and(eq(commentThreads.id, b.threadId), gt(commentThreads.createdAt, when)));
      }
      for (const [k, s] of suggested.entries()) {
        const when = new Date(now - (1 + k * 1.5) * DAY_MS);
        await tx.update(proposals).set({ createdAt: when, updatedAt: when }).where(and(eq(proposals.pageId, s.pageId), eq(proposals.proposerId, viewer[s.by].id)));
      }
    });
  } catch (err) {
    failed(`the wiki's dates were left as written: ${reason(err)}`);
  }
}

// Run as a script (`node --import tsx scripts/demo-seed.ts`), never on being imported (the guard's test imports it).
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main()
    .then(closeDb)
    .catch(async (err) => {
      console.error(err);
      await closeDb();
      process.exit(1);
    });
}
