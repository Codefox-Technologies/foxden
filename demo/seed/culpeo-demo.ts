// Demo only. Mounted into the Culpeo image as scripts/demo-seed.ts and run with
// `npx tsx scripts/demo-seed.ts <inbox-slug> <staff-email>`, in place of scripts/sample-data.ts
// (whose threads are about Culpeo itself, from people no other demo product knows).
//
// Larkmoor's support inbox: yesterday's conversations, a few older ones and one from today, from
// customers who are contacts in the Fennec demo, so a support thread can be followed to its deal.
// Yesterday holds seven, at fixed times of that day: three handled well, one adequately, and three
// that went badly (a late order and a vague answer, a damaged delivery nobody answered, a double
// charge answered wrongly), every one by web chat: WhatsApp is off by default (CUL-78), so the demo shows no
// conversation that arrived through it. Written with the same rows and the same fixed-id scheme as
// sample-data.ts, under a prefix of its own, so a second run changes nothing. scripts/demo.sh moves
// every date forward to the current day each time the demo starts (demo/reanchor.sql).
//
// The threads agree with what the other seeds say happened: Elena Voss writes after Ruth Calder's call about a site
// visit (demo/seed/cape-demo.ts), before Costalune has bought anything; Tessaly's seating is vinyl, never fabric
// (arctic-demo.mjs); Sofia Lind follows up the quote Ruth sent her. Staff replies carry the demo person's name.
//
// Beyond those ten, the inbox holds about two months of history so the Overview, People and Knowledge screens have
// shape: older threads (MORE) and short question-and-answer threads from a template bank (FAQ), spread over the
// three people who can enter the demo (Tamsin Reed, Ruth Calder, Jonah Pell: Ruth and Jonah are made here as staff
// with access to the inbox, and Admin links them by address). Each has an owner or none (the unassigned ones are the
// triage queue), tags, internal notes, resolution events (which the Overview reads), three conversations the agent
// answered, a few staff drafts, the bell's feed for each person, and a knowledge base of published, draft, superseded
// and withdrawn sources. Culpeo has no priority, SLA, snooze, satisfaction rating or macro, so none is invented:
// priority and a customer's mood live in tags. Every id is fixed, so a second run changes nothing.
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";
import { NOTIFICATION_TONES, notificationText } from "@/lib/domain/notification-words";
import { chunkKnowledge } from "@/lib/knowledge/import";

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const PREFIX = "00000000-0000-4000-a000-0000";
/** Kinds 1, 2, 4 and 5 are the first ten threads' (contacts, identities, conversations, messages); the rest are this file's later rows. */
type Kind = "1" | "2" | "4" | "5" | "6" | "7" | "8" | "9" | "a" | "b" | "c" | "d" | "e";
const id = (kind: 1 | 2 | 4 | 5 | Kind, n: number, m = 0) =>
  `${PREFIX}${String(kind)}${String(n).padStart(3, "0")}${String(m).padStart(4, "0")}`;

/** The people who work the inbox: the demo person, and the two colleagues every app's seed names. */
type Who = "tamsin" | "ruth" | "jonah";
const COLLEAGUES: Record<"ruth" | "jonah", { email: string; name: string }> = {
  ruth: { email: "ruth@example.com", name: "Ruth Calder" },
  jonah: { email: "jonah@example.com", name: "Jonah Pell" },
};

/** A turn on a given day (0 today, -1 yesterday) at a clock time (UTC), or some hours before now. */
type When = { day: number; at: string } | { hoursAgo: number };
/** `note` is an internal note; `agent` is the agent answering on its own; `by` is the staff member who wrote it (default: the owner, else the demo person). */
type Turn = { from: "visitor" | "staff" | "note" | "agent"; body: string; by?: Who } & When;
/**
 * A conversation and where it came in: the web chat, or WhatsApp from the customer's phone (`whatsapp`, the number
 * as WhatsApp sends it, digits only). With no WhatsApp number connected a reply stays here, as the web chat's does.
 * A customer who wrote before is one contact: the first thread with their address makes it and later ones reuse it.
 */
type Thread = {
  name: string; email: string | null; whatsapp?: string; subject: string; status: "open" | "waiting" | "resolved"; turns: Turn[];
  owner?: Who; tags?: string[]; agent?: "handling" | "handed_off";
};

const THREADS: Thread[] = [
  {
    name: "Priya Nand", email: "priya@quillbrook-foods.example",
    subject: "Order LS-2041 still not delivered", status: "waiting",
    turns: [
      { from: "visitor", day: -1, at: "08:05", body: "Our cold-room shelving, order LS-2041, was due on Monday and nothing has arrived. The cold room is half empty and we are moving stock into a hired trailer. When will it come?" },
      { from: "staff", day: -1, at: "13:40", body: "Sorry about that. I am checking with the warehouse and will come back to you." },
      { from: "visitor", day: -1, at: "16:55", body: "That was three hours ago and I still have no date. If the shelving is not here by Thursday we will cancel the order and buy it elsewhere." },
    ],
  },
  {
    name: "Hana Sato", email: "hana@brennow-textiles.example",
    subject: "Racking uprights arrived bent", status: "waiting",
    turns: [
      { from: "visitor", day: -1, at: "09:20", body: "Two of the twelve racking uprights in this morning's delivery are bent at the base plate. The installers are on site and cannot finish the run without them. Can you send replacements today?" },
      { from: "visitor", day: -1, at: "11:45", body: "Is anyone there? The crew is standing around waiting." },
      { from: "visitor", day: -1, at: "15:10", body: "Third message today. We pay the installers by the hour and have now sent them home. Please call me." },
    ],
  },
  {
    name: "Maja Norrby", email: "maja@norvik-retail.example",
    subject: "Charged twice for invoice INV-3318", status: "open",
    turns: [
      { from: "visitor", day: -1, at: "10:02", body: "Invoice INV-3318 for the store fixtures has been charged to our card twice, $4,180 each time." },
      { from: "staff", day: -1, at: "10:30", body: "Your card was only charged once. The second line is a pending authorisation and will drop off in a few days." },
      { from: "visitor", day: -1, at: "14:20", body: "It is not pending. Both payments have settled and our bank statement shows two debits of $4,180. I need the second one refunded, not explained away." },
    ],
  },
  {
    name: "Elena Voss", email: "elena@costalune-imports.example",
    subject: "Spec sheet for the gondola shelving", status: "resolved",
    turns: [
      { from: "visitor", day: -1, at: "14:32", body: "Ruth called this morning about a site visit to our first store next week. Before then, could you send the spec sheet for the double-sided gondola shelving, so our store manager can check the aisle widths?" },
      { from: "staff", day: -1, at: "14:41", body: "Here it is: the spec sheet is on the product page under Downloads, and I have emailed you the PDF as well. Each bay is 1,250 mm wide; Ruth will confirm the visit date with you by Thursday." },
      { from: "visitor", day: -1, at: "14:48", body: "Got it, thank you. That was quick." },
    ],
  },
  {
    name: "Ivo Renner", email: "ivo@ostrel-freight.example",
    subject: "Move Thursday's delivery to Friday", status: "resolved",
    turns: [
      { from: "visitor", day: -1, at: "11:30", body: "Could Thursday's pallet delivery to our depot move to Friday morning? The dock is closed on Thursday." },
      { from: "staff", day: -1, at: "11:41", body: "Done: it is now booked for Friday between 8 and 10 am, same driver. You will get a text when the van leaves." },
      { from: "visitor", day: -1, at: "11:43", body: "Perfect, thanks." },
    ],
  },
  {
    name: "Grace Oduya", email: "grace@orrinfield-motors.example",
    subject: "Lead time on the tool chests", status: "resolved",
    turns: [
      { from: "visitor", day: -1, at: "14:05", body: "What is the lead time on the 9-drawer tool chests if we add six to the workshop order?" },
      { from: "staff", day: -1, at: "15:20", body: "Three weeks in red, or ten days in black, which we hold more of. Shall I add six in black to the quote?" },
    ],
  },
  {
    name: "Sam", email: null,
    subject: "Do you deliver to Canada?", status: "resolved",
    turns: [
      { from: "visitor", day: -1, at: "16:30", body: "Do you deliver to Canada, and is there a minimum order?" },
      { from: "staff", day: -1, at: "16:45", body: "Yes, to every province, with no minimum. Freight is quoted per order; send me the items and the postcode and I will price it." },
      { from: "visitor", day: -1, at: "16:52", body: "Great, will do." },
    ],
  },
  {
    name: "Owen Pryce", email: "owen@dunbeck-realty.example",
    subject: "Brochure for the office furniture package", status: "resolved",
    turns: [
      { from: "visitor", day: -4, at: "10:15", body: "Could you send the brochure for the office furniture package you mentioned on the phone?" },
      { from: "staff", day: -4, at: "10:50", body: "Sent to your email just now, with the price list for 20 desks." },
    ],
  },
  {
    name: "Sofia Lind", email: "sofia@saltmere-foods.example",
    subject: "Weight rating for the boltless shelving", status: "resolved",
    turns: [
      { from: "visitor", day: -3, at: "13:00", body: "Before we order from the quote Ruth sent: does the 250 kg rating hold for the bottom shelf too, the one that sits just off the floor?" },
      { from: "staff", day: -3, at: "13:25", body: "Yes: 250 kg per shelf evenly spread, the bottom shelf included, and 1,000 kg per bay." },
    ],
  },
  {
    name: "Theo Marsh", email: "theo@tessaly-clinics.example",
    subject: "Vinyl colour samples for the beam seating", status: "open",
    turns: [
      { from: "visitor", hoursAgo: 1.5, body: "Can you post us vinyl colour samples for the beam seating before we choose? Two clinics want to see them." },
    ],
  },
];


