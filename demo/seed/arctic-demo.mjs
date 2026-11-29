// Demo only. Mounted into the Arctic image as scripts/demo-seed.mjs and run with plain `node` after
// scripts/migrate.mjs (see demo/compose.yml). The image carries no npm, tsx or source, only its
// production node_modules, so this file takes the two packages it needs from there.
//
// The demo person, an Arctic admin with the published password, in Larkmoor's organisation, then the
// calls Larkmoor held with the people on its Fennec deals. Each is shared with the organisation and
// written up by hand, because AI is off here:
//
// - This week: Velmora Logistics (Nina Hale; the floor plans wait on the NDA Velmora's legal team has
//   not signed yet), Harnwick Events (Lucas Brandt), Tessaly Clinics (Theo Marsh) and Quillbrook Foods
//   (Priya Nand). "Which deals had a meeting this week but no signed agreement?" is then Velmora
//   and Harnwick, whose NDAs are out unsigned (demo/seed/corsac-demo.ts); Tessaly and Quillbrook
//   signed theirs.
// - Last week: Orrinfield Motors (Grace Oduya), on the terms of the supply agreement that is still a
//   draft. Its NDA is signed, so whether it "has a signed agreement" depends on whether an NDA counts
//   as one; its call is kept out of the week the question asks about.
//
// Each meeting's attendees carry the deal contact's email, which is how an agent joins a meeting to its
// deal, and both people show as having joined (the roster a notetaker records). Each has the notes the demo
// person wrote up after the call, so a meeting opens on them rather than on an empty Notes tab. Transcript lines are written as plaintext, the shape an install from before transcript
// encryption has; the server seals and indexes them a minute after it starts (lib/transcript-sweep.ts).
// Times are relative to the first start, and demo/reanchor.sql keeps them so on later ones.
// Beyond those five it holds a few weeks of Larkmoor's other meetings, owned by Tamsin, Ruth and Jonah (the PEOPLE,
// MORE and UPCOMING tables below): standups, customer calls, supplier calls, interviews and 1:1s, some private or
// shared with admins only, one the notetaker was not admitted to, one nobody recorded, and the ones still to come,
// plus the glossary and what its scans found, booking links and bookings, reminders, the bell and the activity log.
// Idempotent: the people are made once, each meeting and each other row only while its own id is absent.
import { createHash } from "node:crypto";
import { hash } from "@node-rs/argon2";
import postgres from "postgres";

const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
const password = process.env.DEMO_PASSWORD;
const orgName = process.env.ORG_NAME?.trim();
if (!email || !password || !orgName || !process.env.DATABASE_URL) throw new Error("DATABASE_URL, DEMO_EMAIL, DEMO_PASSWORD and ORG_NAME are required");

// lib/tenancy.ts' orgIdForDomain: example.com is org_example_com, the organisation migrate.mjs made.
const domain = email.split("@")[1];
const orgId = "org_" + domain.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const ME = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const today = now - (now % DAY);
const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;

/**
 * A call this week at `hour` UTC: today once that hour is an hour gone, else yesterday, and on a Monday
 * morning earlier that day, so each one is over and inside this week whichever day the demo first starts
 * (only a start in Monday's first hours puts some on the Sunday).
 */
function thisWeek(hour, i) {
  let at = today + hour * HOUR;
  if (at > now - HOUR) at -= DAY;
  if (at < monday) at = Math.floor((now - (i + 1) * HOUR) / (15 * 60_000)) * 15 * 60_000;
  return new Date(at).toISOString();
}

/** lib/action-items.ts' actionItemId, so a later Enhance keeps each item's id. */
function actionItemId(text) {
  const normal = text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/[\s.!?;:,]+$/, "").trim();
  return `ai_${createHash("sha256").update(normal).digest("hex").slice(0, 12)}`;
}

const CALLS = [
  {
    id: "m_d3e000000001",
    notes: "## Where they are\nThe second warehouse opens in April: four thousand square metres, pallet racking down both long walls and a pick area in the middle.\n\n## What holds it up\nThe floor plans stay with Velmora until its legal team signs our mutual NDA. Their one question is the two-year term. Nina expects it signed by Friday.\n\n## Budget\nAbout $18,000: selective pallet racking and two hand pallet trucks. No powered trucks this year.\n\n## Next\nOffer their legal team a walkthrough of the term, and hold a designer slot next week.",
    title: "Velmora Logistics: second warehouse racking",
    startedAt: thisWeek(14, 0),
    minutes: 35,
    contact: { name: "Nina Hale", email: "nina@velmora-logistics.example" },
    lines: [
      [ME, "Thanks for making the time, Nina. Last time you said the second warehouse opens in the spring?"],
      ["Nina Hale", "April, if the landlord hands it over on time. Four thousand square metres, pallet racking down both long walls and a pick area in the middle."],
      [ME, "That's the layout we see most. Could you send the floor plan so our designer can draw the racking runs?"],
      ["Nina Hale", "That's the snag. The plans show a client's dock layout, so legal won't release them until the NDA is signed."],
      [ME, "Understood. Our mutual NDA came to you through Corsac. Has it reached the right person?"],
      ["Nina Hale", "It's with our legal team. I chased them this morning. Their only question was the two-year term."],
      [ME, "It's mutual, and two years is our standard, but I'm happy to walk them through it if that helps."],
      ["Nina Hale", "I'll offer that. I'd expect it signed by Friday."],
      [ME, "Then the moment it's back we'll get the plans to the designer, and you'll have a layout and a quote within a week."],
      ["Nina Hale", "Good. The budget is still around eighteen thousand for the racking and the handling gear."],
      [ME, "That covers selective pallet racking and a pair of hand pallet trucks. Any need for powered trucks?"],
      ["Nina Hale", "Not this year. Hand trucks are fine while the volumes build."],
      [ME, "I'll hold a design slot for next week, then, and we start as soon as the NDA lands."],
      ["Nina Hale", "Perfect. Speak then."],
    ],
    summary: {
      tldr: "Velmora's second warehouse opens in April and needs pallet racking and handling gear for about $18,000. Its floor plans stay with Velmora until its legal team signs the mutual NDA, which Nina expects by Friday.",
      decisions: [
        "Quote selective pallet racking and two hand pallet trucks; no powered trucks this year",
        "The layout and quote start once the NDA is signed and the floor plans arrive",
      ],
      actionItems: [
        ["Chase Velmora's legal team for the NDA signature", "Nina Hale"],
        ["Offer Velmora's legal team a walkthrough of the NDA's two-year term", ME],
        ["Hold a designer slot next week for the Velmora layout", ME],
      ],
      topics: ["Second warehouse", "Pallet racking", "Mutual NDA", "Floor plans", "Budget"],
    },
  },
  {
    id: "m_d3e000000002",
    notes: "## The proposal\nAbout 220 stackable chairs and six storage cages, around $15,000. Charcoal fabric on a black frame, stacking ten high on trolleys.\n\n## Before they commit\nTwo sample chairs at the venue this week. The fire officer visits next Tuesday and the count may move by twenty either way, so the price holds for 200 to 240.\n\n## Delivery\nOpening night is in six weeks. Our lead time is three, so we deliver a fortnight before.",
    title: "Harnwick Events: venue seating and storage",
    startedAt: thisWeek(11.5, 1),
    minutes: 25,
    contact: { name: "Lucas Brandt", email: "lucas@harnwick-events.example" },
    lines: [
      [ME, "Lucas, thanks for joining. You've had the proposal for the venue seating for a few days. What did the team think?"],
      ["Lucas Brandt", "They liked it. Two hundred and twenty stackable chairs and six storage cages still feels right."],
      [ME, "Good. Have you settled on a finish?"],
      ["Lucas Brandt", "Charcoal fabric on a black frame. Stacking ten high matters more than anything, the store room is tiny."],
      [ME, "The model we quoted stacks ten high on a trolley, so a stack rolls straight into a cage."],
      ["Lucas Brandt", "Could we see two samples before we commit? I want to sit on one for an hour."],
      [ME, "Of course. I'll send two to the venue this week."],
      ["Lucas Brandt", "I've put the venue plan in the chat, with the seating zones marked."],
      [ME, "Got it. Has the fire officer been round yet?"],
      ["Lucas Brandt", "Next Tuesday. The final count depends on what he says about the aisles, so give or take twenty chairs."],
      [ME, "Then we'll hold the price for two hundred to two hundred and forty, and confirm the number after his visit."],
      ["Lucas Brandt", "That works. Opening night is in six weeks, so delivery a fortnight before would be ideal."],
      [ME, "Our lead time is three weeks, so that's comfortable."],
    ],
    chat: [[7, "Lucas Brandt", "Venue plan with the seating zones: https://example.com/harnwick/venue-plan.pdf"]],
    summary: {
      tldr: "Harnwick is happy with the proposal for about 220 stackable chairs and six storage cages (around $15,000). Lucas wants two sample chairs first, and the final count waits on next Tuesday's fire officer visit.",
      decisions: [
        "Charcoal fabric on a black frame, stacking ten high on trolleys",
        "The price is held for 200 to 240 chairs until the fire officer's visit",
      ],
      actionItems: [
        ["Send two sample chairs to the Harnwick venue this week", ME],
        ["Confirm the final seat count after the fire officer's visit", "Lucas Brandt"],
        ["Plan delivery for two weeks before opening night", ME],
      ],
      topics: ["Stackable seating", "Storage cages", "Samples", "Fire officer visit", "Delivery"],
    },
  },
  {
    id: "m_d3e000000003",
    notes: "## Floor plans\nIn, now the NDA is signed. Five waiting rooms; the two at the Northgate clinic are the tight ones.\n\n## What we proposed\nVinyl beam seating along the walls (infection control: everything wipes down), with a couple of higher seats with arms in each room.\n\n## Install\nSaturdays only, one clinic a weekend, five weekends in all.\n\n## Next\nA quote and a layout for each room before the board meets in a fortnight.",
    title: "Tessaly Clinics: waiting room survey",
    startedAt: thisWeek(10, 2),
    minutes: 30,
    contact: { name: "Theo Marsh", email: "theo@tessaly-clinics.example" },
    lines: [
      [ME, "Morning, Theo. Thanks for sending the floor plans so quickly once the NDA was signed."],
      ["Theo Marsh", "No problem. They show the patient flow, so they couldn't go out before. Now they can."],
      [ME, "Our designer has been through all five waiting rooms. The two at the Northgate clinic are the tight ones."],
      ["Theo Marsh", "Those are the busiest too. Can we keep the same number of seats there?"],
      [ME, "Yes, with beam seating along the walls instead of single chairs. It makes cleaning easier as well."],
      ["Theo Marsh", "Infection control will like that. Everything has to wipe down, so vinyl, no fabric."],
      [ME, "Agreed, vinyl throughout, with a couple of higher seats with arms in each room for older patients."],
      ["Theo Marsh", "Good thinking. The other thing is that we can't close a clinic during the week."],
      [ME, "We can install on Saturdays, one clinic a weekend, so five weekends in all."],
      ["Theo Marsh", "That works. I need a quote I can take to the board, which meets in a fortnight."],
      [ME, "You'll have it well before then, with a layout for each room."],
    ],
    summary: {
      tldr: "With the NDA signed, Tessaly shared the floor plans for its five waiting rooms. Larkmoor proposes wipe-clean vinyl beam seating, installed on Saturdays one clinic at a time, and owes Theo a quote for his board, which meets in a fortnight.",
      decisions: [
        "Vinyl beam seating throughout, with higher seats with arms in each room",
        "Install on Saturdays, one clinic a weekend",
      ],
      actionItems: [
        ["Send Theo the quote and a layout for each room before the board meets", ME],
        ["Confirm infection control's sign-off on vinyl seating", "Theo Marsh"],
      ],
      topics: ["Waiting rooms", "Beam seating", "Infection control", "Weekend installs", "Board approval"],
    },
  },
  {
    id: "m_d3e000000004",
    notes: "## The proposal\nTwo sites, both cold rooms at minus twenty. Polymer shelving on stainless posts: no corrosion through the defrost cycles, mats that lift out for the dishwasher, about fifteen percent cheaper than all stainless.\n\n## Price\nJust under $32,000, installation at both sites included.\n\n## Install\nThe larger site first and the second a week later: they cannot empty both cold rooms at once.\n\n## Next\nThe final proposal to Priya before Friday's procurement review.",
    title: "Quillbrook Foods: cold room shelving proposal",
    startedAt: thisWeek(9, 3),
    minutes: 25,
    contact: { name: "Priya Nand", email: "priya@quillbrook-foods.example" },
    lines: [
      [ME, "Hi Priya. I wanted to walk you through the cold room proposal before Friday."],
      ["Priya Nand", "Thanks. Procurement wants it on Friday, so the timing's good."],
      [ME, "Two sites, both cold rooms at minus twenty. We've specified polymer shelving on stainless posts."],
      ["Priya Nand", "Why polymer rather than all stainless?"],
      [ME, "It doesn't corrode through the defrost cycles, the shelf mats lift out for the dishwasher, and it comes in about fifteen percent cheaper."],
      ["Priya Nand", "That helps. The first estimate was thirty-two thousand."],
      [ME, "This version is just under thirty-two, with installation at both sites included."],
      ["Priya Nand", "Can the second site go in after the first is done? We can't empty both cold rooms at once."],
      [ME, "Yes, a week apart. We'd do the larger site first."],
      ["Priya Nand", "Then send it over and I'll put it in front of procurement on Friday."],
    ],
    summary: {
      tldr: "Priya walked through the cold room shelving proposal for Quillbrook's two sites: polymer shelving on stainless posts, just under $32,000 installed, the second site a week after the first. Procurement reviews it on Friday.",
      decisions: [
        "Polymer shelving on stainless posts for both minus-twenty cold rooms",
        "Install the larger site first and the second a week later",
      ],
      actionItems: [
        ["Send Priya the final proposal before Friday's procurement review", ME],
        ["Take the proposal to procurement on Friday", "Priya Nand"],
      ],
      topics: ["Cold room shelving", "Polymer or stainless", "Two sites", "Procurement"],
    },
  },
  {
    id: "m_d3e000000005",
    notes: "## Scope\nAccepted: benches, racking and the tool storage wall, about $45,000.\n\n## Payment\n30% on order and 70% on completion, provided completion is signed off within a week of the install.\n\n## Install\nOne bay at a time over three weeks, so the workshop stays open.\n\n## Next\nDraft the supply agreement with these terms, for Orrinfield's managing director to sign.",
    title: "Orrinfield Motors: payment terms",
    startedAt: new Date(today - 8 * DAY + 13 * HOUR).toISOString(),
    minutes: 30,
    contact: { name: "Grace Oduya", email: "grace@orrinfield-motors.example" },
    lines: [
      [ME, "Grace, thanks for coming back so quickly on the fit-out proposal."],
      ["Grace Oduya", "We're happy with the scope: benches, racking and the tool storage wall. It's the payment terms we need to settle."],
      [ME, "Our usual is half on order and half on completion."],
      ["Grace Oduya", "Our finance director would rather thirty on order and seventy on completion. It's a big quarter for us."],
      [ME, "We can do thirty and seventy if completion is signed off within a week of the install."],
      ["Grace Oduya", "That's fair. And the workshop stays open during the install?"],
      [ME, "Yes, we'd fit one bay at a time over three weeks."],
      ["Grace Oduya", "Then put that in the supply agreement and send it to me. I'll get our managing director to sign."],
      [ME, "I'll draft it this week with the thirty-seventy terms and the bay-by-bay plan."],
    ],
    summary: {
      tldr: "Orrinfield accepts the workshop fit-out scope (about $45,000). Payment is agreed at 30% on order and 70% on completion, signed off within a week of the install, and Larkmoor is drafting the supply agreement for Orrinfield's managing director to sign.",
      decisions: ["Payment 30% on order and 70% on completion", "Install one bay at a time over three weeks while the workshop stays open"],
      actionItems: [
        ["Draft the Orrinfield supply agreement with the 30/70 terms and the bay-by-bay plan", ME, true],
        ["Have Orrinfield's managing director sign the supply agreement", "Grace Oduya"],
      ],
      topics: ["Payment terms", "Supply agreement", "Install plan"],
    },
  },
];

