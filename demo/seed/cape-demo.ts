// Demo only. Mounted into the Cape image as scripts/demo-seed.ts and run with `npx tsx`, as the database's
// owner, after the migrations and before the app and the engine start (see demo/compose.yml).
//
// The demo person, Cape's first admin with the published password (bootstrapAdmin also makes the tenant,
// its client, Larkmoor Supply Co., and the default queue; /setup refuses while the issuer is set), a
// colleague who takes calls, Larkmoor's two lines, and a week of calls with the people in the Fennec seed:
// answered calls with an outcome and a wrap-up note, calls Larkmoor placed, and missed calls left on the
// worklist. Yesterday's calls follow the support inbox (demo/seed/culpeo-demo.ts): Hana Sato rang about the
// bent racking uprights and nobody picked up, Priya Nand chased order LS-2041 and was told someone would
// check, and Maja Norrby's double charge was explained away. Hana rang again this morning, still unanswered.
//
// With no phone account the engine stays idle, so nothing here was ever a real call. The rows are the ones
// the engine writes for a call (lib/engine): the interaction, its legs, the caller's number, the log events
// the calls list and call detail read (inbound.plan_committed or outbound.dial_committed, wrapup.recorded
// and the timeline's steps), the note kept beside the log, and the worklist item of a missed call. Each
// number Fennec knows carries Fennec's answer (contact_matches), read from Fennec's database here because
// these calls ended before the link between the two did anything. Fennec seeds its people one by one as it starts, so the read waits until every
// number that is a Fennec person's has answered, not just the first. (demo/seed/fennec-demo.ts then files these
// calls on Fennec's timelines, as Cape's link to Fennec would.) Around those, a month of other calls (MORE below):
// Tamsin, Ruth and Jonah each take and place calls, Larkmoor has a third line (installs and service), some callers
// are missed or leave a voicemail after hours (open and cleared items on the worklist, the bell counting them), wrap-ups
// book callbacks, and the short calls that were recorded carry what the import and the AI pass leave: a recording
// with a small waveform file written to the recordings volume here (STORAGE_DIR, skipped when it cannot be written),
// its transcript with every utterance an offset into the file, and the summary. Reports, which only a running engine
// folds, are folded here by Cape's own projector. Times are relative to the first start; demo/reanchor.sql keeps them so.
// Idempotent: the people and lines are made once and each call only while its own id is absent; Reports are folded
// again on every start, from the log as it now stands.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import postgres from "postgres";
import { bootstrapAdmin } from "@/lib/auth/bootstrap";
import { numberKey } from "@/lib/calls/number-key";
import { closeDb, db } from "@/lib/db/client";
import { projectReports } from "@/lib/reports/project";
import { callEndedEventId } from "@/lib/suite-events/calls";
import { suiteEventsConfig } from "@/lib/suite-events/emit";

const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
const password = process.env.DEMO_PASSWORD;
const secret = process.env.APP_SECRET;
const fennecUrl = process.env.FENNEC_DATABASE_URL;
const fennecOrigin = process.env.FENNEC_LINK_ORIGIN;
if (!email || !password || !secret) throw new Error("DEMO_EMAIL, DEMO_PASSWORD and APP_SECRET are required");

// Times and JSON go in as text (JSON cast from text in SQL): drizzle's postgres-js driver, which bootstrapAdmin's client
// loads, replaces postgres.js' own Date and JSON serializers, so how a Date or an object is sent would depend on load order.
const iso = (d: Date) => d.toISOString();
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const today = now - (now % DAY);
/** `day` days ago (0 today) at `hour` UTC. */
const at = (day: number, hour: number) => new Date(today - day * DAY + hour * HOUR);

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const ME = process.env.DEMO_NAME?.trim() || "Tamsin Reed";
/** Larkmoor's account manager, who takes calls: a colleague in Admin's people too (demo/seed/admin-demo.mjs). */
const RUTH = "Ruth Calder";
/** Larkmoor's operations lead, who takes the installs and service calls. */
const JONAH = "Jonah Pell";
const MAIN = "+12025550100";
const SALES = "+12025550190";
const SERVICE = "+12025550195";
/** An inbound outcome is the provisional M1 set's, an outbound one the outbound set's (lib/campaigns/builtin.ts). */
const SETS = {
  inbound: { outcomeSet: "provisional-m1", outcomeSetId: "ocs_builtinInbound01", outcomeSetVersion: 1 },
  outbound: { outcomeSet: "outbound-p2", outcomeSetId: "ocs_builtinOutbound1", outcomeSetVersion: 1 },
};

type Call =
  | { dir: "in"; from: string; line?: string; agent: string; when: Date; minutes: number; outcome: string; note: string; rec?: Rec; callback?: Callback }
  | { dir: "missed"; from: string | null; line?: string; when: Date; reason: "timed-out" | "abandoned" | "closed-hours"; waitSeconds: number; done?: { by: string; note: string } }
  | { dir: "out"; to: string; agent: string; when: Date; minutes: number; purpose: "sales" | "service" | "reply"; outcome: string; note: string; rec?: Rec; callback?: Callback }
  | { dir: "out-unanswered"; to: string; agent: string; when: Date; purpose: "sales" | "service" | "reply"; result: "no-answer" | "busy" }
  | { dir: "voicemail"; from: string; line?: string; when: Date; seconds: number; reason: "closed-hours" | "no-agents"; lines: string[]; summary: string[]; followUp: string | null; done?: { by: string; note: string } };

/** A recorded call, as the engine's import and AI pass would leave it: who said what (channel 1 the caller, channel 2 the agent), and the summary. */
type Rec = { lines: [1 | 2, string][]; summary: string[]; followUp: string | null };
/** A callback the wrap-up booked: `days` from now at `hour` UTC, for the agent or (team) for whoever is free. */
type Callback = { days: number; hour: number; team?: boolean };