/**
 * Who each of the first ten threads belongs to, and how they are labelled. The three that went badly have no owner:
 * nobody answered them, which is the story, so they head the triage queue. The rest were answered by the demo person.
 */
const LEGACY: Array<Pick<Thread, "owner" | "tags">> = [
  { tags: ["delivery", "urgent", "vip"] },
  { tags: ["damage", "urgent", "vip"] },
  { tags: ["billing", "refund", "urgent"] },
  { owner: "tamsin", tags: ["pre-sales", "spec-sheet"] },
  { owner: "tamsin", tags: ["delivery", "reschedule"] },
  { owner: "tamsin", tags: ["quote", "tool-chests"] },
  { owner: "tamsin", tags: ["freight", "pre-sales"] },
  { owner: "tamsin", tags: ["brochure"] },
  { owner: "tamsin", tags: ["shelving", "spec"] },
  { tags: ["samples", "seating"] },
];

/** A thread with its turns as tuples: who (v visitor, s staff, n note, a agent), the clock time, the words, and optionally days after the first day and who wrote it. */
type Tup = ["v" | "s" | "n" | "a", string, string, number?, Who?];
const FROM = { v: "visitor", s: "staff", n: "note", a: "agent" } as const;
function th(
  o: { n: string; e: string | null; s: string; st: Thread["status"]; d: number; o?: Who; g?: string[]; agent?: Thread["agent"] },
  ...turns: Tup[]
): Thread {
  return {
    name: o.n, email: o.e, subject: o.s, status: o.st, owner: o.o, tags: o.g, agent: o.agent,
    turns: turns.map(([f, hm, body, plus = 0, by]) => ({ from: FROM[f], day: o.d + plus, at: hm, body, by })),
  };
}