// ---- The rest of the fortnights: every person's views full ----------------------------------------------------------
// The five calls above are the story's spine and stay as they are. Around them Larkmoor holds the meetings a working
// company holds: standups, customer discovery and renewals, supplier calls, interviews, 1:1s, one meeting the
// notetaker was not let into, one nobody recorded, and the ones still to come. Tamsin, Ruth and Jonah each own some
// (a visitor may enter as any of them), some are shared with the organisation, with admins or kept private, and
// every one is written up by hand as the five above are. Dates are days from now (`ago` and `ahead` below), and a
// meeting held today is always already over. Nothing here is a calendar import: no event id, so the due-sweep
// never tries to send a notetaker to one that is still to come.
const PEOPLE = {
  T: { name: ME, email },
  R: { name: "Ruth Calder", email: "ruth@example.com", internal: true },
  J: { name: "Jonah Pell", email: "jonah@example.com", internal: true },
  grace: { name: "Grace Oduya", email: "grace@orrinfield-motors.example" },
  priya: { name: "Priya Nand", email: "priya@quillbrook-foods.example" },
  theo: { name: "Theo Marsh", email: "theo@tessaly-clinics.example" },
  lucas: { name: "Lucas Brandt", email: "lucas@harnwick-events.example" },
  nina: { name: "Nina Hale", email: "nina@velmora-logistics.example" },
  hana: { name: "Hana Sato", email: "hana@brennow-textiles.example" },
  owen: { name: "Owen Pryce", email: "owen@dunbeck-realty.example" },
  sofia: { name: "Sofia Lind", email: "sofia@saltmere-foods.example" },
  elena: { name: "Elena Voss", email: "elena@costalune-imports.example" },
  aisha: { name: "Aisha Bello", email: "aisha@ravelin-freight.example" },
  mateo: { name: "Mateo Ruiz", email: "mateo@pennard-academy.example" },
  dara: { name: "Dara Adeyemi", email: "dara@hollowmere-dental.example" },
  ivo: { name: "Ivo Renner", email: "ivo@ostrel-freight.example" },
  callum: { name: "Callum Ford", email: "callum@hadlow-steel.example" },
  cormac: { name: "Cormac Reyes", email: "cormac.reyes@mail.example" },
  mira: { name: "Mira Haldane", email: "mira.haldane@mail.example" },
};
const personOf = (name) => Object.values(PEOPLE).find((p) => p.name === name);

/** A time `days` ago at `hour` UTC, moved a day earlier while the meeting would not be over yet. */
function ago(days, hour, minutes) {
  let at = today - days * DAY + hour * HOUR;
  if (at + minutes * 60_000 > now - 20 * 60_000) at -= DAY;
  return new Date(at);
}
/** A time `days` from now at `hour` UTC, moved a day later while it would be less than half an hour away. */
function ahead(days, hour) {
  let at = today + days * DAY + hour * HOUR;
  if (at < now + 30 * 60_000) at += DAY;
  return new Date(at);
}
const dateOf = (d) => d.toISOString().slice(0, 10);
const meetingId = (n) => `m_d3e${String(n).padStart(9, "0")}`;

/**
 * One meeting, compactly. `by` is who owns it (T, R or J), `who` the others invited (codes of PEOPLE), `on` the
 * platform (meet, zoom, teams, or none for one held in a room), `vis` how widely it is shared. `items` are
 * [text, owner code, done, days to its due day]. `fixes` are [line, heard, term, undone] spelling corrections.
 */