const CALLS: Call[] = [
  { dir: "in", from: "+12025550105", agent: ME, when: at(6, 10.1), minutes: 7, outcome: "resolved",
    note: "Grace asked how the install would run. Confirmed one bay at a time over three weeks, workshop stays open." },
  { dir: "out", to: "+12025550113", agent: RUTH, when: at(6, 14.5), minutes: 9, purpose: "sales", outcome: "interested",
    note: "Owen's office moves in June, about 20 desks. Mentioned the office furniture package; brochure and price list to follow by email." },
  { dir: "missed", from: "+12025550112", when: at(5, 9.3), reason: "timed-out", waitSeconds: 120,
    done: { by: RUTH, note: "Called Sofia back the same morning." } },
  { dir: "out", to: "+12025550112", agent: RUTH, when: at(5, 11), minutes: 11, purpose: "reply", outcome: "interested",
    note: "Sofia wants 12 bays of boltless shelving for the dry store. Quote sent; 250 kg a shelf is enough." },
  { dir: "in", from: "+12025550104", agent: ME, when: at(4, 10.7), minutes: 12, outcome: "follow_up",
    note: "Lucas has the venue seating proposal and is taking it to his team. Booked a video call later this week to go through it." },
  { dir: "out-unanswered", to: "+12025550111", agent: RUTH, when: at(4, 15.25), purpose: "sales", result: "no-answer" },
  { dir: "in", from: "+13125550188", agent: RUTH, when: at(3, 9.15), minutes: 2, outcome: "wrong_number",
    note: "Looking for a removals firm. Wrong number." },
  { dir: "out", to: "+12025550101", agent: ME, when: at(3, 13), minutes: 6, purpose: "sales", outcome: "call_back_later", callback: { days: 3, hour: 14 },
    note: "Nina says the NDA is with Velmora's legal team, question on the two-year term. Call back Friday." },
  { dir: "in", from: "+12025550102", agent: ME, when: at(2, 8.85), minutes: 10, outcome: "resolved",
    note: "Theo sent the floor plans for the five waiting rooms. Infection control wants vinyl, no fabric." },
  { dir: "missed", from: "+12025550114", when: at(2, 16.35), reason: "abandoned", waitSeconds: 48 },
  { dir: "in", from: "+12025550122", agent: ME, when: at(1, 10.25), minutes: 5, outcome: "follow_up",
    note: "Maja says INV-3318 was charged twice. Told her the second line is a pending authorisation that will drop off." },
  { dir: "out", to: "+12025550115", agent: RUTH, when: at(1, 11.5), minutes: 14, purpose: "sales", outcome: "interested",
    note: "Elena wants a supply contract for Costalune's three stores. Site visit to the first store next week." },
  { dir: "missed", from: "+12025550106", when: at(1, 12.5), reason: "timed-out", waitSeconds: 120 },
  { dir: "in", from: "+12025550103", agent: RUTH, when: at(1, 13.85), minutes: 4, outcome: "follow_up",
    note: "Priya chasing order LS-2041, due Monday. Said I would check with the warehouse and call her back." },
  { dir: "missed", from: "+12025550106", when: at(0, 8.6), reason: "timed-out", waitSeconds: 120 },
  { dir: "missed", from: null, when: at(0, 9.5), reason: "abandoned", waitSeconds: 25 },
  { dir: "out-unanswered", to: "+12025550103", agent: ME, when: at(0, 10), purpose: "reply", result: "no-answer" },
  { dir: "in", from: "+12025550121", agent: RUTH, when: at(0, 10.75), minutes: 3, line: SALES, outcome: "resolved",
    note: "Ivo confirmed the pallet delivery to the Ostrel depot is now Friday morning." },
];