/** Two months of conversations before yesterday: every customer in the cast, some small ones, three the agent took and the triage queue. */
const MORE: Thread[] = [
  /* 10 */ th({ n: "Lucas Brandt", e: "lucas@harnwick-events.example", s: "Stackable chairs: 40 or 60 for the hall?", st: "resolved", d: -8, o: "ruth", g: ["quote", "seating"] },
    ["v", "10:12", "We are quoting the venue seating for the town hall. Would you do 40 stackable chairs now and 20 more later at the same price, or is the price tied to 60?"],
    ["s", "10:48", "The price is per chair, so 40 now and 20 later hold the same unit price as long as the second order is inside the quote's 30 days. After that I re-price from the current price book. Do you want the quote written for 60 with a delivery split?"],
    ["v", "11:05", "Yes please: 40 in the first week, 20 a fortnight later. The hall hosts a wedding on the 14th."],
    ["n", "11:20", "Wedding on the 14th means the first 40 must land before the 10th. Jonah, can the first drop go on the Tuesday van?", 0, "ruth"],
    ["s", "11:30", "Done: quote for 60 sent to your email, first 40 on the Tuesday delivery, the other 20 two weeks after. Shout if the date moves.", 0, "ruth"]),
  /* 11 */ th({ n: "Nina Hale", e: "nina@velmora-logistics.example", s: "Base plate options for forklift traffic", st: "resolved", d: -5, o: "jonah", g: ["racking", "pre-sales"] },
    ["v", "14:02", "Our second warehouse will have forklifts working the aisles all day. Is the standard LR-90 base plate enough, or do you sell something tougher?"],
    ["s", "14:40", "The standard plate is fine for pallets, but with a busy fleet I would add the heavy-duty plate and a column guard on every end upright. The guard takes the knocks, the plate stays square. I can price both on the quote.", 0, "jonah"],
    ["v", "15:10", "Please do. Fleet is about 14 trucks."],
    ["s", "15:45", "Added: heavy-duty plates and guards on all end frames, shown as a separate line so you can see what it adds. I will also send the damage reporting guide so your team knows what to photograph.", 0, "jonah"]),
  /* 12 */ th({ n: "Hana Sato", e: "hana@brennow-textiles.example", s: "Delivery window for the finishing hall racking", st: "resolved", d: -40, o: "jonah", g: ["delivery", "vip"] },
    ["v", "08:30", "The finishing hall racking is due next week. The mill's loading bay only takes deliveries 7:00 to 15:00. Can you promise the van arrives inside that?"],
    ["s", "08:52", "Yes. I have booked the van for 7:30 and noted the 15:00 cut-off on the delivery. The driver will text you when he leaves the depot, and again at 20 minutes out.", 0, "jonah"],
    ["v", "08:58", "Perfect, that is what I needed."],
    ["n", "09:05", "Hana says how we handle problems matters more to her than price. Keep every update to her specific and on time.", 0, "jonah"]),
  /* 13 */ th({ n: "Marcus Webb", e: "marcus.webb@mailbox.example", s: "Will 250 kg shelves fit a garage wall?", st: "resolved", d: -44, o: "tamsin", g: ["shelving"] },
    ["v", "18:20", "I want to put your boltless shelving along a garage wall. It is a single skin brick wall. Does the 250 kg per shelf rating assume it is bolted to the wall?"],
    ["s", "09:10", "The rating is for the shelving standing on the floor, evenly spread, with no wall fixing needed. For a tall unit I would still fix the top to the wall with the anti-tilt bracket (included in the pack) as a safety measure.", 1],
    ["v", "09:40", "Brilliant, thank you.", 1]),
  /* 14 */ th({ n: "Tobias Lund", e: "tobias@lund-hardware.example", s: "Trade pricing for 12 bays of boltless shelving", st: "resolved", d: -38, o: "ruth", g: ["quote", "trade"] },
    ["v", "11:00", "We are a hardware shop and want 12 bays of boltless shelving for the stockroom. Do you do a trade rate?"],
    ["s", "11:40", "Twelve bays lands in the $10,000 to $24,999 band at your size, which is 5% off the price book. I have sent a quote that shows the discount as its own line. It is valid for 30 days.", 0, "ruth"],
    ["v", "13:15", "That is better than the other quote we had. Can you deliver to the shop, not the warehouse?"],
    ["s", "13:30", "Yes, deliveries go to any address; freight is free over $5,000 in the continental US, so this one ships free.", 0, "ruth"],
    ["v", "13:45", "Done, we will accept the quote tomorrow."]),
  /* 15 */ th({ n: "Priya Nand", e: "priya@quillbrook-foods.example", s: "Eastfield cold room: first order confirmation", st: "resolved", d: -17, o: "ruth", g: ["delivery", "vip"] },
    ["v", "09:10", "Can you confirm what is in order LS-2041 and the date? I need to tell the cold room staff when to clear the bay."],
    ["s", "09:35", "LS-2041 is the cold-room shelving for one bay at Eastfield: polymer shelves on stainless posts, delivered on a Monday, with our crew fitting if you want. I will confirm the exact Monday by end of day.", 0, "ruth"],
    ["s", "16:50", "Confirmed: the van arrives Monday of next week before noon. The bay needs to be empty from 8:00.", 0, "ruth"],
    ["v", "16:58", "Great. Thank you, the team will clear it on Friday."]),
  /* 16 */ th({ n: "Maja Norrby", e: "maja@norvik-retail.example", s: "Store 2 fixtures: delivery to the Harbour Street unit", st: "resolved", d: -27, o: "tamsin", g: ["delivery"] },
    ["v", "13:00", "Store 2 is Harbour Street, not the first store's address. The shop fitters are there from Thursday. Can the fixtures land on Wednesday?"],
    ["s", "13:25", "Wednesday works. I have the Harbour Street address on the order and a note that the unit has a rear loading door. The driver will call you from 10 minutes out."],
    ["v", "13:30", "Thank you, that is clear."]),
  /* 17 */ th({ n: "Yuki Tanabe", e: "yuki@fernhollow-pharmacy.example", s: "Wrong colour on the counter units", st: "resolved", d: -33, o: "jonah", g: ["wrong-item", "replacement"] },
    ["v", "10:05", "The counter units arrived in grey. We ordered oak. We open on Monday and the counter is bare. Photos attached to the order."],
    ["n", "10:20", "Checked the order: oak confirmed, warehouse picked grey from the neighbouring bay. Our error. Replacement oak units are in stock.", 0, "jonah"],
    ["s", "10:35", "I am sorry: that was our picking error, the order says oak. Replacement oak units go out on the next working day van and arrive before Monday. Do not return the grey ones until the new ones are fitted; we will arrange the collection.", 0, "jonah"],
    ["v", "10:42", "Thank you for moving so fast."],
    ["s", "10:50", "Tracking is on the order page. I will check in on Friday afternoon to make sure the van is on time.", 0, "jonah"]),
  /* 18 */ th({ n: "Rosa Delgado", e: "rosa@delgado-print.example", s: "Invoice shows freight we should not owe", st: "resolved", d: -29, o: "tamsin", g: ["billing", "refund"] },
    ["v", "15:30", "Our invoice has $210 freight on it. The order was over $5,000 so freight should be free."],
    ["n", "15:50", "Checked: order total $5,340 after discount, so freight is free under policy. Invoice was raised before the discount. Credit note needed. Telling finance.", 0, "tamsin"],
    ["s", "16:05", "You are right, and I am sorry. A credit note for the $210 is on its way, and I will send its reference in this thread within two working days.", 0, "tamsin"],
    ["s", "11:00", "Credit note CN-1187 for $210 has been issued and will show on your account today.", 2, "tamsin"],
    ["v", "11:20", "Got it, thank you for sorting it out.", 2]),
  /* 19 */ th({ n: "Callum Pike", e: "callum@pikeworks-bikes.example", s: "Assembly guide for the bike racks", st: "resolved", d: -26, o: "ruth", g: ["assembly"] },
    ["v", "17:00", "I cannot find the assembly guide for the wall-mounted bike rack. The box only has the bolts."],
    ["s", "09:05", "Here it is: the guide is on the product page under Downloads and I have emailed you the PDF. It is eight steps and needs a drill and a level. Reply here if any step is unclear.", 1, "ruth"],
    ["v", "09:12", "Found it, thank you.", 1]),
  /* 20 */ th({ n: "Noor Haddad", e: "noor@haddad-dental.example", s: "Can you fit the seating at night after clinic hours?", st: "resolved", d: -22, o: "jonah", g: ["installation"] },
    ["v", "12:10", "We cannot close the waiting room in daytime. Can your crew install the seating in the evening, after 7?"],
    ["s", "12:50", "Yes: evening installs are possible with a small out-of-hours day rate, shown separately on the quote. Two people can fit a six-seat beam in about 90 minutes.", 0, "jonah"],
    ["v", "13:05", "Please book the Thursday evening."],
    ["s", "13:20", "Booked for Thursday from 7 pm. I will text you the day before with the crew's names.", 0, "jonah"]),
  /* 21 */ th({ n: "Bea Winslow", e: "bea@winslow-pta.example", s: "Return of 20 unused stacking stools", st: "resolved", d: -24, o: "tamsin", g: ["returns"] },
    ["v", "14:20", "We ordered 60 stools for the school fair and only needed 40. Can we send back the 20 unopened?"],
    ["s", "14:50", "Within 30 days of delivery, unused and in the original packaging, yes, with a 15% restocking fee on those 20. I will send a prepaid label so the carrier collects them from the school."],
    ["v", "15:10", "That is fair. Please send the label."],
    ["s", "15:20", "Label sent to your email. The credit follows two working days after we receive the boxes."]),
  /* 22 */ th({ n: "Grace Oduya", e: "grace@orrinfield-motors.example", s: "Workshop order: bay layout change", st: "resolved", d: -20, o: "ruth", g: ["change-order", "quote"] },
    ["v", "09:00", "Our workshop manager wants the tool chests along the east wall, not the north one. Does that change the quote?"],
    ["n", "09:25", "No price change, but the bay drawing needs a refresh. @Jonah Pell can the layout team redraw it for the east wall?", 0, "ruth"],
    ["s", "09:40", "No change to the quote. The layout team is redrawing it for the east wall and I will send it to you today.", 0, "ruth"],
    ["v", "15:10", "Layout received, looks right. We will sign the supply agreement this week."]),
  /* 23 */ th({ n: "Anders Holt", e: "anders@holt-brewing.example", s: "Pallet racking quote for the new cellar", st: "resolved", d: -18, o: "ruth", g: ["quote", "racking"] },
    ["v", "10:30", "We are building a new cellar and need pallet racking for about 60 pallets. Cold, damp, low ceiling at 3.2 m. What do you recommend?"],
    ["s", "11:05", "For a damp cellar I would use the galvanised LR-90 uprights, three beam levels, which keeps the top pallet well under 3.2 m. A site visit would confirm the floor level; our team can come on the 14th if that suits.", 0, "ruth"],
    ["v", "11:20", "The 14th is fine."],
    ["s", "11:40", "Booked. I will send the quote draft before the visit so you can read it first.", 0, "ruth"]),
  /* 24 */ th({ n: "Felix Moreau", e: "felix@cadrell-consulting.example", s: "Is our office furniture order cancelled?", st: "resolved", d: -22, o: "tamsin", g: ["order", "cancellation"] },
    ["v", "16:10", "Our partners decided to stay in the old office. Can we cancel the furniture order?"],
    ["s", "16:40", "Nothing has shipped, so yes: the order is cancelled and no fee applies. I have closed the quote and noted why."],
    ["v", "16:45", "Thank you. We may be back next year."]),
  /* 25 */ th({ n: "Mateo Ruiz", e: "mateo@pennard-academy.example", s: "Desk heights for year 7 classrooms", st: "resolved", d: -5, o: "ruth", g: ["quote", "desks"] },
    ["v", "08:45", "Which desk height suits year 7? Our current ones are 64 cm and the children look cramped."],
    ["s", "09:20", "Year 7 is usually 71 cm with an adjustable leg. Our school desk is height adjustable from 59 to 76 cm, so you can set it per classroom. I have put two sizes on the quote so you can compare.", 0, "ruth"],
    ["v", "09:40", "The adjustable one, please. 60 desks."]),
  /* 26 */ th({ n: "Aisha Bello", e: "aisha@ravelin-freight.example", s: "Can your crew survey the new depot?", st: "open", d: -4, o: "ruth", g: ["survey", "sales-lead"] },
    ["v", "13:10", "We are moving into a bigger depot and want racking quoted. Can someone walk the space with us before we decide the layout?"],
    ["s", "13:35", "Yes, a survey is free for an order of this size. I can offer Tuesday or Wednesday next week. Which suits?", 0, "ruth"],
    ["v", "16:30", "Wednesday morning. The depot is on Quarry Road.", 1],
    ["n", "09:10", "Wednesday survey booked, Quarry Road. Prepare racking options for 80 pallets.", 2, "ruth"]),
  /* 27 */ th({ n: "Zainab Farouk", e: "zainab@farouk-books.example", s: "Gondola shelving, double sided, three aisles", st: "open", d: -10, o: "tamsin", g: ["quote"] },
    ["v", "12:00", "I am fitting out a bookshop with three aisles. How many double-sided gondola bays do I need for 6 metre aisles?"],
    ["s", "12:40", "Each bay is 1,250 mm wide, so a 6 metre aisle takes five bays per side if both sides are used, ten in all per aisle. Thirty bays for three aisles. I can sketch a layout if you send me the floor plan."],
    ["v", "13:05", "Floor plan attached to my next message. Also, can the end caps carry face-out books?", 0],
    ["v", "13:20", "Sending it now.", 0]),
  /* 28 */ th({ n: "Lucas Brandt", e: "lucas@harnwick-events.example", s: "Council sign-off: can the quote price hold?", st: "open", d: -3, o: "ruth", g: ["quote", "seating"] },
    ["v", "09:00", "The council signs off the venue budget on the 20th. Your quote is valid for 30 days, which covers it, but can you confirm the chairs stay at the quoted price?"],
    ["s", "09:25", "Confirmed: the quote holds for 30 days from the day it was sent, so the 20th is inside it. I have noted the council date on the deal.", 0, "ruth"],
    ["v", "09:40", "Good news. Will you send a one-page summary I can give the councillors?"],
    ["n", "09:55", "Needs a one-page summary of the seating quote. Tamsin, can you check the discount band before I send it?", 0, "ruth"]),
  /* 29 */ th({ n: "Nina Hale", e: "nina@velmora-logistics.example", s: "NDA for the warehouse plans", st: "open", d: -3, o: "ruth", g: ["nda", "sales-lead"] },
    ["v", "11:00", "Our legal team will not release the warehouse plans until the NDA is signed. It was sent a couple of days ago. Is it still valid?"],
    ["s", "11:25", "Yes, the mutual NDA is valid and its two-year term is unchanged. I will chase the signature on our side today so you have it by Friday.", 0, "ruth"],
    ["v", "11:40", "Thank you. Legal want to see the signed copy before they send the plans."],
    ["n", "11:50", "NDA is in Corsac, awaiting Nina's counter-signature. If it is not back by Thursday, call her.", 0, "ruth"]),
  /* 30 */ th({ n: "Ines Calloway", e: "ines@calloway-cafe.example", s: "Cafe shelving rated for cast-iron pans?", st: "resolved", d: -8, o: "tamsin", g: ["shelving"] },
    ["v", "08:20", "Will your boltless shelving take a stack of cast-iron pans in the kitchen? Probably 60 kg per shelf."],
    ["s", "08:45", "Easily: it is rated for 250 kg per shelf evenly spread and 1,000 kg per bay. For a kitchen choose the zinc-plated finish, it cleans well."],
    ["v", "08:50", "Zinc-plated it is. Thanks."]),
  /* 31 */ th({ n: "Maja Norrby", e: "maja@norvik-retail.example", s: "Credit note for the damaged fixture", st: "resolved", d: -14, o: "tamsin", g: ["billing", "refund", "partner"] },
    ["v", "10:00", "One of the fixtures for store 2 arrived with a crushed corner. We reordered it ourselves from a local shop and would like a credit for the original."],
    ["n", "10:20", "Norvik is a partner-referred account (Ostrel Freight, 5% share). A credit changes the partner's share, so finance needs to know. Checked the amount: $640.", 0, "tamsin"],
    ["s", "10:40", "I am sorry about the damage. A credit note for $640 is going through, and I will send its reference within two working days.", 0, "tamsin"],
    ["s", "12:30", "Credit note CN-1163 for $640 issued.", 2, "tamsin"],
    ["v", "12:40", "Received. Thank you for handling it properly.", 2]),
  /* 32 */ th({ n: "Pat", e: null, s: "Do you have a showroom?", st: "resolved", d: -19, o: "tamsin", g: ["pre-sales"] },
    ["v", "13:40", "Do you have a showroom where I can see the shelving before I buy?"],
    ["s", "14:00", "We do: the Larkmoor showroom has the boltless, gondola and beam seating ranges on display, open weekdays 9 to 5. Tell me when you are coming and I will make sure someone is there."],
    ["v", "14:05", "Friday morning. Thanks."]),
  /* 33 */ th({ n: "Jo Marlowe", e: "jo.marlowe@mailbox.example", s: "Tool chest drawer sticks", st: "resolved", d: -16, o: "jonah", g: ["defect", "warranty"] },
    ["v", "17:05", "The second drawer on my new tool chest sticks halfway. It has only been in use a week."],
    ["s", "08:50", "That is a fault on a new unit, so it is covered by the warranty. I am sending a replacement slide set by courier, with a short video on fitting it. If you would rather have a full replacement drawer, say so.", 1, "jonah"],
    ["v", "09:20", "Slide set is fine. Thanks.", 1]),
  /* 34 */ th({ n: "Anders Holt", e: "anders@holt-brewing.example", s: "Cellar quote: can the price hold until the 14th?", st: "open", d: -3, o: "ruth", g: ["quote", "racking"] },
    ["v", "15:00", "The quote you sent is valid for 30 days, but our board only meets on the 14th. Can the price hold until then?"],
    ["s", "15:25", "Yes, the 30 days runs past the 14th, so the price holds. I will note the board date on the deal.", 0, "ruth"],
    ["v", "15:40", "Good. If the board has questions, can you join the call?"]),
  /* 35 */ th({ n: "Sofia Lind", e: "sofia@saltmere-foods.example", s: "Order confirmed: when does it ship?", st: "open", d: -2, o: "ruth", g: ["order", "shelving"] },
    ["v", "16:20", "We placed the order from Ruth's quote yesterday. When will the shelving ship, and will the bays arrive flat-packed?"]),
  /* 36 */ th({ n: "Mateo Ruiz", e: "mateo@pennard-academy.example", s: "Delivery to both classroom blocks?", st: "open", d: 0, g: ["quote", "delivery"] },
    ["v", "08:10", "Our desks would go to two classroom blocks on opposite sides of the campus. Can the delivery be split, and is there any extra freight?"]),
  /* 37 */ th({ n: "Tobias Lund", e: "tobias@lund-hardware.example", s: "Which delivery address for the trade order?", st: "waiting", d: -4, o: "ruth", g: ["delivery"] },
    ["v", "09:40", "Our shop and our stockroom are on different streets. Where would you like the pallet to go?"],
    ["s", "10:05", "Whichever you prefer. The stockroom is easier for a pallet truck; send me its postcode and any access notes and I will book the slot.", 0, "ruth"]),
  /* 38 */ th({ n: "Lucas Brandt", e: "lucas@harnwick-events.example", s: "Seat counts: floor plan needed", st: "waiting", d: -7, o: "ruth", g: ["quote", "seating"] },
    ["v", "11:00", "For the second venue, how many seats fit in a 12 by 9 metre room with a centre aisle?"],
    ["s", "11:30", "Around 120 seats with a 1.2 metre centre aisle, but it depends on columns and doors. Can you send me the floor plan, or a photo with measurements?", 0, "ruth"]),
  /* 39 */ th({ n: "Noor Haddad", e: "noor@haddad-dental.example", s: "Photo of the existing wall", st: "waiting", d: -5, o: "jonah", g: ["installation"] },
    ["v", "10:00", "Is the beam fixed to the wall or the floor? Our wall is plasterboard."],
    ["s", "10:30", "Beam seating stands on the floor on its own legs, so the wall does not matter. A quick photo of the floor under the old seating would help us check the levels.", 0, "jonah"]),
  /* 40 */ th({ n: "Kit", e: null, s: "What are your delivery times?", st: "open", d: -1, agent: "handling", g: ["delivery", "agent"] },
    ["v", "19:05", "How long does delivery take after I order?"],
    ["a", "19:06", "Standard delivery is 3 to 5 working days from order for stock items. Made-to-order items take longer, and your confirmation email gives the date for each item. Free delivery applies on orders over $5,000 in the continental US."]),
  /* 41 */ th({ n: "Ayo", e: null, s: "Is the racking galvanised?", st: "open", d: 0, agent: "handling", g: ["racking", "agent"] },
    ["v", "08:40", "Is your pallet racking galvanised or painted?"],
    ["a", "08:41", "The LR-90 series comes with galvanised uprights and powder-coated beams as standard. A fully galvanised set is available on request for damp or cold sites."]),
  /* 42 */ th({ n: "Rhea Stone", e: "rhea.stone@mailbox.example", s: "I want to talk about a refund", st: "open", d: 0, agent: "handed_off", g: ["refund", "agent"] },
    ["v", "09:50", "I need to talk to someone about a refund for the chairs I bought last month."],
    ["a", "09:51", "Thanks. I am passing this to the team; someone will reply here."]),
  /* 43 */ th({ n: "Leo", e: null, s: "Minimum order for Canada?", st: "resolved", d: -6, agent: "handling", o: "ruth", g: ["freight", "agent"] },
    ["v", "13:00", "Is there a minimum order if I want it shipped to Canada?"],
    ["a", "13:01", "No minimum. We deliver to every province and freight is quoted per order. Send the items and the postcode and the team will price it."],
    ["s", "14:20", "Following up from the team: the quote for your Canadian delivery is in your email. Shout if anything is unclear.", 0, "ruth"],
    ["v", "14:40", "Got it, thank you both."]),
  /* 44 */ th({ n: "Wren Aldous", e: "wren@mailbox.example", s: "Photos of damage to a cabinet door", st: "open", d: 0, g: ["damage"] },
    ["v", "07:15", "My cabinet door arrived cracked along the edge. Photos attached. How do I get a replacement?"]),
  /* 45 */ th({ n: "Kofi Mensah", e: "kofi@mensah-auto.example", s: "Quote for 6 tool chests", st: "open", d: -1, g: ["quote", "tool-chests"] },
    ["v", "17:30", "Could you quote six of the 9-drawer tool chests, black, delivered to our garage? We found you through Orrinfield Motors."]),
  /* 46 */ th({ n: "Lena Park", e: "lena@parkwood-studio.example", s: "Cannot find my invoice", st: "open", d: -1, g: ["billing"] },
    ["v", "12:10", "I ordered last week and cannot find the invoice in my email. Can you resend INV-3402?"]),
  /* 47 */ th({ n: "Hollis Grey", e: "hollis@popup-market.example", s: "Need delivery before Friday for a pop-up", st: "open", d: 0, g: ["delivery", "urgent"] },
    ["v", "06:50", "We have a pop-up market on Friday. Any chance you can deliver 12 display units by Thursday afternoon?"]),
];