const MORE = [
  { n: 6, by: "T", who: ["R", "J"], title: "Sales standup", past: [1, 9], min: 15, on: "meet", vis: "org",
    tldr: "Quick sales round: Costalune's site visit and Saltmere's quote are moving, Velmora waits on its NDA, the Harnwick sample chairs ship Thursday and order LS-2041 for Quillbrook was due today and is not confirmed.",
    decisions: ["Lock a date for the Costalune site visit today", "Courier the two Harnwick sample chairs on Thursday"],
    items: [["Book a date for the Costalune first store site visit", "R", false, 3], ["Book the courier for the Harnwick sample chairs", "J", true], ["Check the pick for order LS-2041 with the warehouse and call Priya back", "R", false, 1]],
    topics: ["Pipeline round", "Costalune site visit", "Harnwick samples", "Order LS-2041"],
    lines: [
      ["T", "Morning. Quick round: what is moving today and what is stuck."],
      ["R", "Costalune wants a site visit at their first store next week, so I will lock a date today. Saltmere's quote for the dry store went out on Friday."],
      ["T", "Velmora is still waiting on its NDA. Nina expects it signed Friday, so no layout work until then."],
      ["J", "The Harnwick sample chairs need to reach the venue this week. We have two in the demo bay."],
      ["T", "Good. Can you book the courier today?"],
      ["J", "Done, Thursday morning."],
      ["R", "One problem. Order LS-2041 for Quillbrook was due today and the warehouse has not confirmed the pick."],
      ["T", "Please chase it first thing and call Priya back before lunch."] ] },
  { n: 7, by: "T", who: ["R", "J"], title: "Sales standup", past: [8, 9], min: 15, on: "meet", vis: "org",
    tldr: "Standup on the week's quotes: Orrinfield's payment terms are in the draft agreement, Dunbeck and Harnwick are new enquiries to qualify, and Jonah asks that every quote carries an install date window.",
    decisions: ["Every quote from now on states an install date window", "Orrinfield's agreement is drafted with the 30/70 terms"],
    items: [["Add an install date window to the quote template", "J", true], ["Send the Orrinfield supply agreement draft to Grace", "T", true, 2]],
    topics: ["Quotes in flight", "Orrinfield agreement", "Quote template"],
    lines: [
      ["T", "Orrinfield first. Grace agreed thirty on order and seventy on completion, so the agreement is being drafted today."],
      ["R", "Dunbeck and Harnwick both enquired in the last two days. I will qualify them on the phone this week."],
      ["J", "Can we put an install date window on every quote? Twice this month a customer assumed we could start the next day."],
      ["T", "Yes. Add it to the template and I will check the next three quotes myself."],
      ["J", "I will do it this morning."],
      ["R", "Nothing else from me."] ] },
  { n: 8, by: "T", who: ["R", "J"], title: "Sales standup", past: [15, 9], min: 15, on: "meet", vis: "org",
    tldr: "Standup after a slow week: two quotes waiting on customers, Quillbrook's survey booked for both sites, and a reminder to chase unsigned paper before month end.",
    decisions: ["Chase every unsigned NDA by Thursday", "Survey Quillbrook's two sites on consecutive days"],
    items: [["Chase the open quotes with Orrinfield and Quillbrook", "R", true], ["Book the Quillbrook surveys for both sites", "J", true]],
    topics: ["Quotes waiting", "Quillbrook survey", "Unsigned paper"],
    lines: [
      ["T", "Two quotes are waiting on customers. Ruth, which ones are you chasing?"],
      ["R", "Orrinfield and Quillbrook. Orrinfield is on payment terms and Quillbrook is waiting for our survey."],
      ["J", "Quillbrook's survey is booked, the larger site on Tuesday and the second on Wednesday."],
      ["T", "Good. Also, every unsigned NDA gets a nudge before Thursday. Paper that sits becomes a deal that cools."],
      ["R", "I will go through the list this afternoon."] ] },
  { n: 9, by: "T", who: ["nina"], title: "Velmora Logistics: second warehouse discovery", past: [5, 10], min: 25, on: "zoom", vis: "org",
    tldr: "First call with Velmora about the second warehouse opening in the spring. Selective pallet racking down both long walls, a rough budget of $18,000, and a mutual NDA to be sent before floor plans are shared.",
    decisions: ["Send a mutual NDA through Corsac before Velmora shares the floor plans", "Quote selective pallet racking and hand pallet trucks"],
    items: [["Send Velmora the mutual NDA through Corsac", "T", true, 1], ["Ask Velmora's legal team who signs", "nina", true], ["Draft an outline racking layout from the dimensions Nina gave", "J", true]],
    topics: ["Second warehouse", "Selective racking", "Mutual NDA", "Budget"],
    lines: [
      ["T", "Nina, thanks for the enquiry from Vel Mora. Tell me about the second warehouse."],
      ["nina", "We open in the spring. Four thousand square metres, a loading dock on the east side and pallets two metres tall at most."],
      ["T", "Is it all full pallets, or is there a pick area too?"],
      ["nina", "Both. Full pallets along the walls and a pick area in the middle for the smaller orders."],
      ["T", "Then selective racking down the walls and open shelving in the middle. Have you set a budget?"],
      ["nina", "Around eighteen thousand for racking and handling, but I cannot commit until my director has seen a layout."],
      ["T", "For a layout we need your floor plans. Is there a reason you might not share them?"],
      ["nina", "They show a client's dock layout, so legal will want an NDA first."],
      ["T", "That is fine. I will send a mutual one through Corsac today."] ],
    fixes: [[0, "Vel Mora", "Velmora", false]] },
  { n: 10, by: "T", who: ["J", "priya"], title: "Quillbrook Foods: cold room survey debrief", past: [12, 10], min: 30, on: "teams", vis: "org",
    tldr: "Debrief on the survey of Quillbrook's two cold rooms. Both are minus twenty, so shelving has to survive the defrost cycles. Stainless is the safe choice but costly, and polymer on stainless posts will be priced as the alternative.",
    decisions: ["Price polymer shelving on stainless posts beside the all stainless option", "Install the two sites a week apart, never together"],
    items: [["Price both shelving options for the two cold rooms", "T", true, 3], ["Send Jonah the cold room door widths", "priya", true], ["Check the delivery slot restrictions at the larger site", "J", true]],
    topics: ["Cold room survey", "Polymer or stainless", "Defrost cycles", "Install sequence"],
    lines: [
      ["J", "We measured both of Quill brook's cold rooms. The larger one has a door only nine hundred millimetres wide, so long shelves go in as parts."],
      ["priya", "That is the old site. The newer one has a roller door."],
      ["T", "The bigger question is material. At minus twenty with defrost cycles, what has failed for you before?"],
      ["priya", "Painted steel. It flaked within two years and the inspectors noticed."],
      ["T", "Then all stainless is the safe answer, though polymer shelves on stainless posts are cheaper and do not corrode. I will price both."],
      ["priya", "Please. Procurement likes a comparison."],
      ["J", "We cannot empty both rooms at once, so I would install a week apart."],
      ["priya", "That is exactly what operations asked for."],
      ["T", "I will have both prices to you by Friday."] ],
    fixes: [[0, "Quill brook", "Quillbrook", false]] },
  { n: 11, by: "T", who: ["theo"], title: "Tessaly Clinics: first call", past: [3, 11], min: 25, on: "meet", vis: "org",
    tldr: "First call with Tessaly Clinics about refitting five waiting rooms. Everything must wipe down, installs cannot close a clinic in the week, and the floor plans are held back until an NDA is signed.",
    decisions: ["Send a mutual NDA before the floor plans are shared", "Plan the install for weekends"],
    items: [["Send Tessaly the mutual NDA through Corsac", "T", true, 1], ["Ask infection control for the cleaning standard", "theo", true, 5]],
    topics: ["Waiting rooms", "Infection control", "NDA", "Weekend installs"],
    lines: [
      ["T", "Theo, Tess Ally has five waiting rooms to refit. What is the brief?"],
      ["theo", "More seats in less space, and everything has to wipe down. Infection control reviews every item."],
      ["T", "Do you have floor plans I can look at?"],
      ["theo", "I do, but they show how patients move through each clinic, so our governance team wants an NDA first."],
      ["T", "Understood. I will send a mutual NDA today."],
      ["theo", "Good. One more thing, we cannot close a clinic on a weekday."],
      ["T", "Then we install on weekends, one clinic at a time."] ],
    fixes: [[0, "Tess Ally", "Tessaly", true]] },
  { n: 12, by: "T", who: ["lucas"], title: "Harnwick Events: venue seating brief", past: [6, 15], min: 20, on: "zoom", vis: "org",
    tldr: "Lucas briefed Larkmoor on the new venue: about 220 stackable chairs, six storage cages, a tiny store room and opening night in six weeks. A proposal will follow within the week.",
    decisions: ["Propose stacking chairs on trolleys so a stack rolls into a cage", "Aim for delivery two weeks before opening night"],
    items: [["Send Lucas the seating and storage proposal", "T", true, 3], ["Share the venue plan with the seating zones marked", "lucas", true]],
    topics: ["Venue seating", "Stackable chairs", "Storage cages", "Opening night"],
    lines: [
      ["lucas", "The venue opens in six weeks and the store room is tiny, so whatever we buy has to stack."],
      ["T", "How many seats are we talking about?"],
      ["lucas", "About two hundred and twenty, plus cages to keep them in."],
      ["T", "Stacking ten high on trolleys is the answer. A stack rolls straight into a cage."],
      ["lucas", "That sounds right. Can you put a proposal together?"],
      ["T", "By the end of the week, with finishes to choose from."] ] },
  { n: 13, by: "T", who: ["grace", "J"], title: "Orrinfield Motors: workshop survey", past: [28, 10], min: 45, on: "teams", vis: "org",
    tldr: "Survey of Orrinfield's service workshop with Grace. Three bays need benches and racking, the back wall suits a tool storage wall, and the workshop must stay open during the fit-out.",
    decisions: ["Fit out one bay at a time so the workshop stays open", "Propose a tool storage wall on the back wall"],
    items: [["Measure the three bays and the back wall", "J", true], ["Send the fit-out proposal with three finish options", "T", true, 5]],
    topics: ["Workshop survey", "Benches", "Tool storage wall", "Staying open"],
    lines: [
      ["grace", "We have three bays. Each needs benches and racking, and the back wall is wasted space."],
      ["J", "The back wall is good for a tool storage wall, floor to ceiling, with a bay of pegboard for the hand tools."],
      ["grace", "We cannot close during the fit-out. Customers expect their cars on time."],
      ["T", "Then we work one bay at a time. Jonah will plan it so two bays are always open."],
      ["grace", "That would work."],
      ["T", "I will send a proposal with three finish options by the end of next week."] ] },
  { n: 14, by: "T", who: ["grace"], title: "Orrinfield Motors: fit-out proposal review", past: [22, 11], min: 30, on: "meet", vis: "org",
    tldr: "Grace reviewed the workshop fit-out proposal of about $45,000. Scope is accepted, and the open question is payment terms, which her finance director wants to move away from half and half.",
    decisions: ["Scope accepted: benches, racking and the tool storage wall", "Payment terms to be settled on a follow-up call"],
    items: [["Hold a follow-up call on payment terms", "T", true, 12], ["Ask Orrinfield's finance director for their preferred split", "grace", true, 7]],
    topics: ["Proposal review", "Scope", "Payment terms"],
    lines: [
      ["grace", "I have been through the proposal with the team. We are happy with the scope."],
      ["T", "Good. Is anything missing?"],
      ["grace", "No, but about forty-five thousand is a big number for one quarter and finance wants to talk about payment."],
      ["T", "We can talk about that. What does your finance director prefer?"],
      ["grace", "I need to ask. I will come back to you with a split."],
      ["T", "Let us book a call as soon as you have it."] ] },
  { n: 15, by: "T", who: ["R", "J"], title: "Weekly pipeline review", past: [3, 12], min: 40, on: "meet", vis: "admins",
    tldr: "Pipeline review of every open deal. Orrinfield is about to sign, Quillbrook waits on a quote, Tessaly and Velmora wait on NDAs, and Ruth's smaller deals need site visits to move.",
    decisions: ["Treat Velmora as stalled until the NDA is signed", "Ruth books site visits for Costalune and Ravelin this week"],
    items: [["Update the forecast with Orrinfield as a probable close this month", "T", true], ["Book site visits for Costalune and Ravelin", "R", false, 4], ["List the install crews free in December", "J", false, 5]],
    topics: ["Forecast", "Orrinfield", "Stalled deals", "Site visits", "December capacity"],
    lines: [
      ["T", "Let us go deal by deal. Orrinfield first."],
      ["R", "Terms agreed, agreement in draft, Grace is getting her managing director to sign. I would call it probable this month."],
      ["T", "Quillbrook?"],
      ["R", "Waiting on our quote, and procurement meets at the end of next week."],
      ["J", "On the install side, December is already filling up. If Quillbrook and Orrinfield both land we need crews early."],
      ["T", "Velmora and Tessaly?"],
      ["R", "Both stalled on NDAs, which went out this week. I would not forecast either until they are signed."],
      ["T", "Agreed. Ruth, your smaller ones?"],
      ["R", "Costalune and Ravelin both need a site visit before they will commit. I will book them this week."] ] },
  { n: 16, by: "T", who: ["R"], title: "Tamsin and Ruth 1:1", past: [3, 16], min: 30, on: "meet", vis: "private",
    tldr: "Regular 1:1 on workload and development. Ruth is stretched across eight open accounts, wants to take on a customer success checklist, and asks for time to shadow a survey.",
    decisions: ["Ruth gets half a day to shadow Jonah on a survey", "Customer success checklist to be drafted by Ruth"],
    items: [["Draft the customer success checklist", "R", false, 10], ["Agree a survey for Ruth to shadow with Jonah", "T", true, 4]],
    topics: ["Workload", "Development", "Customer success checklist"],
    lines: [
      ["T", "How is the load? You have eight open accounts."],
      ["R", "Heavy but manageable. Costalune is taking more of my time than it should."],
      ["T", "Let us look at which of them can wait. Anything you want to change?"],
      ["R", "I would like a checklist for customer success so every account gets the same attention after the install."],
      ["T", "Yes, draft it and I will review it. What else?"],
      ["R", "I want to shadow a survey. I quote what I have not seen."],
      ["T", "Good idea. I will ask Jonah." ] ] },
  { n: 17, by: "T", who: ["J"], title: "Tamsin and Jonah 1:1", past: [10, 16], min: 30, on: "meet", vis: "private",
    tldr: "1:1 on operations capacity. Jonah wants an installer hire before January, wants a second van, and raised that two crews are single points of failure.",
    decisions: ["Open an installer role this month", "Defer the second van until the January numbers"],
    items: [["Write the installer job description", "J", true, 3], ["Review van costs against January's forecast", "T", false, 14]],
    topics: ["Capacity", "Hiring", "Van", "Crew resilience"],
    lines: [
      ["J", "I need another installer. Two crews are one illness away from a missed date."],
      ["T", "Agreed. Can you write the job description this week?"],
      ["J", "Yes. I also think we need a second van before January."],
      ["T", "Show me the cost against the forecast first. Let us decide when the January numbers are in."],
      ["J", "Fair enough."] ] },
  { n: 18, by: "T", who: ["R", "J"], title: "Quarterly planning: Q1 range and pricing", past: [9, 13], min: 50, on: "zoom", vis: "org",
    tldr: "Quarterly planning on the range and prices for the first quarter: more polymer shelving, a standard office package for small firms, and a price review on powder coated racking after the steel increase.",
    decisions: ["Launch a standard office package for firms of up to 25 desks", "Review powder coated racking prices when the new steel price is confirmed", "Stock more polymer shelving for food customers"],
    items: [["Draft the office package contents and price", "R", false, 12], ["Get the new steel price from the supplier", "J", true, 5], ["Price the stock buy for polymer shelving", "T", false, 10]],
    topics: ["Q1 range", "Office package", "Steel price", "Polymer shelving", "Stock"],
    lines: [
      ["T", "Three things today: the range, the price of steel, and what we stock."],
      ["R", "Dunbeck's enquiry and two before it all asked for a bundle. A standard office package for up to twenty-five desks would save me a quote each time."],
      ["T", "Agreed. Ruth, draft contents and a price."],
      ["J", "Steel is up again. If it holds, powder coated racking has to rise about six percent."],
      ["T", "Get the number in writing from Hadlow and we will decide."],
      ["J", "I will ask for it this week."],
      ["R", "Food customers are asking for polymer shelving more and more. Quillbrook is the next one."],
      ["T", "Then we stock more of it. I will price the buy."] ] },
  { n: 19, by: "R", who: ["hana"], title: "Brennow Textiles: annual supply agreement", past: [26, 14], min: 30, on: "zoom", vis: "org",
    tldr: "Ruth and Hana agreed the annual supply agreement for Brennow's three sites: a fixed price list for the year, a standing monthly order for consumables and the right to add sites at the same prices.",
    decisions: ["Fixed price list for twelve months", "A standing monthly consumables order with quarterly review", "New sites may be added at the same prices"],
    items: [["Send the agreement for signature through Corsac", "R", true, 2], ["Share Brennow's three delivery addresses", "hana", true]],
    topics: ["Annual agreement", "Price list", "Standing order", "New sites"],
    lines: [
      ["R", "Hana, thanks for joining. We have the price list for Bren oh for the year. Does it work for your three sites?"],
      ["hana", "Yes, as long as the prices hold for twelve months. We got burned last year by a mid-year increase."],
      ["R", "Fixed for twelve months. If you add a site it joins at the same prices."],
      ["hana", "Good. And the standing order for consumables?"],
      ["R", "Monthly, reviewed each quarter so it never drifts."],
      ["hana", "Then send it over and I will get it signed."],
      ["R", "It goes out through Corsac today."] ],
    fixes: [[0, "Bren oh", "Brennow", false]] },
  { n: 20, by: "R", who: ["sofia"], title: "Saltmere Foods: dry store shelving quote", past: [3, 14], min: 20, on: "zoom", vis: "org",
    tldr: "Ruth walked Sofia through the quote for twelve bays of boltless shelving for Saltmere's dry store. Two hundred and fifty kilograms a shelf is enough, installation fits a quiet Sunday, and Sofia needs a decision from her operations manager.",
    decisions: ["Twelve bays of boltless shelving at 250 kg a shelf", "Install on a Sunday while the dry store is quiet"],
    items: [["Confirm Sunday install slots for Saltmere", "R", false, 2], ["Get the operations manager's sign-off on the quote", "sofia", false, 5]],
    topics: ["Dry store", "Boltless shelving", "Load rating", "Sunday install"],
    lines: [
      ["R", "Sofia, here is the quote for the twelve bays. Anything you want to change?"],
      ["sofia", "Is two hundred and fifty kilograms a shelf enough? We store sacks of flour."],
      ["R", "Yes, and the sacks sit flat so the load is spread evenly."],
      ["sofia", "Good. How long is the install?"],
      ["R", "One day, and a Sunday suits us if the dry store is quiet."],
      ["sofia", "It is. I need my operations manager to sign off, then I can confirm."] ] },
  { n: 21, by: "R", who: ["owen"], title: "Dunbeck Realty: office move package", past: [2, 10], min: 25, on: "meet", vis: "org",
    tldr: "Owen's office moves in June with about 20 desks. Ruth presented the office furniture package, Owen asked for a mixed layout with four meeting pods, and a revised price list follows.",
    decisions: ["Quote twenty desks plus four meeting pods", "Delivery in the second week of June"],
    items: [["Send Owen the revised office package price list", "R", false, 2], ["Share Dunbeck's floor plan for the new office", "owen", false, 4]],
    topics: ["Office move", "Desk layout", "Meeting pods", "June delivery"],
    lines: [
      ["R", "Owen, I sent the brochure, did the package make sense?"],
      ["owen", "Mostly. We want twenty desks but four meeting pods as well, not an open plan."],
      ["R", "We can do that. The pods are a separate item on the price list."],
      ["owen", "And delivery? We get the keys in the first week of June."],
      ["R", "Then delivery in the second week works. Send me the floor plan and I will place everything."],
      ["owen", "I will send it once the landlord confirms the layout."] ] },
  { n: 22, by: "R", who: ["elena"], title: "Costalune Imports: three-store supply contract", past: [1, 16], min: 30, on: "teams", vis: "org", shared: ["T"],
    tldr: "Elena described Costalune's plan for a supply contract across three stores: the same shelving and display fixtures in each, rolled out store by store. A site visit to the first store comes first.",
    decisions: ["Start with a site visit to the first store", "One fixture set for all three stores to keep the price down"],
    items: [["Book the site visit to Costalune's first store", "R", false, 3], ["Send the fixture catalogue", "R", true], ["Share the store dimensions", "elena", false, 5]],
    topics: ["Supply contract", "Three stores", "Fixture set", "Site visit"],
    lines: [
      ["elena", "We are opening three stores over the next year and want one supplier for all the fixtures."],
      ["R", "One set of shelving and display fixtures in each store keeps the price down and the stores consistent."],
      ["elena", "That is the idea. Do you do the install as well?"],
      ["R", "Yes, store by store as each one opens."],
      ["elena", "Then the next step is a visit to the first store."],
      ["R", "I will book it and bring Jonah, who plans the installs."] ] },
  { n: 23, by: "R", who: ["aisha", "J"], title: "Ravelin Freight: depot racking walk-through", past: [2, 15], min: 35, on: "teams", vis: "org",
    tldr: "Walk-through of Ravelin's new depot with Aisha. Wide aisle selective racking for mixed pallets, a mezzanine for small parts, and a question over the floor loading that Ravelin's landlord must answer.",
    decisions: ["Wide aisle selective racking for the main hall", "Ask the landlord for the floor loading before any quote"],
    items: [["Get the floor loading figures from Ravelin's landlord", "aisha", false, 6], ["Draft a racking layout with a mezzanine option", "J", false, 7]],
    topics: ["Depot racking", "Wide aisle", "Mezzanine", "Floor loading"],
    lines: [
      ["aisha", "The depot is twice the size of the old one. Mixed pallets, and a lot of small parts."],
      ["J", "Wide aisle selective racking for the pallets and a mezzanine for the small parts would make the best use of the height."],
      ["aisha", "How much weight does the floor take? That is what worries me."],
      ["J", "We need the landlord's figure before we can quote. Mezzanines and full racking load the slab a lot."],
      ["aisha", "I will ask the landlord this week."],
      ["R", "Then we draft a layout as soon as you have the numbers."] ] },
  { n: 24, by: "R", who: ["mateo"], title: "Pennard Academy: classroom refit", past: [4, 9.5], min: 20, on: "meet", vis: "org",
    tldr: "Mateo needs desks and storage for two classrooms by the start of term. Height adjustable desks, lockable cupboards, and a budget set by the governors' next meeting.",
    decisions: ["Quote height adjustable desks for two classrooms", "Include lockable storage cupboards"],
    items: [["Send Mateo a quote for two classrooms", "R", true, 4], ["Check the governors' meeting date", "mateo", true, 3]],
    topics: ["Classroom refit", "Adjustable desks", "Lockable storage", "Governors"],
    lines: [
      ["mateo", "We are refitting two classrooms for the start of term. Desks that adjust, because the age range is wide."],
      ["R", "Height adjustable desks are standard for us. What about storage?"],
      ["mateo", "Lockable cupboards, one per pair of desks."],
      ["R", "I will quote both. When do the governors decide the budget?"],
      ["mateo", "The first week of next month."] ] },
  { n: 25, by: "R", who: ["J"], title: "Customer success weekly", past: [3, 8.5], min: 25, on: "meet", vis: "org", shared: ["T"], share: true,
    tldr: "Weekly look at the customers Larkmoor has already fitted out: Orrinfield asks about maintenance, Brennow's quarterly consumables review is due, and every account gets a call within a month of install.",
    decisions: ["Every account gets a call within a month of install", "Brennow's consumables review moves forward a week"],
    items: [["Ring every account fitted in the last two months", "R", false, 7], ["Move Brennow's consumables review forward a week", "R", true, 2]],
    topics: ["Customer success", "Brennow review", "Maintenance", "After install calls"],
    lines: [
      ["R", "Brennow's quarterly consumables review is due and Hana has been asking about delivery windows."],
      ["J", "Move it forward a week so we can fold the new delivery slots in."],
      ["R", "Agreed. Orrinfield asked about maintenance, and I realised we never call after an install. We should."],
      ["J", "A call a month after, every account. I will help you set it up."],
      ["R", "Then we know about a problem before the customer has to chase us."] ] },
  { n: 26, by: "R", who: ["J"], title: "Order LS-2041 delay: warehouse huddle", past: [1, 15.5], min: 15, on: "meet", vis: "org",
    tldr: "Short huddle on order LS-2041 for Quillbrook, late by a day. The stainless posts are on the dock, the polymer shelf mats arrive tomorrow, and the order ships as one delivery.",
    decisions: ["Ship LS-2041 as one delivery when the mats arrive tomorrow", "Ruth tells Priya today"],
    items: [["Call Priya with the new delivery day for LS-2041", "R", false, 1], ["Confirm the shelf mats' arrival with the supplier", "J", true]],
    topics: ["Order LS-2041", "Delivery", "Shelf mats"],
    lines: [
      ["J", "I checked with the warehouse. The stainless posts are on the dock but the shelf mats are on a lorry that arrives tomorrow."],
      ["R", "Can we ship what we have and send the mats later?"],
      ["J", "It would mean two deliveries and a second visit for the installers. I would wait for the mats."],
      ["R", "Then I will tell Priya it ships tomorrow as one delivery."],
      ["J", "That is the honest answer."] ] },
  { n: 27, by: "J", who: ["R"], title: "Operations standup", past: [1, 8.5], min: 10, on: "meet", vis: "org",
    tldr: "Operations round: the Harnwick sample chairs go out Thursday, the Quillbrook posts are on the dock, and the Orrinfield install plan needs a second crew in week two.",
    decisions: ["Second crew for the Orrinfield install in week two"],
    items: [["Assign a second crew to the Orrinfield install", "J", true], ["Check the Harnwick sample chairs for marks before they leave", "R", true]],
    topics: ["Operations round", "Orrinfield install", "Samples", "Dock"],
    lines: [
      ["J", "Dock first. The Quillbrook posts arrived, the mats come tomorrow."],
      ["R", "Harnwick samples go on Thursday. I will check the chairs for marks first."],
      ["J", "Orrinfield week two needs a second crew, otherwise we run one bay late."],
      ["R", "Then book one now."],
      ["J", "Done."] ] },
  { n: 28, by: "J", who: ["T"], title: "Operations standup", past: [2, 8.5], min: 10, on: "meet", vis: "org",
    tldr: "Short operations round: the Hadlow delivery slipped a day, one van is in for service, and Jonah asks for sign-off on a weekend install for Tessaly.",
    decisions: ["Weekend installs for Tessaly are approved", "One van is serviced this week"],
    items: [["Rebook the Hadlow delivery slot", "J", true], ["Approve the weekend install rota for Tessaly", "T", true]],
    topics: ["Deliveries", "Van service", "Tessaly weekends"],
    lines: [
      ["J", "The Hadlow delivery slipped a day. I will rebook the slot."],
      ["T", "Any effect on installs?"],
      ["J", "None this week. One van is in for service on Thursday."],
      ["J", "I need your approval for Saturday installs for Tessaly, one clinic a weekend."],
      ["T", "Approved. Pay the weekend rate."] ] },
  { n: 29, by: "J", who: ["T"], title: "Operations standup", past: [8, 8.5], min: 10, on: "meet", vis: "org",
    tldr: "Operations round: the demo bay is cleared for the sample chairs, two installs finished on time, and the loading dock needs a repaired ramp.",
    decisions: ["Repair the dock ramp this week"],
    items: [["Book the dock ramp repair", "J", true]],
    topics: ["Demo bay", "Installs", "Dock ramp"],
    lines: [
      ["J", "Two installs finished on time. The demo bay is cleared for the sample chairs."],
      ["T", "Good. Anything blocking you?"],
      ["J", "The dock ramp is cracked. A pallet truck caught it yesterday."],
      ["T", "Book the repair this week."] ] },
  { n: 30, by: "J", who: ["callum"], title: "Hadlow Steel: replacement uprights", past: [1, 17], min: 20, on: "zoom", vis: "org",
    tldr: "Jonah asked Hadlow Steel for replacement uprights after two of the twelve in Brennow's delivery arrived bent at the base plate. Hadlow agreed to ship two within two working days and asked for photographs to settle whether it was a bad batch.",
    decisions: ["Hadlow ships two replacement uprights within two working days", "Larkmoor sends photographs and batch numbers so the cause can be settled"],
    items: [["Send Hadlow photographs and batch numbers for the bent uprights", "J", true, 1], ["Confirm the delivery date for the replacement uprights", "callum", false, 2]],
    topics: ["Replacement uprights", "Batch fault", "Delivery date", "Photographs"],
    lines: [
      ["J", "Callum, two of the twelve uprights in this morning's delivery to a customer were bent at the base plate. We think it is the batch, not the handling."],
      ["callum", "Send me photographs and the batch numbers and I will check against the mill."],
      ["J", "I will send them today. Can you ship two replacements in the meantime?"],
      ["callum", "Two working days. I will confirm the day once the truck is booked."],
      ["J", "That works. If it is the batch, I expect it to be on Had low's account."],
      ["callum", "If it is the mill, it is. I will tell you when I know."] ],
    fixes: [[4, "Had low", "Hadlow", false]] },
  { n: 31, by: "J", who: ["ivo"], title: "Ostrel Freight: delivery schedule", past: [5, 13], min: 15, on: "meet", vis: "org",
    tldr: "Jonah and Ivo set the delivery schedule for the month: pallets to the Ostrel depot on Fridays, a one hour window, and a standing contact for late changes.",
    decisions: ["Friday morning deliveries to the Ostrel depot", "One hour window with a phone call if either side is late"],
    items: [["Send Ostrel the first four Friday slots", "J", true], ["Confirm a contact for late changes", "ivo", true]],
    topics: ["Delivery schedule", "Friday slots", "Late changes"],
    lines: [
      ["ivo", "Fridays work best at the depot. Mornings, before the trucks come in."],
      ["J", "Then Fridays between eight and nine, a one hour window."],
      ["ivo", "And if we are late, who do we call?"],
      ["J", "Me. I will send you the number and the first four slots today."] ] },
  { n: 32, by: "J", who: ["grace"], title: "Orrinfield Motors: bay by bay install plan", past: [3, 9], min: 25, on: "meet", vis: "org",
    tldr: "Jonah took Grace through the three week install plan: one bay at a time, a second crew in week two, and the tool storage wall last so the workshop keeps its tools until the end.",
    decisions: ["Bay one first, tool storage wall last", "Workshop stays open throughout"],
    items: [["Send Grace the dated install plan", "J", true, 1], ["Name the person who signs off completion", "grace", false, 4]],
    topics: ["Install plan", "Bay by bay", "Tool storage wall", "Sign-off"],
    lines: [
      ["J", "Here is the plan. Bay one in the first week, bay two in the second with a second crew, bay three in the third."],
      ["grace", "And the tool wall?"],
      ["J", "Last, so your technicians keep their tools in the old place until the end."],
      ["grace", "Perfect. Who signs off completion? Our terms depend on it."],
      ["J", "Someone you name. A week after the last bay."],
      ["grace", "I will tell you by Friday."] ] },
  { n: 33, by: "J", who: ["T", "R"], title: "Warehouse safety review", past: [11, 11], min: 30, on: "zoom", vis: "org",
    tldr: "Quarterly safety review of the warehouse and the install crews: the dock ramp, racking inspection dates, manual handling refreshers and a near miss with a pallet truck.",
    decisions: ["Refresher manual handling course for all crews before January", "Racking inspection log kept on the shared drive"],
    items: [["Book the manual handling refresher", "J", true, 14], ["Start the racking inspection log", "R", true, 7]],
    topics: ["Safety", "Racking inspection", "Manual handling", "Near miss"],
    lines: [
      ["J", "One near miss this quarter. A pallet truck clipped the dock ramp, no one hurt."],
      ["T", "Has the ramp been fixed?"],
      ["J", "Booked for next week. I also want a refresher on manual handling for all crews."],
      ["R", "Can I start a racking inspection log? We sell inspections but never write ours down."],
      ["T", "Yes. Both, please."] ] },
  { n: 34, by: "J", who: ["priya"], title: "Quillbrook Foods: install planning", past: [5, 15], min: 25, on: "teams", vis: "org",
    tldr: "Jonah planned the two cold room installs with Priya: the larger site first, a week apart, with the cold room emptied and held at plus five for a day each.",
    decisions: ["Larger site first, second a week later", "Each cold room is emptied and held at plus five for the install day"],
    items: [["Agree the install dates with Quillbrook operations", "priya", false, 5], ["Plan crew and van for the two install days", "J", true, 4]],
    topics: ["Cold room install", "Sequencing", "Temperature hold", "Crew plan"],
    lines: [
      ["J", "The larger site goes first. Can you empty the cold room for a day?"],
      ["priya", "We can hold it at plus five for a day, no more. Anything longer risks the stock."],
      ["J", "One day is enough for the posts and the first shelf levels. The rest follows the next morning."],
      ["priya", "And the second site a week after?"],
      ["J", "Yes. I will send you dates once your procurement review is done."] ] },
  { n: 35, by: "J", who: ["cormac"], title: "Installer interview: Cormac Reyes", past: [4, 11], min: 40, on: "meet", vis: "private",
    tldr: "First interview for the installer role. Cormac has six years fitting racking and shelving, holds a forklift licence and can start in January. Strong on practical questions, lighter on customer communication.",
    decisions: ["Invite Cormac to a paid trial day on a live install"],
    items: [["Arrange a trial day for Cormac", "J", false, 6], ["Send Cormac the role details", "J", true]],
    topics: ["Installer role", "Experience", "Trial day"],
    lines: [
      ["J", "Cormac, tell me about your last racking job."],
      ["cormac", "Six years with a firm that fitted warehouses. Selective racking mostly, some mezzanines."],
      ["J", "What would you do if an upright arrived bent?"],
      ["cormac", "Stop, photograph it, report it. Never use it, even if it looks fine."],
      ["J", "And how do you talk to a customer when an install runs late?"],
      ["cormac", "Honestly. I would tell the lead so they can ring ahead."] ] },
  { n: 36, by: "J", who: ["mira"], title: "Installer interview: Mira Haldane", past: [3, 15], min: 40, on: "meet", vis: "private",
    tldr: "Second interview for the installer role. Mira has managed install crews, is strong with customers, and has less hands-on racking experience.",
    decisions: ["Consider Mira for a crew lead role rather than an installer role"],
    items: [["Compare Cormac and Mira with Tamsin", "J", false, 5]],
    topics: ["Installer role", "Crew lead", "Customer skills"],
    lines: [
      ["J", "Mira, what does a good install day look like for you?"],
      ["mira", "Everything on the van the night before, a call to the customer at eight, and a handover walk-round at the end."],
      ["J", "And on the racking side?"],
      ["mira", "I have led crews but I would want a week with someone experienced on the technical side."],
      ["J", "That is honest. Would a lead role suit you better?"],
      ["mira", "It might."] ] },
  { n: 37, by: "T", who: ["priya"], title: "Quillbrook Foods: larger site walk-through", past: [14, 9], min: 30, on: "teams", vis: "org", status: "failed",
    failureReason: "The host did not admit the notetaker before the waiting room timed out.", failureCode: "admission_timeout" },
  { n: 38, by: "J", who: ["callum"], title: "Hadlow Steel: introduction", past: [16, 14], min: 30, on: "zoom", vis: "org", status: "not_recorded" },
];