// The rest of the month: every person's calls, the other line, voicemails left after hours, and the short calls that
// were recorded (each with the transcript and summary the AI pass writes, and a waveform file made here). Numbers are
// Fennec's people (+1202555 01xx: Nina 0101, Theo 0102, Priya 0103, Lucas 0104, Grace 0105, Hana 0106, Felix 0107, Mateo
// 0111, Sofia 0112, Owen 0113, Aisha 0114, Elena 0115, Ivo 0121, Maja 0122); no call is placed before that person's enquiry.
const MORE: Call[] = [
  { dir: "in", from: "+12025550105", agent: ME, when: at(27, 9.5), minutes: 2, outcome: "resolved",
    note: "Grace asked for the workshop survey date. Booked Jonah for Thursday of next week, about an hour.",
    rec: { lines: [[1, "Hi, it's Grace Oduya at Orrinfield Motors. Could I get the date for the workshop survey?"], [2, "Hello Grace, Tamsin here. Jonah is free on Thursday of next week, in the morning."],
      [1, "That works. Should the technicians be in the bays?"], [2, "Yes, so he can see how they work. It takes about an hour."], [1, "Perfect, we will leave the bays clear."], [2, "I will send the invite now."]],
      summary: ["Grace asked for the date of the workshop survey.", "Booked Jonah to survey the three bays on Thursday of next week, about an hour with the technicians present."], followUp: "Send Grace the survey invite" } },
  { dir: "out", to: "+12025550106", agent: RUTH, when: at(25, 14), minutes: 8, purpose: "sales", outcome: "interested",
    note: "Hana is ready to renew the annual supply agreement. Wants the price list held for twelve months." },
  { dir: "in", from: "+12025550122", agent: RUTH, when: at(24, 10.2), minutes: 5, outcome: "resolved",
    note: "Maja asked for the fixtures delivery date for the Norvik stores. Confirmed Thursday." },
  { dir: "missed", from: "+12025550107", when: at(23, 15.5), reason: "timed-out", waitSeconds: 120,
    done: { by: RUTH, note: "Felix wanted a copy of the old quote. Emailed it." } },
  { dir: "out", to: "+12025550107", agent: ME, when: at(22, 11), minutes: 4, purpose: "sales", outcome: "not_interested",
    note: "Felix's firm went with another supplier. Closed lost, parted on good terms." },
  { dir: "in", from: "+12025550121", agent: JONAH, when: at(21, 8.6), minutes: 2, line: SERVICE, outcome: "resolved",
    note: "Ivo moved the Friday pallet delivery to 9am. Dock will be clear.",
    rec: { lines: [[1, "Jonah, it's Ivo at Ostrel. Can we move Friday's pallets to nine o'clock?"], [2, "Nine is fine. The dock will be clear by then."], [1, "Great. The driver will bring the paperwork."],
      [2, "I will have the door open at ten to."], [1, "Thanks, see you Friday."]],
      summary: ["Ivo asked to move Friday's pallet delivery to nine o'clock.", "Jonah agreed; the dock will be clear and the door open at ten to nine."], followUp: null } },
  { dir: "missed", from: null, when: at(20, 17.1), reason: "abandoned", waitSeconds: 33 },
  { dir: "in", from: "+12025550105", agent: ME, when: at(19, 14), minutes: 6, outcome: "follow_up",
    note: "Grace asked whether the install can be shortened. Told her three weeks bay by bay is the safe plan; will confirm in writing." },
  { dir: "out", to: "+12025550103", agent: ME, when: at(18, 10.3), minutes: 7, purpose: "sales", outcome: "interested",
    note: "Priya says both cold room sites need surveys. Booked for next week, the larger site first." },
  { dir: "in", from: "+13035550177", agent: RUTH, when: at(17, 11.4), minutes: 4, line: SALES, outcome: "follow_up",
    note: "New enquirer after pallet racking for a garage unit. Sent to the quote form." },
  { dir: "out-unanswered", to: "+12025550122", agent: RUTH, when: at(16, 15), purpose: "service", result: "no-answer" },
  { dir: "in", from: "+12025550106", agent: ME, when: at(15, 9.2), minutes: 2, outcome: "resolved",
    note: "Hana could not find the reorder page for consumables. Raised this month's standing order by a quarter.",
    rec: { lines: [[1, "Hana Sato, Brennow. How do I reorder consumables? I cannot find the page."], [2, "It is under Standing order on your account page, Hana. I can change the quantity for you now if you like."],
      [1, "Please, raise it by a quarter this month."], [2, "Done. You will get a confirmation email within a few minutes."], [1, "Thank you."]],
      summary: ["Hana could not find the reorder page for consumables.", "Tamsin raised this month's standing order by a quarter and confirmed by email."], followUp: "Check the confirmation email arrives" } },
  { dir: "in", from: "+12025550103", agent: JONAH, when: at(14, 13.1), minutes: 2, line: SERVICE, outcome: "follow_up",
    note: "Priya gave the larger cold room's door width, 900 mm clear. Will measure the second site and email it.",
    rec: { lines: [[1, "Jonah, Priya at Quillbrook. You asked for the cold room door widths."], [2, "Yes, the larger site has the narrow door, if I remember right."], [1, "It is nine hundred millimetres clear. I have not measured the other one yet."],
      [2, "Nine hundred is what I need. Please measure the second one and send it by email."], [1, "I will do it tomorrow."]],
      summary: ["Priya gave the door width of the larger cold room: 900 mm clear.", "The second site's door is still to be measured; Priya will email it."], followUp: "Priya to email the second site's door width" } },
  { dir: "voicemail", from: "+12025550122", when: at(13, 19.3), seconds: 28, reason: "closed-hours",
    lines: ["Hi, it is Maja Norrby at Norvik Retail. I have a question about the invoice for the store fixtures.", "Could someone call me back tomorrow morning? My number is two zero two, five five five, zero one two two. Thank you."],
    summary: ["Maja has a question about the store fixtures invoice and asks for a call back in the morning."], followUp: "Call Maja back",
    done: { by: RUTH, note: "Called Maja the next morning and sent her a copy of the invoice." } },
  { dir: "out", to: "+12025550106", agent: RUTH, when: at(12, 11.7), minutes: 5, purpose: "service", outcome: "interested",
    note: "Hana is happy with the install. Would like a quote for a fourth site." },
  { dir: "missed", from: "+12025550105", when: at(11, 9.1), reason: "timed-out", waitSeconds: 120,
    done: { by: ME, note: "Called Grace back. She wanted a copy of the draft agreement." } },
  { dir: "in", from: "+12025550121", agent: JONAH, when: at(10, 9), minutes: 2, outcome: "resolved",
    note: "Ivo asked for next Friday's slot too. Booked." },
  { dir: "out", to: "+12025550105", agent: ME, when: at(9, 16), minutes: 1, purpose: "sales", outcome: "left_voicemail",
    note: "Left Grace a message about a call on the payment terms." },
  { dir: "in", from: "+12025550104", agent: ME, when: at(8, 10.4), minutes: 5, outcome: "follow_up",
    note: "Lucas wants to sit on two sample chairs before committing. Promised two to the venue." },
  { dir: "in", from: "+12025550111", agent: RUTH, when: at(5, 9.6), minutes: 2, outcome: "follow_up", callback: { days: 2, hour: 14 },
    note: "Mateo needs sixty height adjustable desks for two classrooms. Quote by the end of the week.",
    rec: { lines: [[1, "Mateo Ruiz from Pennard Academy. I sent a form about two classrooms."], [2, "Hello Mateo, Ruth here. I saw it. How many desks are we talking about?"], [1, "Sixty in total, two rooms of thirty, height adjustable please."],
      [2, "That is clear. I will draft a quote and send it by the end of the week."], [1, "The governors meet next month, so a couple of weeks is fine."]],
      summary: ["Mateo needs sixty height adjustable desks for two classrooms.", "Ruth will send a quote by the end of the week; the governors decide next month."], followUp: "Send Mateo the classroom quote" } },
  { dir: "out", to: "+12025550114", agent: RUTH, when: at(4, 10.2), minutes: 8, purpose: "sales", outcome: "interested",
    note: "Aisha's new depot is twice the old one. Booked a walk-through for later this week." },
  { dir: "in", from: "+12025550101", agent: ME, when: at(4, 14.2), minutes: 2, outcome: "follow_up", callback: { days: 2, hour: 15 },
    note: "Nina has the mutual NDA and passed it to her legal team. Will chase them Thursday.",
    rec: { lines: [[1, "Hi, Nina Hale. The NDA from Larkmoor arrived through the signing page."], [2, "Good, Nina. Has it reached your legal team?"], [1, "I forwarded it this morning. I will chase them on Thursday."],
      [2, "Perfect. As soon as it is signed we will get your floor plans to our designer."]],
      summary: ["Nina received the mutual NDA and passed it to her legal team.", "She will chase legal on Thursday; floor plans follow once the NDA is signed."], followUp: "Call Nina back after Thursday" } },
  { dir: "voicemail", from: "+12025550115", when: at(3, 17.4), seconds: 24, reason: "no-agents",
    lines: ["Hello, it is Elena Voss at Costalune Imports. Ruth, I would like to bring our store manager to the visit.", "Please give me a call when you can. Thank you."],
    summary: ["Elena wants her store manager at the first store visit and asks Ruth to call."], followUp: "Call Elena back",
    done: { by: RUTH, note: "Called Elena. Store manager joins the visit." } },
  { dir: "in", from: "+12025550102", agent: ME, when: at(3, 15.2), minutes: 2, outcome: "follow_up",
    note: "Theo's governance team accepts the NDA's two year term. Expects it signed this week.",
    rec: { lines: [[1, "Theo Marsh, Tessaly. Calling about your NDA."], [2, "Hi Theo. Did governance have any questions?"], [1, "Only one, about the term. They are fine with two years."],
      [2, "Great. Once it is signed we can look at the floor plans."], [1, "I expect it this week."]],
      summary: ["Tessaly's governance team accepted the NDA's two year term.", "Theo expects it signed this week; floor plans follow."], followUp: "Watch for the signed NDA" } },
  { dir: "in", from: "+12025550103", agent: JONAH, when: at(2, 14.5), minutes: 2, line: SERVICE, outcome: "follow_up", callback: { days: 1, hour: 9 },
    note: "Priya asked whether the shelf mats ship with the posts. Mats arrive tomorrow; one delivery.",
    rec: { lines: [[1, "Jonah, Priya again. Do the shelf mats ship with the posts?"], [2, "They ship separately. The posts are here, the mats arrive tomorrow."], [1, "So the install cannot start until the mats are in."],
      [2, "Correct. I would rather send it all together than make two visits."], [1, "Understood. I will tell the team."]],
      summary: ["Priya asked whether the shelf mats ship with the posts.", "Jonah explained the mats arrive tomorrow and the order ships together."], followUp: "Confirm the delivery day with Priya" } },
  { dir: "out", to: "+12025550112", agent: RUTH, when: at(2, 16.4), minutes: 5, purpose: "sales", outcome: "interested",
    note: "Sofia's operations manager is signing off the quote. Sunday installs are fine." },
  { dir: "missed", from: "+12025550105", when: at(2, 17.6), reason: "abandoned", waitSeconds: 40,
    done: { by: ME, note: "Called Grace back. She wanted a copy of the agreement." } },
  { dir: "voicemail", from: "+12025550106", when: at(1, 18.2), seconds: 31, reason: "closed-hours",
    lines: ["Hi, it is Hana Sato at Brennow Textiles. Two of the racking uprights in this morning's delivery are bent and my installers had to go home.", "Please call me as soon as you can. I have left three messages today."],
    summary: ["Hana reports two bent racking uprights in this morning's delivery and that her installers went home.", "She has called three times today and asks for an urgent call back."], followUp: "Call Hana back first thing" },
  { dir: "in", from: "+12025550105", agent: JONAH, when: at(0, 9.2), minutes: 2, outcome: "resolved",
    note: "Grace named Rui Matos, her workshop manager, to sign off completion.",
    rec: { lines: [[1, "Jonah, it is Grace. Who should sign off completion for the install?"], [2, "Whoever you name, Grace. They sign a week after the last bay."], [1, "Rui Matos, our workshop manager."], [2, "Perfect, I will note Rui in the plan."]],
      summary: ["Grace named Rui Matos, the workshop manager, to sign off completion.", "Jonah noted him in the install plan."], followUp: null } },
];
CALLS.push(...MORE);
// A time today not reached yet moves to earlier this morning, in the same order, so every call has happened.
const late = CALLS.filter((c) => c.when.getTime() > now - 15 * MINUTE);
late.forEach((c, i) => (c.when = new Date(now - (late.length - i) * 35 * MINUTE)));