/** Short question-and-answer threads, one template each, written for different small customers. */
const FAQ_TEMPLATES: Array<{ s: string; g: string[]; q: string; a: string; thanks: string }> = [
  { s: "Where is my order {ref}?", g: ["delivery", "order-status"], q: "Order {ref} was due yesterday. Can you tell me where it is?", a: "I checked {ref}: it left the depot this morning and the driver will text you an hour before arrival. Tracking is on the order page.", thanks: "Found the text, thank you." },
  { s: "Change the delivery address on {ref}", g: ["delivery", "order-change"], q: "I need {ref} delivered to a different address. Is it too late to change?", a: "It has not shipped yet, so I have changed the address to the one you gave. You will get a new confirmation by email.", thanks: "That is all in order, thanks." },
  { s: "Bay width for the boltless shelving", g: ["shelving", "spec"], q: "How wide is one bay of the boltless shelving, and does it come in shorter lengths for an alcove?", a: "A bay is 1,250 mm wide. For an alcove we also sell 900 mm and 600 mm bays, so you can fill the gap without cutting.", thanks: "The 900 will fit. Thanks." },
  { s: "VAT invoice for {ref}", g: ["billing", "invoice"], q: "Can you send a VAT invoice for {ref}? Our accountant needs one.", a: "Sent to your account email just now, with the VAT number on it. If your accountant needs a different company name, tell me and I will reissue it.", thanks: "Received, thank you." },
  { s: "Missing fixing pack on {ref}", g: ["missing-item", "replacement"], q: "Order {ref} arrived without the fixing pack for the end frames.", a: "Sorry about that: a fixing pack goes out on the next working day van, free. Keep the shelving unassembled until it arrives.", thanks: "It came this morning, all fine." },
  { s: "Add two shelves to {ref}", g: ["order-change", "shelving"], q: "Can I add two more shelves to {ref} before it ships?", a: "Yes, two more shelves added at the same price per shelf. The total is on the order page and nothing else changes.", thanks: "Perfect, thanks." },
  { s: "Colour options for the beam seating", g: ["seating", "samples"], q: "What colours does the beam seating come in, and is it all vinyl?", a: "The seat pads are vinyl in six colours, and the beam is powder-coated in black or silver. I can post colour samples if you like.", thanks: "Samples would be great, thanks." },
  { s: "Is installation included?", g: ["installation", "pre-sales"], q: "Is installation included in the price of the shelving, or do I pay separately?", a: "Installation is priced separately at our day rate, unless the quote is a fit-out quote that includes it. I can add it to your quote as its own line.", thanks: "Please add it." },
  { s: "Do you deliver on Saturdays?", g: ["delivery", "pre-sales"], q: "Do you deliver on Saturdays? Our shop is closed on weekdays.", a: "We can on request, for a small weekend slot fee shown on the quote. Tell me the Saturday and the opening hours of the dock.", thanks: "The first Saturday of the month, please." },
  { s: "Warranty on the tool chests", g: ["warranty", "tool-chests"], q: "What warranty comes with the tool chests?", a: "Five years on the frame and the drawer slides, one year on the finish. Keep the order confirmation as proof of purchase.", thanks: "Clear, thank you." },
  { s: "Assembly of the end frames", g: ["assembly", "racking"], q: "Step 4 of the end frame guide shows eight bolts but my pack has ten.", a: "The extra two are spares: use the eight in the picture. Torque is 40 Nm, and the guide on the product page has the same numbers.", thanks: "Done, thanks." },
  { s: "Part number for a base plate", g: ["parts", "racking"], q: "What is the part number for a replacement LR-90 base plate?", a: "LR90-BP-STD for the standard plate and LR90-BP-HD for heavy duty. I have added a link to the parts page to your email.", thanks: "Got it, thanks." },
  { s: "Pallet delivery: do I need a forklift?", g: ["delivery", "pre-sales"], q: "Our pallet comes on a lorry: do we need a forklift to unload?", a: "The driver unloads with a tail-lift and a hand pallet truck to the kerb, but from there it is yours. If you have no forklift, I can book the two-person carry-in service.", thanks: "Carry-in, please." },
  { s: "Payment by purchase order", g: ["billing", "purchase-order"], q: "Can we pay by purchase order and net 30?", a: "Yes for accounts we have set up on terms. I will start the account form and send it to you; it takes two working days to approve.", thanks: "Form returned, thanks." },
];