/** Meetings still to come: on the books with their invitees, no notetaker sent yet, nothing written. */
const UPCOMING = [
  { n: 39, by: "T", who: ["R", "J"], title: "Sales standup", ahead: [6, 9], min: 15, on: "meet", vis: "org" },
  { n: 40, by: "R", who: ["hana", "J"], title: "Brennow Textiles: damaged uprights, replacement plan", ahead: [1, 10], min: 30, on: "meet", vis: "org", respond: { hana: "accepted", J: "accepted" } },
  { n: 41, by: "T", who: ["nina", "J"], title: "Velmora Logistics: layout and quote review", ahead: [4, 14], min: 45, on: "zoom", vis: "org", respond: { nina: "tentative", J: "accepted" } },
  { n: 42, by: "T", who: ["priya"], title: "Quillbrook Foods: procurement outcome", ahead: [3, 15], min: 20, on: "meet", vis: "org", respond: { priya: "accepted" } },
  { n: 43, by: "T", who: ["theo", "R"], title: "Tessaly Clinics: board pack walk-through", ahead: [5, 11], min: 30, on: "teams", vis: "org", respond: { theo: "needsAction", R: "accepted" } },
  { n: 44, by: "T", who: ["lucas", "R"], title: "Harnwick Events: final seat count after the fire officer", ahead: [8, 10], min: 20, on: "zoom", vis: "org", respond: { lucas: "needsAction" } },
  { n: 45, by: "R", who: ["dara", "T"], title: "Hollowmere Dental: discovery call (NDA first)", ahead: [2, 13], min: 30, on: "zoom", vis: "org", respond: { dara: "accepted", T: "accepted" } },
  { n: 46, by: "R", who: ["elena", "J"], title: "Costalune Imports: first store site visit", ahead: [6, 9], min: 90, on: "none", vis: "org", respond: { elena: "accepted", J: "tentative" } },
  { n: 47, by: "R", who: ["J"], title: "Customer success weekly", ahead: [3, 8.5], min: 25, on: "meet", vis: "org" },
  { n: 48, by: "J", who: ["R"], title: "Operations standup", ahead: [1, 8.5], min: 10, on: "meet", vis: "org" },
  { n: 49, by: "J", who: ["callum"], title: "Hadlow Steel: confirm uprights delivery", ahead: [2, 10], min: 15, on: "zoom", vis: "org", respond: { callum: "accepted" } },
  { n: 50, by: "J", who: ["mira"], title: "Installer trial day debrief", ahead: [4, 16], min: 30, on: "meet", vis: "private", respond: { mira: "tentative" } },
  { n: 51, by: "R", who: ["T"], title: "Dunbeck Realty: price walk", ahead: [2, 15], min: 30, on: "meet", vis: "org", status: "cancelled" },
];