/** The one caller here who is nobody in Fennec: a wrong number. Every other number is a Fennec person's. */
const STRANGERS = new Set(["+13125550188", "+13035550177"]);

interface FennecPerson { contactId: string; name: string; company: string | null; ownerEmail: string | null }

/**
 * Fennec's people on these numbers, as its lookup would answer (lib/fennec/lookup.ts). Fennec makes them one by one as
 * it seeds, so this waits until every number that should be a Fennec person's is (up to four minutes); what it has by
 * then is what it returns. The owner is who the lookup names (standingOf, products/crm/src/modules/contacts/standing.ts):
 * the open deal's, else that of the newest lead still being worked, else nobody.
 */
async function fennecContacts(phones: string[]): Promise<Map<string, FennecPerson>> {
  const found = new Map<string, FennecPerson>();
  if (!fennecUrl) return found;
  const expected = phones.filter((p) => !STRANGERS.has(p)).length;
  const fennec = postgres(fennecUrl, { max: 1, onnotice: () => {} });
  try {
    for (let attempt = 0; attempt < 80 && found.size < expected; attempt += 1) {
      const rows = await fennec<{ phone: string; id: string; name: string; company: string | null; owner_email: string | null }[]>`
        select c.normalized_phone as phone, c.id, trim(c.first_name || ' ' || coalesce(c.last_name, '')) as name, co.name as company,
          u.email as owner_email
        from contacts c left join companies co on co.id = c.company_id
        left join lateral (select d.id, d.owner_id from deals d where d.status = 'open'
          and (d.contact_id = c.id or d.id in (select dc.deal_id from deal_contacts dc where dc.contact_id = c.id))
          order by (d.contact_id = c.id) desc, d.created_at limit 1) deal on true
        left join lateral (select l.owner_id from leads l where l.contact_id = c.id and l.status not in ('converted', 'nurture', 'disqualified')
          order by l.created_at desc, l.id desc limit 1) lead on deal.id is null
        left join users u on u.id = coalesce(deal.owner_id, lead.owner_id)
        where c.normalized_phone = any(${phones})`.catch(() => []);
      for (const r of rows) found.set(r.phone, { contactId: r.id, name: r.name, company: r.company, ownerEmail: r.owner_email });
      if (found.size < expected) {
        if (attempt === 0) console.log(`  waiting for Fennec's contacts (${found.size} of ${expected})...`);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  } finally {
    await fennec.end({ timeout: 5 });
  }
  return found;
}

/** A 16-bit PCM WAV at 8 kHz (what the player and the waveform read) whose sound rises where each channel's speaker is talking. */
function makeWav(channels: 1 | 2, durationMs: number, spans: Record<number, [number, number][]>): Buffer {
  const rate = 8000, frames = Math.ceil((durationMs * rate) / 1000);
  const data = Buffer.alloc(frames * channels * 2);
  let seed = 20_261_124;
  const rand = () => (seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) / 4_294_967_296 - 0.5;
  for (let ch = 1; ch <= channels; ch++) {
    const f0 = ch === 1 ? 190 : 125;
    for (let i = 0; i < frames; i++) {
      const ms = (i * 1000) / rate;
      const talking = (spans[ch] ?? []).some(([from, to]) => ms >= from && ms < to);
      const syllable = 0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * (2.6 + ch * 0.3) * (ms / 1000)));
      const level = talking ? 5200 * syllable : 55;
      const tone = Math.sin((2 * Math.PI * f0 * i) / rate) + 0.45 * Math.sin((2 * Math.PI * f0 * 2.01 * i) / rate);
      data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(level * (0.55 * tone + 0.9 * rand())))), (i * channels + (ch - 1)) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8, "ascii"); header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32); header.writeUInt16LE(16, 34); header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** The utterances of a recorded call, a few seconds apart, each as long as it takes to say (about 2.6 words a second). */