/** The customers behind the short threads: small shops and offices, none of whom is in the CRM. */
const FAQ_PEOPLE: Array<[string, string]> = [
  ["Imogen Tarr", "imogen@tarr-interiors.example"], ["Dev Pillai", "dev@pillai-pharmacy.example"], ["Marta Kowal", "marta@kowal-deli.example"],
  ["Ewan Rourke", "ewan@rourke-garage.example"], ["Saskia Brandt", "saskia@brandt-framing.example"], ["Ode Adeyemi", "ode@adeyemi-textiles.example"],
  ["Pip Hartley", "pip@hartley-vets.example"], ["Rahul Menon", "rahul@menon-cycles.example"], ["Clara Voss", "clara@voss-florist.example"],
  ["Tomas Ek", "tomas@ek-records.example"], ["Nell Prior", "nell@prior-bakery.example"], ["Idris Kane", "idris@kane-tools.example"],
  ["Greta Lindqvist", "greta@lindqvist-gallery.example"], ["Owen Tate", "owen@tate-roofing.example"], ["Mina Cho", "mina@cho-ceramics.example"],
  ["Rafe Duval", "rafe@duval-wines.example"], ["Hattie Bloom", "hattie@bloom-nursery.example"], ["Silas Wren", "silas@wren-print.example"],
  ["Anita Roy", "anita@roy-opticians.example"], ["Joss Merrin", "joss@merrin-surf.example"], ["Petra Novak", "petra@novak-books.example"],
  ["Cormac Ellis", "cormac@ellis-fitness.example"], ["Dalia Reyes", "dalia@reyes-cafe.example"], ["Bram Sutter", "bram@sutter-storage.example"],
];

/** Which of the three answers each short thread, in turn; the last three are today's and yesterday's, still open. */
const FAQ_OWNERS: Who[] = ["tamsin", "ruth", "jonah", "ruth", "tamsin", "jonah"];
const FAQ: Thread[] = FAQ_PEOPLE.map(([name, email], i) => {
  const t = FAQ_TEMPLATES[i % FAQ_TEMPLATES.length]!;
  const owner = FAQ_OWNERS[i % FAQ_OWNERS.length]!;
  const ref = `LS-${2010 + i * 3}`;
  const fill = (text: string) => text.replaceAll("{ref}", ref);
  // Spread over two months, one every two or three days, weekday office hours.
  const day = i >= FAQ_PEOPLE.length - 3 ? -(FAQ_PEOPLE.length - 22 - (i - (FAQ_PEOPLE.length - 3))) : -56 + Math.floor((i * 54) / 21);
  const hour = 8 + ((i * 5) % 9);
  const clock = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const open = i >= FAQ_PEOPLE.length - 3;
  const turns: Turn[] = [{ from: "visitor", day, at: clock(hour, 10 + (i % 4) * 10), body: fill(t.q) }];
  if (!open) {
    turns.push({ from: "staff", day, at: clock(hour, 40 + (i % 3) * 5), body: fill(t.a), by: owner });
    turns.push({ from: "visitor", day, at: clock(hour + 1, 5), body: t.thanks });
  }
  return { name, email, subject: fill(t.s), status: open ? "open" : "resolved", turns, owner: open ? undefined : owner, tags: t.g };
});

/**
 * The knowledge base: what the agent and the team answer from. Markdown, one source each; a source can have an older
 * version (superseded), a draft nobody has published, or a withdrawn one, so the Knowledge screen shows every state.
 * They restate Larkmoor's returns and delivery policy (Library's Handbook) in the customer's words.
 */