// The organisation's glossary: Larkmoor's names, each with the ways a transcript mishears it, and the terms its
// scans suggested since (pending, taken, dismissed). Sightings are counted from the transcripts above, below.
const GLOSSARY = [
  ["Larkmoor", ["lark more", "lark moor", "larkmore"], "The company"],
  ["Velmora", ["vel more", "vel mora", "valmora"], "Velmora Logistics"],
  ["Quillbrook", ["quill brook", "kwill brook"], "Quillbrook Foods"],
  ["Tessaly", ["tess ally", "thessaly", "tess alley"], "Tessaly Clinics"],
  ["Harnwick", ["harn wick", "hornwick", "harm wick"], "Harnwick Events"],
  ["Orrinfield", ["orin field", "orrin field"], "Orrinfield Motors"],
  ["Brennow", ["bren oh", "brenno", "brennaw"], "Brennow Textiles"],
  ["Hadlow", ["had low", "hadlo"], "Hadlow Steel, the racking supplier"],
  ["Corsac", ["core sack", "corsack"], "Where Larkmoor's NDAs and agreements are signed"],
  ["Fennec", ["fenek", "fennick"], "Larkmoor's CRM"],
];
const SUGGESTIONS = [
  { term: "Hollowmere", kind: "new", category: "company", soundsLike: ["hollow mere", "hollo mere"], note: "Hollowmere Dental Group, a new enquiry", status: "pending", daysAgo: 0 },
  { term: "Costalune", kind: "new", category: "company", soundsLike: ["costa loon", "costa lune"], note: "Costalune Imports, three stores", status: "pending", daysAgo: 2 },
  { term: "Saltmere", kind: "new", category: "company", soundsLike: ["salt mere", "salt meer"], note: "Saltmere Foods, dry store shelving", status: "pending", daysAgo: 3 },
  { term: "boltless shelving", kind: "new", category: "jargon", soundsLike: ["bolt less shelving"], note: "Shelving that clips together with no bolts", status: "pending", daysAgo: 3 },
  { term: "Ostrel", kind: "new", category: "company", soundsLike: ["ostral", "oh strel"], note: "Ostrel Freight, the haulier", status: "pending", daysAgo: 5 },
  { term: "Pennard", kind: "new", category: "company", soundsLike: ["pen ard", "penard"], note: "Pennard Academy, classroom refit", status: "accepted", daysAgo: 7 },
  { term: "Dunbeck", kind: "new", category: "company", soundsLike: ["dun beck", "done beck"], note: "Dunbeck Realty", status: "dismissed", daysAgo: 9 },
];