function utterancesOf(lines: [1 | 2, string][]): { channel: 1 | 2; startMs: number; endMs: number; text: string }[] {
  let t = 3000;
  return lines.map(([channel, text]) => {
    const spoken = Math.max(2500, Math.round((text.split(/\s+/).length / 2.6) * 1000));
    const u = { channel, startMs: t, endMs: t + spoken, text };
    t += spoken + 900;
    return u;
  });
}

/** Whether the recordings volume can be written here: with no room for the audio, no call gets a recording or a voicemail. */
async function storageWritable(dir: string): Promise<boolean> {
  try {
    await mkdir(path.join(dir, "recordings", "demo"), { recursive: true });
    await writeFile(path.join(dir, "recordings", "demo", ".probe"), "");
    return true;
  } catch (err) {
    console.log(`  recordings skipped: ${path.resolve(dir)} is not writable here (${(err as Error).message})`);
    return false;
  }
}

async function main(): Promise<void> {
  const [existing] = await sql<{ id: string }[]>`select id from users where lower(email) = ${email!} limit 1`;
  if (!existing) {
    await bootstrapAdmin(db, { email: email!, name: ME, password: password! });
    console.log(`  + admin ${email}`);
  } else {
    // The demo person goes by the same name in every app (a demo first seeded before had "Demo User").
    await sql`update users set name = ${ME} where id = ${existing.id} and name <> ${ME}`;
  }
  const [tenant] = await sql<{ tenant_id: string; client_id: string; queue_id: string }[]>`
    select c.tenant_id, c.id as client_id, q.id as queue_id from clients c join queues q on q.client_id = c.id and q.is_default limit 1`;
  if (!tenant) throw new Error("bootstrapAdmin made no tenant");
  const { tenant_id: tenantId, client_id: clientId, queue_id: queueId } = tenant;

  // The colleagues who take calls, and the lines (kept only if absent, so a later start changes nothing).
  const people: Record<string, string> = {};
  for (const [name, address, role] of [[ME, email!, "admin"], [RUTH, "ruth@example.com", "member"], [JONAH, "jonah@example.com", "member"]] as const) {
    const [row] = await sql<{ id: string }[]>`
      insert into users (id, email, name, role) values (${id("usr")}, ${address}, ${name}, ${role})
      on conflict (email) do update set name = users.name returning id`;
    people[name] = row!.id;
  }
  const lines: Record<string, string> = {};
  for (const [e164, label] of [[MAIN, "Larkmoor main line"], [SALES, "Larkmoor sales"], [SERVICE, "Larkmoor installs and service"]] as const) {
    const [row] = await sql<{ id: string }[]>`
      insert into numbers (id, e164, tenant_id, client_id, label) values (${id("num")}, ${e164}, ${tenantId}, ${clientId}, ${label})
      on conflict (e164) do update set label = excluded.label returning id`;
    lines[e164] = row!.id;
  }

  // Calls are told apart by their position in CALLS, so a start that already has some adds only the ones it lacks.
  const interactionIds = CALLS.map((_, n) => `int_d3m0larkmoor${String(n + 1).padStart(4, "0")}`);
  const have = new Set((await sql<{ id: string }[]>`select id from interactions where id = any(${interactionIds})`).map((r) => r.id));
  if (have.size === CALLS.length) {
    // A later start: demo/reanchor.sql has moved the calls, but not Reports' days and slots, whose keys collide when
    // shifted in place. They are only a fold of the log, so they are folded again from it.
    const folds = await sql<{ name: string }[]>`select tablename as name from pg_tables where schemaname = 'public' and tablename like ${"report\\_%"}`;
    await sql.unsafe(`truncate ${folds.map((t) => `"${t.name}"`).join(", ")}`);
    const pass = await projectReports({ maxRounds: 20 });
    console.log(`  calls already exist; Reports folded again (${pass.derived} calls)`);
    return;
  }

  const storageDir = process.env.STORAGE_DIR ?? "./data";
  const canRecord = await storageWritable(storageDir);
  const calls = CALLS.map((call, n) => ({ call, n })).filter(({ call }) => canRecord || call.dir !== "voicemail");
  const phones = [...new Set(CALLS.flatMap((c) => ("from" in c ? [c.from] : [c.to])).filter((p): p is string => !!p))];
  const contacts = await fennecContacts(phones);
  const fennecLink = fennecOrigin?.replace(/\/+$/, "");
  // Each call told to the suite as it closed (`cape.call.ended`, lib/suite-events/calls.ts), so Admin's week counts it
  // on its own day: under the organisation Fennec's link names (demo/seed/fennec-demo.ts' orgId), and only while
  // Admin is connected, as the engine tells it. The engine posts the outbox once it starts, after this seed.
  const suiteOrg = suiteEventsConfig() ? `org_${email!.split("@")[1]!.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}` : null;
  let recorded = 0;

  await sql.begin(async (tx) => {
    // One shift a day per person, ended: the engine is idle, so nobody is on the phones now.
    const shifts = new Map<string, string>();
    const shift = async (person: string, when: Date) => {
      const key = `${person}:${when.toISOString().slice(0, 10)}`;
      if (!shifts.has(key)) {
        const day = when.getTime() - (when.getTime() % DAY);
        const start = new Date(Math.min(day + 8 * HOUR, when.getTime() - 5 * MINUTE));
        const end = new Date(Math.max(Math.min(day + 17.5 * HOUR, now - MINUTE), when.getTime() + 30 * MINUTE));
        const session = id("ses");
        await tx`insert into agent_sessions (id, tenant_id, user_id, generation, state, user_agent, started_at, last_heartbeat_at, ended_at)
          values (${session}, ${tenantId}, ${people[person]!}, 1, 'ended', 'foxden demo seed', ${iso(start)}, ${iso(end)}, ${iso(end)})`;
        shifts.set(key, session);
      }
      return shifts.get(key)!;
    };
    const event = (interactionId: string, type: string, when: Date, payload: Record<string, unknown>, sessionGeneration?: number) => {
      const eventId = id("evt");
      return tx`insert into call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, agent_session_generation,
          occurred_at, recorded_at, timing_quality, completeness)
        values (${eventId}, ${tenantId}, ${clientId}, ${interactionId}, ${type}, ${JSON.stringify(payload)}::text::jsonb, 1, ${sessionGeneration ?? null},
          ${iso(when)}, ${iso(when)}, 'local', 'observed')`.then(() => eventId);
    };
    /**
     * What a recorded call leaves: the recording and its one imported segment (with a real file on the recordings volume),
     * the transcript with each utterance an offset into it, the AI pass's summary, and the events the call's timeline reads.
     * `channels` 2 is the customer-leg profile (customer on 1, agent on 2), 1 the voicemail profile.
     */
    const record = async (interactionId: string, start: Date, capturingAt: Date, end: Date, channels: 1 | 2, rec: Rec, outcomeSet: string, outcome: string | null) => {
      const spoken = utterancesOf(rec.lines);
      const durationMs = spoken[spoken.length - 1]!.endMs + 1500;
      const recordingId = id("rec"), segmentId = `rsg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const key = `recordings/demo/${segmentId}.wav`;
      const audio = makeWav(channels, durationMs, { 1: spoken.filter((u) => u.channel === 1).map((u) => [u.startMs, u.endMs]), 2: spoken.filter((u) => u.channel === 2).map((u) => [u.startMs, u.endMs]) });
      await writeFile(path.join(storageDir, key), audio);
      const sha = createHash("sha256").update(audio).digest("hex");
      const profile = channels === 2 ? "twilio-b-customer-leg" : "twilio-v-voicemail";
      await tx`insert into recordings (id, interaction_id, profile_id, mode, policy_version, notice_requirement, retention_class, state, created_at)
        values (${recordingId}, ${interactionId}, ${profile}, 'auto', ${channels === 2 ? "demo" : "m1-voicemail-demo"}, ${channels === 2 ? "inbound-notice" : "voicemail-prompt"},
          ${channels === 2 ? "m1-call" : "m1-voicemail"}, 'imported', ${iso(start)})`;
      await tx`insert into recording_segments (id, recording_id, profile_id, declared_channels, channel_map, capture_started_at, capture_stop_boundary, capture_stop_verified,
          import_state, storage_key, sha256, duration_ms, created_at)
        values (${segmentId}, ${recordingId}, ${profile}, ${channels}, ${JSON.stringify(channels === 2 ? { 1: "customer", 2: "agent" } : { 1: "customer" })}::text::jsonb,
          ${iso(capturingAt)}, 'call-ended', 'yes', 'imported', ${key}, ${sha}, ${durationMs}, ${iso(capturingAt)})`;
      await tx`insert into call_ai (segment_id, interaction_id, tenant_id, client_id, owner, state, created_at, updated_at)
        values (${segmentId}, ${interactionId}, ${tenantId}, ${clientId}, 'cape', 'ready', ${iso(end)}, ${iso(new Date(end.getTime() + 3 * MINUTE))})`;
      const transcriptId = id("trn");
      const lanes = ([1, 2] as const).filter((c) => c <= channels).map((c) => ({ channel: c, role: c === 1 ? "customer" : "agent",
        utterances: spoken.filter((u) => u.channel === c).map((u) => ({ startMs: u.startMs, endMs: u.endMs, text: u.text, lang: "en", confidence: 0.94 })) }));
      await tx`insert into transcripts (id, segment_id, interaction_id, tenant_id, client_id, revision, ownership_generation, stt_route, stt_model, channels, redactions, audio_sha256, created_at)
        values (${transcriptId}, ${segmentId}, ${interactionId}, ${tenantId}, ${clientId}, 1, 1, 'demo-seed', 'demo-seed', ${JSON.stringify(lanes)}::text::jsonb, '{}'::jsonb, ${sha},
          ${iso(new Date(end.getTime() + 2 * MINUTE))})`;
      await tx`insert into call_analyses (id, segment_id, interaction_id, tenant_id, client_id, transcript_id, transcript_revision, ownership_generation, llm_route, model, prompt_version,
          outcome_set, summary, suggested_outcome, outcome_confidence, follow_up, flags, created_at)
        values (${id("ana")}, ${segmentId}, ${interactionId}, ${tenantId}, ${clientId}, ${transcriptId}, 1, 1, 'demo-seed', 'demo-seed', 'demo-1', ${outcomeSet},
          ${JSON.stringify(rec.summary)}::text::jsonb, ${outcome}, ${outcome ? 0.9 : null}, ${rec.followUp}, ARRAY[]::text[], ${iso(new Date(end.getTime() + 3 * MINUTE))})`;
      await event(interactionId, "recording.capturing", capturingAt, { recordingId, segmentId });
      return { recordingId, segmentId, durationMs, sha, channels, finish: async () => {
        await event(interactionId, "recording.completed", end, { recordingId, segmentId, providerChannels: String(channels), durationSeconds: Math.round(durationMs / 1000), durationMs });
        await event(interactionId, "recording.imported", new Date(end.getTime() + 20_000), { recordingId, segmentId, importState: "imported", sha256: sha });
      } };
    };

    for (const { call, n } of calls) {
      const interactionId = interactionIds[n]!;
      if (have.has(interactionId)) continue;
      const voicemail = call.dir === "voicemail";
      const inbound = call.dir === "in" || call.dir === "missed" || voicemail;
      const other = "from" in call ? call.from : call.to;
      const lineId = lines[(("line" in call && call.line) || (call.dir === "out" || call.dir === "out-unanswered" ? SALES : MAIN))]!;
      const start = call.when;
      const answered = call.dir === "in" || call.dir === "out";
      const end = new Date(start.getTime() + (answered ? (call as { minutes: number }).minutes * MINUTE : call.dir === "missed" ? call.waitSeconds * 1000
        : voicemail ? (call.seconds + 20) * 1000 : 40_000));
      const agentName = "agent" in call ? call.agent : null;
      const systemOutcome = answered ? "handled" : call.dir === "missed" ? call.reason : voicemail ? "voicemail" : (call as { result: string }).result;

      await tx`insert into interactions (id, tenant_id, client_id, direction, state, outcome, started_at, closed_at, number_id, owner_user_id)
        values (${interactionId}, ${tenantId}, ${clientId}, ${inbound ? "inbound" : "outbound"}, 'closed', ${systemOutcome}, ${iso(start)}, ${iso(end)},
          ${lineId}, ${answered && agentName ? people[agentName]! : null})`;
      await tx`insert into caller_numbers (interaction_id, number_class, e164, tenant_id, client_id, started_at, number_key)
        values (${interactionId}, ${other ? "presented" : "withheld"}, ${other}, ${tenantId}, ${clientId}, ${iso(start)},
          ${other ? numberKey(secret!, tenantId, other) : null})`;

      const customerLeg = id("leg");
      await tx`insert into legs (id, interaction_id, tenant_id, role, state, end_initiator, started_at, answered_at, ended_at, end_cause)
        values (${customerLeg}, ${interactionId}, ${tenantId}, 'customer', 'ended', ${answered ? "customer" : (call.dir === "missed" && call.reason === "abandoned") || voicemail ? "customer" : "system"},
          ${iso(start)}, ${answered || voicemail ? iso(new Date(start.getTime() + 15_000)) : null}, ${iso(end)}, ${answered ? "completed" : voicemail ? "voicemail-completed" : systemOutcome})`;
      let agentLeg: string | null = null;
      let session: string | null = null;
      if (agentName) {
        session = await shift(agentName, start);
        agentLeg = id("leg");
        await tx`insert into legs (id, interaction_id, tenant_id, role, state, agent_session_id, agent_session_generation, end_initiator,
            started_at, answered_at, ended_at, end_cause)
          values (${agentLeg}, ${interactionId}, ${tenantId}, 'agent', 'ended', ${session}, 1, ${answered ? "agent" : "system"},
            ${iso(start)}, ${answered ? iso(new Date(start.getTime() + 10_000)) : null}, ${iso(end)}, 'completed')`;
      }

      const t = (seconds: number) => new Date(start.getTime() + seconds * 1000);
      // An inbound call's wait in the queue: what Reports count (answered, abandoned, timed out, service level).
      if (inbound && !voicemail) {
        const waitMs = call.dir === "in" ? 12_000 + (n % 4) * 7_000 : (call as { waitSeconds: number }).waitSeconds * 1000;
        const exitReason = call.dir === "in" ? "answered" : (call as { reason: string }).reason === "closed-hours" ? "timed-out" : (call as { reason: string }).reason;
        await tx`insert into queue_visits (id, tenant_id, client_id, interaction_id, queue_id, entered_at, max_wait_seconds, state, exit_reason,
            exited_at, accepted_at, wait_ms, wait_completeness, sl_threshold_seconds, short_abandon_seconds)
          values (${id("qvs")}, ${tenantId}, ${clientId}, ${interactionId}, ${queueId}, ${iso(t(3))}, 120, 'left', ${exitReason},
            ${iso(t(3 + waitMs / 1000))}, ${call.dir === "in" ? iso(t(3 + waitMs / 1000)) : null}, ${waitMs}, 'observed', 20, 5)`;
      }
      if (voicemail) {
        await event(interactionId, "inbound.plan_committed", start, { numberId: lineId, treatment: "voicemail", treatmentReason: call.reason });
      } else if (inbound) {
        await event(interactionId, "inbound.plan_committed", start, { numberId: lineId, queueId, template: "straight-to-queue" });
        if (agentLeg) await event(interactionId, "member.joined", t(15), { legId: agentLeg, role: "agent" }, 1);
      } else {
        await event(interactionId, "outbound.dial_committed", start, { numberId: lineId, purpose: (call as { purpose: string }).purpose, legId: customerLeg }, 1);
        if (answered) await event(interactionId, "outbound.answered", t(15), { legId: customerLeg });
        await event(interactionId, "outbound.ended", end, { legId: customerLeg, result: answered ? "completed" : systemOutcome });
      }
      // A recorded call or voicemail: the file, the transcript and the summary, before the call's end is told.
      let made: Awaited<ReturnType<typeof record>> | null = null;
      if (canRecord && (call.dir === "in" || call.dir === "out") && call.rec) {
        made = await record(interactionId, start, t(15), end, 2, call.rec, (call.dir === "in" ? SETS.inbound : SETS.outbound).outcomeSet, call.outcome);
      } else if (voicemail) {
        made = await record(interactionId, start, t(12), end, 1, { lines: call.lines.map((text) => [1, text] as [1, string]), summary: call.summary, followUp: call.followUp },
          SETS.inbound.outcomeSet, null);
      }
      await event(interactionId, "leg.ended", end, { legId: customerLeg, cause: answered ? "completed" : voicemail ? "voicemail-completed" : systemOutcome });
      await event(interactionId, "interaction.closed", end, { outcome: systemOutcome });
      if (made) { await made.finish(); recorded += 1; }

      if ((call.dir === "in" || call.dir === "out") && agentLeg && session) {
        const set = call.dir === "in" ? SETS.inbound : SETS.outbound;
        const group = call.dir === "out" ? { group: ["left_voicemail", "machine_no_message"].includes(call.outcome) ? "no-contact" : "connected", markDone: false } : {};
        const wrapUp = await event(interactionId, "wrapup.recorded", new Date(end.getTime() + 45_000),
          { outcome: call.outcome, ...set, flags: {}, ...group, hasNote: true, agentSessionId: session, legId: agentLeg }, 1);
        await tx`insert into wrapup_notes (event_id, interaction_id, tenant_id, note, created_at)
          values (${wrapUp}, ${interactionId}, ${tenantId}, ${call.note}, ${iso(new Date(end.getTime() + 45_000))})`;
        // The callback the wrap-up booked: one open per call, for the agent (or the team), due in the future.
        if (call.callback && agentName) {
          const due = new Date(Math.max(today + call.callback.days * DAY + call.callback.hour * HOUR, now + 3 * HOUR));
          await tx`insert into callbacks (id, tenant_id, client_id, interaction_id, e164, number_id, purpose, owner_kind, owner_user_id, due_at, zone, zone_source, requested, note, state, created_by, created_at, updated_at)
            values (${id("cbk")}, ${tenantId}, ${clientId}, ${interactionId}, ${other!}, ${lineId}, ${call.dir === "out" ? call.purpose : "reply"}, ${call.callback.team ? "team" : "user"},
              ${call.callback.team ? null : people[agentName]!}, ${iso(due)}, 'America/New_York', 'line', true, ${call.note.slice(0, 480)}, 'pending', ${people[agentName]!},
              ${iso(new Date(end.getTime() + 45_000))}, ${iso(new Date(end.getTime() + 45_000))})`;
        }
      }
      if (call.dir === "missed" || voicemail) {
        const done = call.done;
        const doneAt = done ? new Date(end.getTime() + (voicemail ? 14 * HOUR : 90 * MINUTE)) : null;
        const when = doneAt && doneAt.getTime() > now ? new Date(now - MINUTE) : doneAt;
        await tx`insert into worklist_items (id, tenant_id, client_id, interaction_id, number_id, kind, reason, segment_id, state, done_by, done_at, done_note, created_at, updated_at)
          values (${id("wli")}, ${tenantId}, ${clientId}, ${interactionId}, ${lineId}, ${voicemail ? "voicemail" : "missed"}, ${call.reason}, ${made?.segmentId ?? null}, ${done ? "done" : "open"},
            ${done ? people[done.by]! : null}, ${when && iso(when)}, ${done?.note ?? null}, ${iso(end)}, ${iso(when ?? end)})`;
      }
      if (suiteOrg) {
        const told = buildSuiteEvent({
          id: callEndedEventId(interactionId),
          type: "cape.call.ended",
          occurredAt: end,
          orgId: suiteOrg,
          subject: { callId: interactionId },
          data: {
            direction: inbound ? "inbound" : "outbound",
            startedAt: iso(start),
            durationSec: Math.round((end.getTime() - start.getTime()) / 1000),
            fennecContactId: (other && contacts.get(other)?.contactId) || null,
            transcript: !!made,
            notes: (call.dir === "in" || call.dir === "out") && !!agentLeg,
          },
        });
        await tx`insert into suite_event_outbox (id, event, created_at) values (${told.id}, ${JSON.stringify(told)}::text::jsonb, ${iso(end)})
          on conflict (id) do nothing`;
        await tx`update interactions set suite_org_id = ${suiteOrg} where id = ${interactionId}`;
      }
      console.log(`  + ${inbound ? "call from" : "call to"} ${(other && contacts.get(other)?.name) ?? other ?? "a withheld number"} (${start.toISOString().slice(0, 16).replace("T", " ")} UTC, ${systemOutcome})`);
    }

    // What Fennec answered for each number it knows, as the list shows it beside the call.
    for (const [e164, contact] of contacts) {
      const match = { contactId: contact.contactId, name: contact.name, company: contact.company,
        url: fennecLink ? `${fennecLink}/contacts/${contact.contactId}` : "", ownerEmail: contact.ownerEmail, doNotCall: false };
      await tx`insert into contact_matches (tenant_id, client_id, e164, matches, fetched_at, checked_at)
        values (${tenantId}, ${clientId}, ${e164}, ${JSON.stringify([match])}::text::jsonb, now(), now())
        on conflict (client_id, e164) do update set matches = excluded.matches`;
    }

    // The bell: what is waiting on the worklist for everyone (counted as the engine counts it), and two earlier ones already read.
    // Written as Cape's notifier writes them (lib/notifications/notify.ts): rendered words, group key `kind:subject`.
    const [open] = await tx<{ voicemail: number; missed: number }[]>`
      select count(*) filter (where kind = 'voicemail')::int as voicemail, count(*) filter (where kind = 'missed')::int as missed
      from worklist_items where tenant_id = ${tenantId} and state <> 'done'`;
    const plural = (n: number, one: string, more: string) => (n === 1 ? one : more.replace("#", String(n)));
    const worklistTitle = (kind: "voicemail" | "missed", n: number) => kind === "voicemail"
      ? plural(n, "A new voicemail is on the worklist", "# new voicemails are on the worklist")
      : plural(n, "A missed call is on the worklist", "# missed calls are on the worklist");
    for (const person of Object.values(people)) {
      for (const [kind, count] of [["voicemail", open!.voicemail], ["missed", open!.missed]] as const) {
        if (count > 0) await tx`insert into inbox_notices (id, user_id, topic, title, body, href, tone, group_key, count, created_at)
          values (${id("ntf")}, ${person}, 'worklist', ${worklistTitle(kind, count)}, null, '/worklist', 'accent', ${`${kind}:`}, ${count}, ${iso(new Date(now - 20 * MINUTE))})
          on conflict do nothing`;
      }
      await tx`insert into inbox_notices (id, user_id, topic, title, body, href, tone, group_key, count, read_at, created_at)
        values (${id("ntf")}, ${person}, 'worklist', ${worklistTitle("missed", 2)}, null, '/worklist', 'accent', 'missed:', 2, ${iso(new Date(now - 2 * DAY))}, ${iso(new Date(now - 3 * DAY))})`;
    }
  });
  // Reports are the engine's projector's fold of the log, which an idle engine never runs: one pass now, Cape's own.
  const pass = await projectReports({ maxRounds: 20 });
  console.log(`  Cape demo data ready (${calls.length - have.size} calls, ${recorded} recorded with transcripts, ${contacts.size} numbers matched to Fennec contacts, ${pass.derived} folded into Reports)`);
}

const close = () => Promise.all([closeDb(), sql.end({ timeout: 5 })]);
main()
  .then(close)
  .catch(async (err) => {
    console.error(err);
    await close();
    process.exit(1);
  });