type KbVersion = { state: "published" | "draft" | "withdrawn" | "superseded"; audience: "external" | "internal"; daysAgo: number; text: string };
const KB: Array<{ title: string; versions: KbVersion[] }> = [
  {
    title: "Delivery and lead times",
    versions: [{ state: "published", audience: "external", daysAgo: 55, text: `# Delivery and lead times

Stock items ship within 3 to 5 working days of the order. Made-to-order and cut-to-size items take 3 weeks, and your confirmation email gives the date for each item.

Deliveries run Monday to Friday. A Saturday slot can be arranged on request for a small weekend fee. You get a text when the van leaves the depot and again about 20 minutes before it arrives.

Freight is free on orders over $5,000 within the continental US. Everywhere else, Canada included, freight is quoted per order, and there is no minimum order.

Pallet deliveries are unloaded to the kerb with a tail-lift and a hand pallet truck. A two-person carry-in can be booked for a fee.` }],
  },
  {
    title: "Returns, refunds and restocking",
    versions: [
      { state: "superseded", audience: "external", daysAgo: 70, text: `# Returns

Unused items in their original packaging can be returned within 14 days of delivery. A 20% restocking fee applies. Cut-to-size and made-to-order items cannot be returned.` },
      { state: "published", audience: "external", daysAgo: 40, text: `# Returns, refunds and restocking

You can return unused items in their original packaging within 30 days of delivery. A 15% restocking fee applies, and the credit follows two working days after we receive the boxes.

Cut-to-size and made-to-order items cannot be returned.

If a charge was made twice, we check the payment processor and ask for your bank statement. When both payments have settled we refund the duplicate within two working days and send you the refund's reference.

If goods arrive damaged, see Damaged or missing items: that is a replacement, not a return.` },
    ],
  },
  {
    title: "Damaged or missing items",
    versions: [{ state: "published", audience: "external", daysAgo: 40, text: `# Damaged or missing items

Tell us within 48 hours of delivery, with a photo if you can. We ship replacement parts the next working day at our cost. If your report reaches us before 12:00 and installers are waiting on site, replacements ship the same day.

You do not need to send the damaged goods back before the replacements arrive; we arrange the collection.

When our damage leaves your installers standing, we credit the standing time against your next invoice, up to $500.

Every report of damage, a late delivery or a billing error gets a reply from a person within two working hours (8:00 to 18:00, Monday to Friday).` }],
  },
  {
    title: "Freight and shipping, including Canada",
    versions: [{ state: "published", audience: "external", daysAgo: 38, text: `# Freight and shipping

We deliver to every US state and every Canadian province.

Within the continental US, freight is free on orders over $5,000. Below that it is quoted at checkout by weight and postcode.

Canada and everywhere else: freight is quoted per order. Send the items and the postcode and the team will price it. There is no minimum order.

Pallet and long-item deliveries need a dock or a kerb with room for a lorry; tell us if access is tight.` }],
  },
  {
    title: "LR-90 pallet racking: weights and parts",
    versions: [{ state: "published", audience: "external", daysAgo: 36, text: `# LR-90 pallet racking

Galvanised uprights and powder-coated beams, standard. A fully galvanised set is available for damp or cold sites.

Typical bay: 2,700 mm wide, three beam levels, 2,000 kg per level evenly spread. Heights are set when the quote is written.

Parts: LR90-BP-STD standard base plate, LR90-BP-HD heavy-duty base plate, column guard LR90-CG. In forklift traffic we recommend the heavy-duty plate and a guard on every end upright.

A damaged upright is defined by the base plate and the frame: photograph both. See Damaged or missing items for the replacement times.` }],
  },
  {
    title: "Boltless shelving: ratings and bay sizes",
    versions: [{ state: "published", audience: "external", daysAgo: 36, text: `# Boltless shelving

250 kg per shelf, evenly spread, the bottom shelf included, and 1,000 kg per bay. Bays are 1,250 mm wide; 900 mm and 600 mm bays fill alcoves.

No wall fixing is needed for the rating. For a tall unit we include an anti-tilt bracket as a safety measure.

Finishes: zinc-plated (best for kitchens and damp rooms) and painted grey. Shelves lift out for cleaning.` }],
  },
  {
    title: "Installation and assembly FAQ",
    versions: [{ state: "published", audience: "external", daysAgo: 30, text: `# Installation and assembly

Installation is priced separately at the day rate, unless the quote is a fit-out quote that includes it. Out-of-hours and weekend installs carry a small extra fee, shown as a line on the quote.

Assembly guides are on each product page under Downloads. End frames use eight bolts; two spares are in the pack. Torque is 40 Nm.

Beam seating stands on the floor on its own legs, so the wall does not matter. Two people fit a six-seat beam in about 90 minutes.

Not sure whether your site needs a survey? For orders over about $15,000 a survey visit is free.` }],
  },
  {
    title: "Refund and credit runbook (team only)",
    versions: [{ state: "published", audience: "internal", daysAgo: 28, text: `# Refund and credit runbook

Before answering a double-charge complaint: check the payment processor and ask the customer for the bank statement. Never tell a customer a charge is pending without checking.

Both payments settled: refund the duplicate within two working days and send the reference.

Credit for standing time: up to $500 on the next invoice. Above that, Jonah Pell approves.

Partner-referred accounts (Norvik Retail via Ostrel Freight): a refund or credit changes the partner's 5% share, so finance hears about every one. Note it on the conversation and tell finance the same day.

Log the damage, replacement and credit on the company in Fennec.` }],
  },
  {
    title: "Escalation: who to call (team only)",
    versions: [{ state: "published", audience: "internal", daysAgo: 28, text: `# Escalation

A customer threatening to cancel goes to Ruth Calder at once, whoever holds the conversation.

Damaged deliveries with installers waiting: Jonah Pell, to authorise same-day replacement parts.

Pricing above 15% discount: the sales director. Everything under it is in the pricing policy in Library.

Late deliveries more than three working days: offer a 5% credit on the late items and give a firm new date the same day.` }],
  },
  {
    title: "Warranty terms (draft)",
    versions: [{ state: "draft", audience: "external", daysAgo: 4, text: `# Warranty terms (draft, not yet published)

Frames and drawer slides: five years. Finishes: one year. Keep the order confirmation as proof of purchase.

Faults on a new unit are covered by the warranty; we send replacement parts first and a full replacement if the part does not fix it.

To do: Ruth to check the finish warranty against the supplier's terms before this is published.` }],
  },
  {
    title: "Holiday dispatch calendar",
    versions: [{ state: "withdrawn", audience: "external", daysAgo: 60, text: `# Holiday dispatch calendar

Last dispatch before the break is 18 December. Orders placed after that ship in the first week of January.

This page was withdrawn: dates changed and a new calendar replaces it.` }],
  },
];

const ALL: Thread[] = [...THREADS.map((t, n) => ({ ...t, ...LEGACY[n] })), ...MORE, ...FAQ];
/** The index of the thread whose subject starts with `prefix` (the most recent one wins when a customer wrote twice). */
const ix = (prefix: string): number => {
  const found = ALL.findIndex((t) => t.subject.startsWith(prefix));
  if (found < 0) throw new Error(`No Larkmoor conversation starts with "${prefix}"`);
  return found;
};

/** The bell: what each person is told about, newest first. `by` is who did it (a name, or the visitor's); `read` is whether it has been opened. */
const NOTIFS: Array<{ to: Who; kind: "conversation_new" | "conversation_assigned" | "agent_handoff" | "visitor_replied" | "note_mention"; thread: string; by: string; hoursAgo: number; read: boolean }> = [
  { to: "tamsin", kind: "conversation_new", thread: "Need delivery before Friday", by: "Hollis Grey", hoursAgo: 3, read: false },
  { to: "tamsin", kind: "agent_handoff", thread: "I want to talk about a refund", by: "Assistant", hoursAgo: 2, read: false },
  { to: "tamsin", kind: "note_mention", thread: "Council sign-off", by: "Ruth Calder", hoursAgo: 52, read: false },
  { to: "tamsin", kind: "visitor_replied", thread: "Gondola shelving, double sided", by: "Zainab Farouk", hoursAgo: 200, read: true },
  { to: "tamsin", kind: "conversation_assigned", thread: "Gondola shelving, double sided", by: "Ruth Calder", hoursAgo: 240, read: true },
  { to: "tamsin", kind: "conversation_new", thread: "Racking uprights arrived bent", by: "Hana Sato", hoursAgo: 30, read: true },
  { to: "ruth", kind: "conversation_new", thread: "Quote for 6 tool chests", by: "Kofi Mensah", hoursAgo: 17, read: false },
  { to: "ruth", kind: "visitor_replied", thread: "Order confirmed: when does it ship", by: "Sofia Lind", hoursAgo: 40, read: false },
  { to: "ruth", kind: "conversation_assigned", thread: "Can your crew survey the new depot", by: VISITOR, hoursAgo: 100, read: true },
  { to: "ruth", kind: "note_mention", thread: "Workshop order: bay layout change", by: "Jonah Pell", hoursAgo: 470, read: true },
  { to: "ruth", kind: "visitor_replied", thread: "Cellar quote", by: "Anders Holt", hoursAgo: 70, read: false },
  { to: "jonah", kind: "note_mention", thread: "Wrong colour on the counter units", by: VISITOR, hoursAgo: 770, read: true },
  { to: "jonah", kind: "conversation_assigned", thread: "Seat counts", by: "Ruth Calder", hoursAgo: 160, read: true },
  { to: "jonah", kind: "conversation_new", thread: "Photos of damage to a cabinet door", by: "Wren Aldous", hoursAgo: 4, read: false },
  { to: "jonah", kind: "agent_handoff", thread: "I want to talk about a refund", by: "Assistant", hoursAgo: 2, read: false },
  { to: "jonah", kind: "visitor_replied", thread: "Photo of the existing wall", by: "Noor Haddad", hoursAgo: 118, read: false },
];

/** Reply drafts a colleague asked the assistant for: used as written, or turned down. The reply's turn is the one the draft was for. */
const DRAFTS: Array<{ thread: string; turn: number; by: Who; state: "sent" | "dismissed"; alt?: string }> = [
  { thread: "Trade pricing for 12 bays", turn: 1, by: "ruth", state: "sent" },
  { thread: "Cafe shelving rated", turn: 1, by: "tamsin", state: "sent" },
  { thread: "Return of 20 unused", turn: 1, by: "tamsin", state: "dismissed", alt: "Returns are accepted within 14 days with a 20% restocking fee." },
  { thread: "Assembly guide for the bike", turn: 1, by: "ruth", state: "sent" },
  { thread: "Desk heights for year 7", turn: 1, by: "ruth", state: "dismissed", alt: "Desks come in one fixed height of 64 cm." },
];