// Booking links: what a customer is sent to pick a time. Tamsin's intro call feeds the CRM, Ruth's visits are
// booked from her calendar, Jonah's install planning goes to customers who are already buying.
const WEEK = (days) => Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, days[d] ?? []]));
const BOOKING_TYPES = [
  { n: 1, by: "T", slug: "tamsin-intro-call", title: "Intro call with Tamsin", description: "Thirty minutes to tell Larkmoor what you are fitting out and when. No preparation needed.", min: 30, tz: "America/New_York", hours: WEEK({ mon: [["09:00", "12:00"], ["13:00", "17:00"]], tue: [["09:00", "12:00"], ["13:00", "17:00"]], wed: [["09:00", "12:00"]], thu: [["09:00", "12:00"], ["13:00", "17:00"]], fri: [["09:00", "12:00"]] }), buffer: 10, notice: 240, horizon: 30, crm: true },
  { n: 2, by: "T", slug: "tamsin-quote-review", title: "Quote review", description: "Walk through your quote with Tamsin and change anything before you sign.", min: 45, tz: "America/New_York", hours: WEEK({ tue: [["13:00", "16:00"]], wed: [["13:00", "16:00"]], thu: [["13:00", "16:00"]] }), buffer: 15, notice: 1440, horizon: 21, crm: true },
  { n: 3, by: "R", slug: "ruth-account-checkin", title: "Account check-in with Ruth", description: "A quick call about how your fit-out is working and what you need next.", min: 20, tz: "America/New_York", hours: WEEK({ mon: [["10:00", "16:00"]], tue: [["10:00", "16:00"]], wed: [["10:00", "16:00"]], thu: [["10:00", "16:00"]], fri: [["10:00", "13:00"]] }), buffer: 5, notice: 120, horizon: 30, crm: false },
  { n: 4, by: "R", slug: "ruth-site-visit", title: "Book a site visit", description: "Ruth and Jonah visit your site, measure up and talk through layouts. About ninety minutes.", min: 90, tz: "America/New_York", hours: WEEK({ tue: [["09:00", "15:00"]], thu: [["09:00", "15:00"]] }), buffer: 30, notice: 2880, horizon: 45, crm: true },
  { n: 5, by: "J", slug: "jonah-install-planning", title: "Install planning with Jonah", description: "Agree dates, access and crews for your install.", min: 30, tz: "America/New_York", hours: WEEK({ mon: [["08:00", "12:00"]], tue: [["08:00", "12:00"]], wed: [["08:00", "12:00"]], thu: [["08:00", "12:00"]] }), buffer: 10, notice: 480, horizon: 30, crm: false },
  { n: 6, by: "J", slug: "jonah-site-measure-old", title: "Measure-up call (paused)", description: "Paused while the survey crews are full.", min: 30, tz: "America/New_York", hours: WEEK({ fri: [["09:00", "12:00"]] }), buffer: 0, notice: 240, horizon: 14, crm: false, active: false },
];
// [type n, guest, days from now at hour UTC, status, note]
const BOOKINGS = [
  [1, "dara", 3, 14, "confirmed", "Fourth clinic opening in January. We need an NDA before we share floor plans."],
  [1, "mateo", 5, 15, "confirmed", "Quote follow-up for the classroom refit."],
  [1, "aisha", -4, 14, "confirmed", "New depot, racking question."],
  [1, "owen", -7, 15, "confirmed", "Office move in June, about 20 desks."],
  [1, "sofia", -5, 16, "confirmed", "Boltless shelving for our dry store."],
  [1, "elena", -3, 13.5, "cancelled", "Moved to a call with Ruth."],
  [2, "priya", 2, 18, "confirmed", "Going through the cold room options before procurement."],
  [2, "lucas", -4, 19, "confirmed", "Agree the seating finish."],
  [2, "grace", -11, 17, "confirmed", "Payment terms."],
  [3, "hana", 1, 15, "confirmed", "About the damaged uprights."],
  [3, "grace", -5, 16, "confirmed", "How long does maintenance cover last?"],
  [3, "theo", -3, 17, "confirmed", "Board pack questions."],
  [3, "nina", 4, 16, "confirmed", "Checking the NDA has reached legal."],
  [4, "elena", 6, 14, "confirmed", "First store site visit."],
  [4, "aisha", -10, 14, "confirmed", "Depot walk-through."],
  [5, "grace", -3, 13, "confirmed", "Bay one access."],
  [5, "priya", 5, 13, "confirmed", "Install dates for the larger cold room."],
  [5, "lucas", 7, 14, "confirmed", "Delivery two weeks before opening night."],
];

const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });

const PLATFORM = { meet: "google_meet", zoom: "zoom", teams: "teams", none: "unknown" };
const urlFor = (on, n) =>
  ({ meet: `https://meet.google.com/lkm-dmo${n}-cal`, zoom: `https://zoom.us/j/${81_000_000_000 + n * 7919}`, none: "",
     teams: `https://teams.microsoft.com/l/meetup-join/19%3ameeting_larkmoor${n}%40thread.v2/0` })[on];
const speakerName = (code) => PEOPLE[code]?.name ?? code;
const digest = (text, n = 16) => createHash("sha256").update(text).digest("hex").slice(0, n);

/** The five calls above, in the same shape as the meetings below (their ids, notes and times untouched). */
const SPINE = CALLS.map((c, i) => ({
  legacy: true, id: c.id, n: i + 1, by: "T", who: [c.contact], title: c.title, start: new Date(c.startedAt), min: c.minutes, on: "meet", vis: "org",
  notes: c.notes, lines: c.lines, chat: c.chat, tldr: c.summary.tldr, decisions: c.summary.decisions, topics: c.summary.topics, items: c.summary.actionItems,
}));

/** Everything a meeting needs, from its compact spec: who was there, when, what was said, how it was written up. */
function expand(spec) {
  const status = spec.status ?? (spec.ahead ? "upcoming" : "done");
  const start = spec.start ?? (spec.past ? ago(spec.past[0], spec.past[1], spec.min) : ahead(spec.ahead[0], spec.ahead[1]));
  const people = [PEOPLE[spec.by], ...spec.who.map((c) => (typeof c === "string" ? PEOPLE[c] : c))];
  const codeOf = new Map(spec.who.filter((c) => typeof c === "string").map((c) => [PEOPLE[c].email, c]));
  const items = (spec.items ?? []).map(([text, owner, done, dueDays]) => {
    const name = speakerName(owner);
    const item = { text, owner: name, done: Boolean(done) };
    if (dueDays !== undefined) {
      item.due = dateOf(new Date(start.getTime() + dueDays * DAY));
      item.dueKind = "before";
    }
    return item;
  });
  const notes = spec.notes ?? (status === "done"
    ? [`## What we covered\n${spec.tldr}`, `## Decided\n${spec.decisions.map((d) => `- ${d}`).join("\n")}`,
       items.length ? `## Next\n${items.map((a) => `- ${a.text} (${a.owner})`).join("\n")}` : ""].filter(Boolean).join("\n\n")
    : null);
  return { ...spec, status, start, people, codeOf, items, notes, lines: (spec.lines ?? []).map(([who, text]) => [speakerName(who), text]) };
}