const at = (w: When) =>
  "hoursAgo" in w
    ? sql`now() - make_interval(mins => ${Math.round(w.hoursAgo * 60)})`
    : w.day === 0
      // Today's clock times may be later than the clock now reads (a re-seed in the small hours): never in the future.
      ? sql`least(date_trunc('day', now()) + make_interval(days => ${w.day}, mins => ${Number(w.at.slice(0, 2)) * 60 + Number(w.at.slice(3, 5))}), now() - interval '5 minutes')`
      : sql`date_trunc('day', now()) + make_interval(days => ${w.day}, mins => ${Number(w.at.slice(0, 2)) * 60 + Number(w.at.slice(3, 5))})`;
/** A moment `mins` minutes after another. */
const after = (w: When, mins: number) => sql`(${at(w)}) + make_interval(mins => ${mins})`;

/** A source's fingerprint, as the importer takes it. */
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function main(): Promise<void> {
  const [slug, staffEmail] = process.argv.slice(2);
  if (!slug || !staffEmail) throw new Error("usage: demo-seed.ts <inbox-slug> <staff-email>");
  const connection = createDatabase(config().DATABASE_URL);
  try {
    await connection.db.transaction(async (tx) => {
      const inbox = (await tx.execute(sql`select id, name from inboxes where slug = ${slug} limit 1`))[0] as { id: string; name: string } | undefined;
      if (!inbox) throw new Error(`No inbox with slug "${slug}".`);
      // The demo person goes by the same name in every app: provisioned as "Demo User", renamed before writing replies.
      await tx.execute(sql`update users set name = ${VISITOR} where lower(email) = ${staffEmail.toLowerCase()} and name <> ${VISITOR}`);
      const staff = (await tx.execute(sql`select id, name from users where lower(email) = ${staffEmail.toLowerCase()} and status = 'active' limit 1`))[0] as
        | { id: string; name: string }
        | undefined;
      if (!staff) throw new Error(`No active staff account for "${staffEmail}".`);

      // Ruth and Jonah, as staff with the Support inbox: made here (no password, signed in through Admin) so the
      // conversations can be theirs; Admin links each to its own account by address. One that already exists is used as it is.
      const people: Record<Who, { id: string; name: string }> = { tamsin: staff, ruth: { id: "", name: COLLEAGUES.ruth.name }, jonah: { id: "", name: COLLEAGUES.jonah.name } };
      for (const [n, who] of (["ruth", "jonah"] as const).entries()) {
        const c = COLLEAGUES[who];
        await tx.execute(sql`
          insert into users (id, email, name, password_hash, role, status, kind)
          values (${id("c", n)}::uuid, ${c.email}, ${c.name}, null, 'member', 'active', 'person')
          on conflict do nothing`);
        const row = (await tx.execute(sql`select id from users where lower(email) = ${c.email} limit 1`))[0] as { id: string };
        people[who] = { id: row.id, name: c.name };
        await tx.execute(sql`insert into inbox_grants (inbox_id, user_id) values (${inbox.id}::uuid, ${row.id}::uuid) on conflict do nothing`);
      }

      // The knowledge base first: the agent's answers cite it.
      let publishedCount = 0;
      const cited: Record<string, { versionId: string; chunkId: string; title: string; quote: string }> = {};
      for (const [n, source] of KB.entries()) {
        const latest = source.versions[source.versions.length - 1]!;
        const sourceId = id("8", n);
        await tx.execute(sql`
          insert into knowledge_sources (id, inbox_id, revision, title, created_at)
          values (${sourceId}::uuid, ${inbox.id}::uuid, ${source.versions.length + (latest.state === "published" ? 1 : 0)}, ${source.title}, ${at({ day: -source.versions[0]!.daysAgo, at: "09:00" })})
          on conflict (id) do nothing`);
        for (const [m, v] of source.versions.entries()) {
          const versionId = id("9", n, m);
          const bytes = Buffer.from(v.text, "utf8");
          const filename = `${source.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`;
          const when = { day: -v.daysAgo, at: "10:00" };
          const inserted = await tx.execute(sql`
            insert into knowledge_versions (id, source_id, number, title, audience, state, filename, media_type, byte_length, sha256, original, extracted_text, created_at)
            values (${versionId}::uuid, ${sourceId}::uuid, ${m + 1}, ${source.title}, ${v.audience}, 'draft', ${filename}, 'text/markdown', ${bytes.length}, ${sha(bytes)}, ${bytes}, ${v.text}, ${at(when)})
            on conflict (id) do nothing returning id`);
          const chunks = chunkKnowledge([{ page: null, text: v.text }]);
          // Chunks are only accepted while a version is a draft, so they and its way to its state are written once, with the row.
          if (inserted.length) {
            for (const chunk of chunks) {
              await tx.execute(sql`insert into knowledge_chunks (id, version_id, ordinal, page, text) values (${id("a", n * 10 + m, chunk.ordinal)}::uuid, ${versionId}::uuid, ${chunk.ordinal}, null, ${chunk.text}) on conflict do nothing`);
            }
            if (v.state !== "draft") {
              await tx.execute(sql`update knowledge_versions set state = 'published', effective_from = ${at(when)}, published_at = ${at(when)} where id = ${versionId}::uuid`);
              if (v.state !== "published") await tx.execute(sql`update knowledge_versions set state = ${v.state} where id = ${versionId}::uuid`);
            }
          }
          if (v.state === "published") {
            publishedCount += 1;
            cited[source.title] = { versionId, chunkId: id("a", n * 10 + m, 0), title: source.title, quote: chunks[0]!.text.replace(/^#.*\n+/, "").slice(0, 160) };
          }
          // The version's history, as the importer and the publish step write it: its draft, then each step.
          const states = v.state === "draft" ? ["draft"] : v.state === "published" ? ["draft", "published"] : ["draft", "published", v.state];
          for (const [k, state] of states.entries()) {
            await tx.execute(sql`
              insert into knowledge_events (id, source_id, version_id, actor_user_id, state, effective_from, effective_until, created_at)
              values (${id("b", n * 10 + m, k)}::uuid, ${sourceId}::uuid, ${versionId}::uuid, ${staff.id}::uuid, ${state},
                      ${state === "draft" ? sql`null` : at(when)}, null, ${after(when, k * 3)})
              on conflict do nothing`);
          }
          if (inserted.length && v.state === "published") {
            await tx.execute(sql`
              insert into audit_events (id, inbox_id, actor_user_id, action, details, created_at)
              values (${id("6", 900 + n, m)}::uuid, ${inbox.id}::uuid, ${staff.id}::uuid, 'knowledge_published',
                      ${JSON.stringify({ sourceId, versionId, audience: v.audience })}::jsonb, ${after(when, 5)})
              on conflict do nothing`);
          }
        }
      }
      await tx.execute(sql`update inboxes set knowledge_revision = greatest(knowledge_revision, ${publishedCount}) where id = ${inbox.id}::uuid`);
      const knowledgeRevision = (await tx.execute(sql`select knowledge_revision from inboxes where id = ${inbox.id}::uuid`))[0]!.knowledge_revision as number;
      // The agent's replies cite the source its answer came from, by subject.
      const sourceFor = (subject: string): (typeof cited)[string] =>
        cited[/refund|return/i.test(subject) ? "Returns, refunds and restocking" : /racking|galvanised/i.test(subject) ? "LR-90 pallet racking: weights and parts" : /Canada/i.test(subject) ? "Freight and shipping, including Canada" : "Delivery and lead times"]!;

      for (const [n, thread] of ALL.entries()) {
        const legacy = n < THREADS.length;
        const first = thread.turns[0]!;
        const last = thread.turns[thread.turns.length - 1]!;
        const lastVisible = [...thread.turns].reverse().find((turn) => turn.from !== "note") ?? last;
        const owner = thread.owner ? people[thread.owner] : null;
        const contactIndex = thread.email ? ALL.findIndex((t) => t.email === thread.email) : n;
        // A customer who wrote before is one contact; a first thread makes it (the earlier thread's insert is the one that stands).
        if (contactIndex === n) {
          await tx.execute(sql`
            insert into contacts (id, name, email, email_verified, created_at)
            values (${id(1, n)}::uuid, ${thread.name}, ${thread.email}, ${thread.email !== null}, ${at(first)})
            on conflict (id) do nothing`);
          await tx.execute(sql`
            insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
            values (${id(2, n)}::uuid, ${inbox.id}::uuid, ${id(1, n)}::uuid, ${thread.whatsapp ? "whatsapp" : "web"}, ${thread.whatsapp ?? `larkmoor-${n}`})
            on conflict (id) do nothing`);
        }
        // WhatsApp's service window opens with the customer's latest message.
        const lastIncoming = [...thread.turns].reverse().find((turn) => turn.from === "visitor")!;
        const owes = legacy ? thread.status === "waiting" : thread.status !== "resolved" && last.from === "visitor";
        await tx.execute(sql`
          insert into conversations (id, inbox_id, contact_id, subject, preview, status, assignee_id, handled_by, waiting_since, whatsapp_window_opened_at, created_at, updated_at)
          values (${id(4, n)}::uuid, ${inbox.id}::uuid, ${id(1, contactIndex)}::uuid, ${thread.subject}, ${lastVisible.body.slice(0, 160)}, ${thread.status},
                  ${owner ? sql`${owner.id}::uuid` : sql`null`}, ${thread.agent === "handling" ? "agent" : "people"},
                  ${owes ? at(last) : sql`null`}, ${thread.whatsapp ? at(lastIncoming) : sql`null`}, ${at(first)}, ${at(last)})
          on conflict (id) do nothing`);

        const staffTurn = (turn: Turn) => people[turn.by ?? thread.owner ?? "tamsin"];
        for (const [m, turn] of thread.turns.entries()) {
          if (turn.from === "visitor") {
            await tx.execute(sql`
              insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, created_at)
              values (${id(5, n, m)}::uuid, ${id(4, n)}::uuid, 'incoming', ${turn.body}, ${thread.name}, null, ${id(5, n, m)}::uuid, ${at(turn)})
              on conflict (id) do nothing`);
          } else if (turn.from === "agent") {
            // The agent's own answer: a run that was sent, then the message it wrote.
            const cite = sourceFor(thread.subject);
            await tx.execute(sql`
              insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, request_id, kind, origin, state, conversation_version, policy_revision, knowledge_revision,
                                   body, citations, message_ids, created_at, started_at, completed_at)
              values (${id("d", n, m)}::uuid, ${inbox.id}::uuid, ${id(4, n)}::uuid, null, ${id("d", n, m)}::uuid, 'reply', 'agent', 'sent', 0, 1, ${knowledgeRevision},
                      ${turn.body}, ${JSON.stringify([{ chunkId: cite.chunkId, versionId: cite.versionId, title: cite.title, versionNumber: 1, page: null, quote: cite.quote }])}::jsonb,
                      ${JSON.stringify([id(5, n, m)])}::jsonb, ${at(turn)}, ${at(turn)}, ${after(turn, 0)})
              on conflict (id) do nothing`);
            await tx.execute(sql`
              insert into ai_usage (run_id, provider, input_tokens, output_tokens, cache_read_tokens, latency_ms, outcome, created_at)
              values (${id("d", n, m)}::uuid, 'admin', ${900 + ((n * 37) % 400)}, ${110 + ((n * 13) % 90)}, ${600 + ((n * 29) % 300)}, ${1400 + ((n * 211) % 1800)}, 'sent', ${at(turn)})
              on conflict do nothing`);
            await tx.execute(sql`
              insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, agent_authored, ai_run_id, created_at)
              values (${id(5, n, m)}::uuid, ${id(4, n)}::uuid, 'outgoing', ${turn.body}, 'Assistant', null, ${id(5, n, m)}::uuid, true, ${id("d", n, m)}::uuid, ${at(turn)})
              on conflict (id) do nothing`);
            await tx.execute(sql`
              insert into audit_events (id, conversation_id, actor_user_id, action, details, created_at)
              values (${id("6", n, 50 + m)}::uuid, ${id(4, n)}::uuid, null, 'agent_replied', ${JSON.stringify({ runId: id("d", n, m) })}::jsonb, ${at(turn)})
              on conflict do nothing`);
          } else {
            const author = legacy && turn.from === "staff" ? staff : staffTurn(turn);
            await tx.execute(sql`
              insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, created_at)
              values (${id(5, n, m)}::uuid, ${id(4, n)}::uuid, ${turn.from === "note" ? "note" : "outgoing"}, ${turn.body}, ${author.name}, ${author.id}::uuid, ${id(5, n, m)}::uuid, ${at(turn)})
              on conflict (id) do nothing`);
          }
        }

        // Who held it and when it was closed, as the product writes them (the Overview reads resolutions from these).
        const firstStaff = thread.turns.find((turn) => turn.from === "staff");
        const holdsAt: When = firstStaff ?? first;
        const closer = owner ?? (legacy && thread.status === "resolved" ? staff : null);
        if (owner && !legacy) {
          await tx.execute(sql`
            insert into audit_events (id, conversation_id, actor_user_id, action, details, created_at)
            values (${id("6", n, 1)}::uuid, ${id(4, n)}::uuid, ${owner.id}::uuid, 'conversation_updated',
                    ${JSON.stringify({ fromStatus: "open", toStatus: "open", fromAssigneeId: null, toAssigneeId: owner.id })}::jsonb, ${after(holdsAt, firstStaff ? -1 : 20)})
            on conflict do nothing`);
        }
        if (thread.status === "resolved" && closer) {
          await tx.execute(sql`
            insert into audit_events (id, conversation_id, actor_user_id, action, details, created_at)
            values (${id("6", n, 2)}::uuid, ${id(4, n)}::uuid, ${closer.id}::uuid, 'conversation_updated',
                    ${JSON.stringify({ fromStatus: "open", toStatus: "resolved", fromAssigneeId: closer.id, toAssigneeId: closer.id })}::jsonb, ${after(last, 4 + ((n * 7) % 40))})
            on conflict do nothing`);
        }
        if (thread.agent === "handed_off") {
          await tx.execute(sql`
            insert into audit_events (id, conversation_id, actor_user_id, action, details, created_at)
            values (${id("6", n, 3)}::uuid, ${id(4, n)}::uuid, null, 'agent_handoff', ${JSON.stringify({ reason: "person_requested" })}::jsonb, ${after(last, 1)})
            on conflict do nothing`);
        }
        const tagger = owner ?? staff;
        for (const [k, tag] of (thread.tags ?? []).entries()) {
          await tx.execute(sql`
            insert into conversation_tags (conversation_id, tag, created_by, created_at)
            values (${id(4, n)}::uuid, ${tag}, ${tagger.id}::uuid, ${after(first, 6 + k)})
            on conflict do nothing`);
          await tx.execute(sql`
            insert into audit_events (id, conversation_id, actor_user_id, action, details, created_at)
            values (${id("6", n, 10 + k)}::uuid, ${id(4, n)}::uuid, ${tagger.id}::uuid, 'tag_added', ${JSON.stringify({ tag })}::jsonb, ${after(first, 6 + k)})
            on conflict do nothing`);
        }
      }

      // Drafts a colleague asked the assistant for.
      for (const [k, draft] of DRAFTS.entries()) {
        const n = ix(draft.thread);
        const turn = ALL[n]!.turns[draft.turn]!;
        const who = people[draft.by];
        const body = draft.state === "sent" ? turn.body : draft.alt!;
        const cite = sourceFor(ALL[n]!.subject);
        await tx.execute(sql`
          insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, request_id, kind, origin, state, conversation_version, policy_revision, knowledge_revision,
                               body, citations, message_ids, created_at, started_at, completed_at)
          values (${id("d", 500 + k)}::uuid, ${inbox.id}::uuid, ${id(4, n)}::uuid, ${who.id}::uuid, ${id("d", 500 + k)}::uuid, 'reply', 'staff', ${draft.state}, 1, 1, ${knowledgeRevision},
                  ${body}, ${JSON.stringify([{ chunkId: cite.chunkId, versionId: cite.versionId, title: cite.title, versionNumber: 1, page: null, quote: cite.quote }])}::jsonb,
                  ${JSON.stringify(draft.state === "sent" ? [id(5, n, draft.turn)] : [])}::jsonb, ${after(turn, -4)}, ${after(turn, -4)}, ${after(turn, -3)})
          on conflict (id) do nothing`);
      }

      // The bell.
      for (const [k, note] of NOTIFS.entries()) {
        const n = ix(note.thread);
        await tx.execute(sql`
          insert into inbox_notices (id, user_id, topic, title, body, href, actor_name, tone, created_at, read_at)
          values (${`ntc_demo${k}`}, ${people[note.to].id}, ${note.kind}, ${notificationText(note.kind, note.by)}, ${`In ${inbox.name}: ${ALL[n]!.subject}`},
                  ${`/inbox?conversation=${id(4, n)}`}, ${note.by}, ${NOTIFICATION_TONES[note.kind]},
                  ${at({ hoursAgo: note.hoursAgo })}, ${note.read ? at({ hoursAgo: Math.max(0.2, note.hoursAgo - 1) }) : sql`null`})
          on conflict (id) do nothing`);
      }
    });
    console.log(`  + ${ALL.length} Larkmoor support conversations in "${slug}", ${KB.length} knowledge sources, the team's bell`);
  } finally {
    await connection.close();
  }
}

await main();