async function main() {
  await sql`insert into organizations (id, domain, name) values (${orgId}, ${domain}, ${orgName}) on conflict (id) do update set name = excluded.name`;

  let [me] = await sql`select id, name from users where lower(email) = ${email} limit 1`;
  if (!me) {
    // The same id, and no password change on record, every time the demo is seeded afresh (the playground's nightly
    // reset): a visitor's session from before the reset still names this person, so it is not voided as one that
    // predates a password change (lib/session-refresh.ts) and left signed in to an app whose every request answers 401.
    const id = "usr_" + createHash("sha256").update(`demo-user:${email}`).digest("hex").slice(0, 16);
    [me] = await sql`
      insert into users (id, email, name, org_id, role, password_hash, password_set_at, last_login)
      values (${id}, ${email}, ${ME}, ${orgId}, 'admin', ${await hash(password)}, null, null)
      returning id`;
    console.log(`  + admin ${email}`);
  } else if (me.name !== ME) {
    // The demo person goes by the same name in every app (a demo first seeded before had "Demo User").
    await sql`update users set name = ${ME} where id = ${me.id}`;
  }

  // Ruth and Jonah as members, the rows a first sign-in through Admin would make (no password: they come in by
  // Admin), so the meetings they own and are invited to are theirs to open. The same ids on every fresh seed.
  const userIds = { T: me.id };
  for (const code of ["R", "J"]) {
    const person = PEOPLE[code];
    const id = "usr_" + digest(`demo-user:${person.email}`);
    await sql`
      insert into users (id, email, name, org_id, role)
      values (${id}, ${person.email}, ${person.name}, ${orgId}, 'member')
      on conflict (email) do nothing`;
    const [row] = await sql`select id from users where lower(email) = ${person.email}`;
    userIds[code] = row.id;
  }
  const idOfEmail = (e) => Object.entries(PEOPLE).filter(([c]) => userIds[c]).find(([, p]) => p.email === e)?.[0];

  const specs = [
    ...SPINE,
    ...[...MORE, ...UPCOMING].map((s) => ({ ...s, id: meetingId(s.n) })),
  ].map(expand);
  const have = new Set((await sql`select id from meetings where id in ${sql(specs.map((s) => s.id))}`).map((r) => r.id));
  const fresh = specs.filter((s) => !have.has(s.id));
  if (have.size > 0 && fresh.length === 0) console.log("  meetings already exist, skipping demo meetings");

  const attendee = (person, status) => ({
    email: person.email,
    displayName: person.name,
    responseStatus: status,
    isOrgMember: Boolean(person.internal) || person.email === email,
    ...(userIds[idOfEmail(person.email)] ? { userId: userIds[idOfEmail(person.email)] } : {}),
  });
  // Who the notetaker saw on the call: the owner from the first minute, the others a moment later, all there to
  // the end, matched to the invite by email.
  const roster = (call, joined) => {
    const begin = call.start.getTime();
    const end = new Date(begin + call.min * 60_000 - 10_000).toISOString();
    return joined.map((person, i) => {
      const joinedAt = new Date(begin + (i === 0 ? 20_000 : 75_000 + (i - 1) * 40_000)).toISOString();
      return { name: person.name, firstSeenAt: joinedAt, lastSeenAt: end, intervals: [{ joinedAt, leftAt: end }], matchedEmail: person.email, matchedDisplayName: person.name, matchConfidence: "high" };
    });
  };

  await sql.begin(async (tx) => {
    for (const call of fresh) {
      const owner = call.people[0];
      const ownerId = userIds[call.by];
      const startedAt = call.start.toISOString();
      const responses = call.respond ?? {};
      const statusOf = (person, i) => (i === 0 ? "accepted" : (responses[call.codeOf.get(person.email) ?? ""] ?? "accepted"));
      const held = call.status === "done";
      const attended = call.people.filter((p, i) => i === 0 || statusOf(p, i) !== "declined");
      const doc = {
        id: call.id,
        orgId,
        createdBy: ownerId,
        visibility: call.vis,
        ...(call.legacy ? {} : { visibilitySource: "manual" }),
        source: "manual",
        title: call.title,
        ...(call.legacy ? { kind: "external" } : {}),
        platform: PLATFORM[call.on],
        meetingUrl: urlFor(call.on, call.n),
        botId: ["upcoming", "cancelled", "not_recorded"].includes(call.status) ? null : `bot_demo_${call.n}`,
        startedAt,
        durationSec: call.min * 60,
        status: call.status,
        participants: attended.map((p) => p.name),
        invitedAttendees: call.people.map((p, i) => attendee(p, statusOf(p, i))),
        ...(held ? { detectedParticipants: roster(call, attended) } : {}),
        ...(call.shared ? { sharedWith: call.shared.map((c) => PEOPLE[c].email) } : {}),
        organizerEmail: owner.email,
        organizerSelf: true,
        selfResponseStatus: "accepted",
        rawNotes: "",
        enhancedNotes: held ? call.notes : null,
        summary: held
          ? {
              tldr: call.tldr,
              decisions: call.decisions,
              topics: call.topics,
              actionItems: call.items.map((item) => {
                const itemOwner = personOf(item.owner);
                const invited = itemOwner && call.people.some((p) => p.email === itemOwner.email);
                return { id: actionItemId(item.text), text: item.text, owner: item.owner, ...(invited ? { ownerEmail: itemOwner.email } : {}),
                  ...(item.due ? { due: item.due, dueKind: item.dueKind } : {}), done: item.done };
              }),
            }
          : null,
        ...(held && !call.legacy
          ? { inCallAt: new Date(call.start.getTime() + 25_000).toISOString(), callSec: call.min * 60 - 40, endReason: "call_ended", recordingNotice: "posted",
              transcriptHealth: { speech: call.min * 4, noSpeech: 1, silence: 0, lost: 0 } }
          : {}),
        ...(call.status === "failed" ? { failureReason: call.failureReason, failureCode: call.failureCode } : {}),
        ...(call.status === "upcoming" && call.vis !== "private" ? { autoJoinOverride: "join" } : {}),
        transcript: [],
      };
      await tx`
        insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, failure_code, data)
        values (${doc.id}, ${doc.botId}, ${doc.status}, ${doc.startedAt}, ${orgId}, ${ownerId}, ${call.vis}, ${call.failureCode ?? null}, ${tx.json(doc)})`;
      // The meeting told to the suite as it ended (lib/suite-events.ts' announceMeetingEnded, its id and its envelope),
      // so Admin's week counts it on its own day. Only while Admin is connected (lib/admin-feed.ts), as the app tells it;
      // the app posts the outbox once it starts, after this seed.
      if (held && process.env.CODEFOX_AUTH_ORIGIN && process.env.CODEFOX_AUTH_FEED_SECRET) {
        const endedAt = new Date(call.start.getTime() + call.min * 60_000).toISOString();
        const event = {
          v: 1,
          id: `mend_${createHash("sha256").update(call.id).digest("hex").slice(0, 32)}`,
          type: "arctic.meeting.ended",
          product: "arctic",
          occurredAt: endedAt,
          orgId,
          subject: { meetingId: call.id },
          data: { notesReady: true },
        };
        await tx`
          insert into suite_event_outbox (id, event, created_at)
          values (${"soe_" + createHash("sha256").update(`demo:${call.id}`).digest("hex").slice(0, 16)}, ${tx.json(event)}, ${endedAt})
          on conflict ((event->>'id')) do nothing`;
      }

      // Lines a few seconds apart, each as long as it takes to say (about 2.5 words a second).
      let t = 4;
      const starts = [];
      for (const [i, [speaker, text]] of call.lines.entries()) {
        const spoken = Math.max(3, Math.round(text.split(/\s+/).length / 2.5));
        starts.push(t);
        await tx`
          insert into transcript_segments (meeting_id, seg_id, t, t_end, speaker, speaker_id, text)
          values (${call.id}, ${`seg_${String(i + 1).padStart(3, "0")}`}, ${t}, ${t + spoken}, ${speaker},
                  ${"spk_" + speaker.split(" ")[0].toLowerCase()}, ${text})`;
        t += spoken + 2;
      }
      for (const [i, [line, sender, text]] of (call.chat ?? []).entries()) {
        await tx`
          insert into meeting_chat_messages (meeting_id, msg_id, t, sender, text)
          values (${call.id}, ${`chat_${i + 1}`}, ${starts[line] + 2}, ${sender}, ${text})`;
      }
      console.log(`  + meeting ${call.title} (${startedAt.slice(0, 16).replace("T", " ")} UTC, ${call.status})`);
    }

    // ---- Around the meetings. Each row has an id of its own and is kept only if absent, so a later start adds nothing.
    const done = specs.filter((s) => s.status === "done" && s.lines.length > 0);
    const endOf = (s) => new Date(s.start.getTime() + s.min * 60_000);

    await tx`insert into org_settings (org_id, default_sharing, updated_by) values (${orgId}, 'org', ${me.id}) on conflict (org_id) do nothing`;

    // A link anyone can open, on the two meetings Larkmoor shared outside the room.
    for (const s of specs.filter((x) => x.share)) {
      await tx`insert into meeting_share_links (meeting_id, token, created_by) values (${s.id}, ${"lkm" + digest(`share:${s.id}`, 24)}, ${userIds[s.by]}) on conflict do nothing`;
    }

    // Spelling the glossary fixed in the transcripts (one undone, as a person may), and the words it was counted on.
    for (const s of specs) {
      for (const [line, heard, term, undone] of s.fixes ?? []) {
        const seg = `seg_${String(line + 1).padStart(3, "0")}`;
        await tx`
          insert into transcript_corrections (id, meeting_id, seg_id, original, replacement, term, source, reason, status, undone_at)
          values (${"tcr_" + digest(`${s.id}:${seg}:${heard}`)}, ${s.id}, ${seg}, ${heard}, ${term}, ${term}, 'glossary', 'The glossary spells it this way',
                  ${undone ? "undone" : "applied"}, ${undone ? endOf(s).toISOString() : null})
          on conflict do nothing`;
      }
    }
    for (const [i, [term, soundsLike, note]] of GLOSSARY.entries()) {
      await tx`insert into org_glossary_terms (org_id, term, sounds_like, note, position, updated_by) values (${orgId}, ${term}, ${tx.json(soundsLike)}, ${note}, ${i}, ${me.id}) on conflict do nothing`;
    }
    for (const g of SUGGESTIONS) {
      const at = new Date(now - g.daysAgo * DAY - 3 * HOUR).toISOString();
      const decided = g.status === "pending" ? null : new Date(now - g.daysAgo * DAY + HOUR).toISOString();
      await tx`
        insert into org_glossary_suggestions (id, org_id, term, kind, category, sounds_like, note, status, created_at, updated_at, decided_at, decided_by)
        values (${"gsg_" + digest(`suggestion:${g.term}`)}, ${orgId}, ${g.term}, ${g.kind}, ${g.category}, ${tx.json(g.soundsLike)}, ${g.note}, ${g.status}, ${at},
                ${decided ?? at}, ${decided}, ${decided ? me.id : null})
        on conflict do nothing`;
    }
    const hitsOf = (s, words) => {
      const re = new RegExp(`\\b(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi");
      return s.lines.reduce((n, [, text]) => n + (text.match(re)?.length ?? 0), 0);
    };
    for (const s of done) {
      let proposed = 0;
      for (const [term, soundsLike] of [...GLOSSARY.map(([t, l]) => [t, l]), ...SUGGESTIONS.map((g) => [g.term, g.soundsLike])]) {
        const hits = hitsOf(s, [term, ...soundsLike]);
        if (hits === 0) continue;
        if (SUGGESTIONS.some((g) => g.term === term)) proposed += 1;
        await tx`insert into org_glossary_sightings (org_id, term_key, meeting_id, hits, seen_at) values (${orgId}, ${term.toLowerCase()}, ${s.id}, ${hits}, ${endOf(s).toISOString()}) on conflict do nothing`;
      }
      await tx`insert into glossary_scans (meeting_id, org_id, state, ai, proposed, updated_at) values (${s.id}, ${orgId}, 'done', false, ${proposed}, ${endOf(s).toISOString()}) on conflict do nothing`;
    }

    // "Bring this up in my next call", one waiting for each person, and one already delivered.
    const reminders = [
      ["T", "Ask Nina whether Velmora's legal team has signed the NDA", "Velmora", null, 3],
      ["T", "Mention the two sample chairs are on their way", "Harnwick", meetingId(2), 6],
      ["R", "Offer Hana a site visit for the bent uprights", "Brennow", null, 0.4],
      ["J", "Ask Callum for the mill certificates for the replacement uprights", "Hadlow", null, 0.3],
    ];
    for (const [i, [who, text, match, deliveredIn, daysAgo]] of reminders.entries()) {
      const madeAt = new Date(now - daysAgo * DAY);
      await tx`
        insert into meeting_reminders (id, org_id, user_id, text, match, created_at, delivered_at, delivered_meeting_id)
        values (${"rem_" + digest(`reminder:${i}`)}, ${orgId}, ${userIds[who]}, ${text}, ${match}, ${madeAt.toISOString()},
                ${deliveredIn ? new Date(Math.min(madeAt.getTime() + 5 * DAY, now - 2 * HOUR)).toISOString() : null}, ${deliveredIn})
        on conflict do nothing`;
    }

    // Booking links and the times people took.
    const typeIds = new Map();
    for (const b of BOOKING_TYPES) {
      const id = "bt_" + digest(`booking-type:${b.slug}`);
      typeIds.set(b.n, { id, ...b });
      await tx`
        insert into booking_types (id, user_id, org_id, slug, title, description, duration_min, time_zone, hours, buffer_min, notice_min, horizon_days, crm_lead, active, created_at, updated_at)
        values (${id}, ${userIds[b.by]}, ${orgId}, ${b.slug}, ${b.title}, ${b.description}, ${b.min}, ${b.tz}, ${tx.json(b.hours)}, ${b.buffer}, ${b.notice}, ${b.horizon},
                ${b.crm}, ${b.active ?? true}, ${new Date(now - 30 * DAY).toISOString()}, ${new Date(now - 30 * DAY).toISOString()})
        on conflict do nothing`;
    }
    for (const [i, [typeN, guest, days, hour, status, note]] of BOOKINGS.entries()) {
      const type = typeIds.get(typeN);
      const g = PEOPLE[guest];
      const starts = new Date(today + days * DAY + hour * HOUR);
      const ends = new Date(starts.getTime() + type.min * 60_000);
      const past = starts.getTime() < now;
      const made = new Date(Math.min(starts.getTime() - 3 * DAY, now - HOUR));
      const sent = type.crm && past && status === "confirmed";
      await tx`
        insert into bookings (id, type_id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, guest_note, guest_time_zone, status, meeting_url,
                              cancel_token_hash, cancelled_at, cancelled_by, crm_state, crm_attempts, created_at, updated_at)
        values (${"bk_" + digest(`booking:${i}`)}, ${type.id}, ${userIds[type.by]}, ${orgId}, ${`${type.title}: ${g.name}`}, ${starts.toISOString()}, ${ends.toISOString()},
                ${g.name}, ${g.email}, ${note}, 'America/Chicago', ${status}, ${status === "confirmed" ? `https://meet.google.com/lkm-bk${i + 1}-cal` : null},
                ${digest(`booking-cancel:${i}`, 64)}, ${status === "cancelled" ? new Date(made.getTime() + DAY).toISOString() : null}, ${status === "cancelled" ? "guest" : null},
                ${sent ? "sent" : "none"}, ${sent ? 1 : 0}, ${made.toISOString()}, ${made.toISOString()})
        on conflict do nothing`;
    }

    // The bell: notes ready on what each person owns, what was shared with them, and the notetaker that was not let in.
    const bell = [];
    for (const s of specs) {
      const when = endOf(s);
      if (now - when.getTime() > 20 * DAY) continue;
      if (s.status === "done") bell.push([s.by, "notes_ready", s, null, new Date(when.getTime() + 2 * 60_000)]);
      if (s.status === "failed") bell.push([s.by, "bot_failed", s, null, new Date(s.start.getTime() + 15 * 60_000)]);
      for (const code of s.shared ?? []) bell.push([code, "meeting_shared", s, PEOPLE[s.by].name, new Date(when.getTime() + 10 * 60_000)]);
    }
    for (const [who, kind, s, actor, at] of bell) {
      const read = kind !== "bot_failed" && now - at.getTime() > 4 * DAY ? new Date(at.getTime() + HOUR).toISOString() : null;
      await tx`
        insert into notifications (id, user_id, kind, meeting_id, meeting_title, actor_name, read_at, created_at)
        values (${"ntf_" + digest(`${who}:${kind}:${s.id}`)}, ${userIds[who]}, ${kind}, ${s.id}, ${s.title}, ${actor}, ${read}, ${at.toISOString()})
        on conflict do nothing`;
    }

    // Who changed what in the workspace, over the month.
    const acts = [
      [27, "T", "company.default_sharing_changed", "company", orgId],
      [26, "T", "invite.created", "invite", "inv_ruth"],
      [26, "T", "invite.created", "invite", "inv_jonah"],
      [24, "T", "brand.changed", "company", orgId],
      [21, "T", "glossary.changed", "glossary", orgId],
      [20, "T", "notetaker.changed", "company", orgId],
      [12, "T", "meeting.deleted", "meeting", "m_d3e000099001"],
      [9, "T", "glossary.suggestion_reviewed", "suggestion", "gsg_" + digest("suggestion:Pennard")],
      [9, "T", "glossary.suggestion_reviewed", "suggestion", "gsg_" + digest("suggestion:Dunbeck")],
      [3, "T", "glossary.changed", "glossary", orgId],
    ];
    for (const [d, who, action, subjectType, subjectId] of acts) {
      await tx`
        insert into activity_log (id, org_id, at, actor_kind, actor_id, action, subject_type, subject_id)
        values (${"act_" + digest(`${action}:${subjectId}:${d}`, 20)}, ${orgId}, ${new Date(now - d * DAY - 2 * HOUR).toISOString()}, 'person', ${userIds[who]}, ${action},
                ${subjectType}, ${subjectId})
        on conflict do nothing`;
    }
  });
  console.log(`  Arctic demo data ready (${specs.length} meetings, ${fresh.length} new)`);
}

try {
  await main();
} finally {
  await sql.end({ timeout: 5 });
}
