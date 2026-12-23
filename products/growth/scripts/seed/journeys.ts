import { and, eq, sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { refreshCounts } from "@/lib/campaigns/counts";
import type { Db } from "@/lib/db/client";
import { campaignLinks, journeys, journeyVersions } from "@/lib/db/schema";
import { blankDocument, type EmailDocument } from "@/lib/design/document";
import { MAILABILITY_JOINS, recordConsent, WHY_NOT_MAILABLE } from "@/lib/audience/consent";
import { carrierFor } from "@/lib/journeys/carriers";
import { fillTaskFields } from "@/lib/journeys/fennec-tasks";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { localDay, localTime } from "@/lib/journeys/time";
import { createForm, listForms } from "@/lib/forms/forms";
import { listSenders } from "@/lib/mail/senders";
import type { EmailStep, JourneyDefinition, Step } from "@/lib/journeys/definition";
import { createJourney, updateJourney, updateJourneyEmail } from "@/lib/journeys/drafts";
import { publishJourney, startJourney } from "@/lib/journeys/release";
import { type SeedCtx, ZONE } from "./ctx";
import { storyContacts } from "./story-people";

/**
 * Made by name, so a second run changes nothing. It may rely on release 1's data and on the areas seeded
 * before it (`./areas.ts`).
 */
export async function seedJourneys(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, topics } = ctx;
  const have = new Set((await db.select({ name: journeys.name }).from(journeys)).map((j) => j.name));
  const [sender] = (await listSenders(db)).filter((s) => s.isDefault && !s.archivedAt);
  const senderId = sender?.id ?? null;

  if (!have.has(WELCOME.name)) {
    // Form joiners enter Welcome as they joined, once every part has added its people (writeWelcomeJoiners).
    // The 64 written as its history are the others first; the latest joiners fill the last places, whose
    // passes start latest.
    const confirmed = sql`(SELECT min(f.confirmed_at) FROM form_signups f WHERE f.contact_id = c.id AND c.source = 'form' AND f.state = 'confirmed' AND ${topics.newsletter} = ANY(f.topic_ids))`;
    // By address, never a run's random id; nobody a story names (some of the 64 unsubscribe on the way).
    const story = [...(await storyContacts(db)), ""];
    const contacts = ((await db.execute(sql`
      SELECT c.id FROM contacts c ${MAILABILITY_JOINS(topics.newsletter)}
      WHERE (${WHY_NOT_MAILABLE}) IS NULL AND s.state = 'subscribed' AND c.source <> 'import' AND c.id NOT IN ${story}
      ORDER BY coalesce(${confirmed} >= ${new Date(ctx.now.getTime() - 30 * DAY).toISOString()}, false), ${confirmed} NULLS FIRST, md5(lower(c.email))
      LIMIT 64`)) as unknown as Array<{ id: string }>).map((r) => r.id);
    if (contacts.length === 64) await writeWelcomeHistory(db, { by: tamsin, now: ctx.now, contacts, topicId: topics.newsletter, senderId });
  }
  if (!have.has(YEAR.name)) await seedAnniversary(ctx, senderId);
  if (!have.has(TRADE.name)) await seedTradeAsk(ctx, senderId);
  if (!have.has(WIN_BACK.name)) await seedWinBack(ctx, senderId);

  // At the moments their records hold.
  await db.execute(sql`
    UPDATE audit_events a SET at = CASE a.action
        WHEN 'journey.created' THEN j.created_at
        WHEN 'journey.updated' THEN j.created_at + interval '10 minutes'
        WHEN 'journey.started' THEN coalesce(j.started_at, a.at)
        WHEN 'journey.asked' THEN coalesce((SELECT v.asked_at FROM journey_versions v WHERE v.journey_id = j.id AND v.state = 'waiting'), a.at)
        WHEN 'journey.published' THEN coalesce((SELECT max(v.published_at) FROM journey_versions v WHERE v.journey_id = j.id), a.at)
        ELSE a.at END
    FROM journeys j
    WHERE a.target_type = 'journey' AND a.target_id = j.id AND a.at > ${new Date(ctx.now.getTime() - HOUR).toISOString()}`);

  const [n] = (await db.execute(sql`
    SELECT count(*)::int AS all, count(*) FILTER (WHERE state = 'live')::int AS live,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM journey_versions v WHERE v.journey_id = journeys.id AND v.state = 'waiting'))::int AS waiting,
      count(*) FILTER (WHERE state = 'draft' AND NOT EXISTS (SELECT 1 FROM journey_versions v WHERE v.journey_id = journeys.id AND v.state = 'waiting'))::int AS drafts,
      (SELECT count(*)::int FROM journey_enrolments) AS passes
    FROM journeys`)) as unknown as Array<{ all: number; live: number; waiting: number; drafts: number; passes: number }>;
  console.log(`Journeys: ${n?.all ?? 0} (${n?.live ?? 0} live, ${n?.waiting ?? 0} waiting for a person, ${n?.drafts ?? 0} ${n?.drafts === 1 ? "draft" : "drafts"}), ${n?.passes ?? 0} people's passes through them`);
}

/** Release 1's rule, as a campaign reads it; the first `n` by id, leaving out `not`. */
async function mailable(db: Db, topicId: string, n: number, not: readonly string[]): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT c.id FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE (${WHY_NOT_MAILABLE}) IS NULL AND s.state = 'subscribed' AND c.source <> 'import'
      ${not.length ? sql`AND c.id NOT IN ${not}` : sql``}
    ORDER BY md5(lower(c.email)) LIMIT ${n}`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

const YEAR = { name: "A year with Larkmoor", subject: "A year with us: what changed at the yard" };
const TRADE = {
  name: "Trade enquiry follow-up",
  form: "Trade account enquiry",
  note: "Trade enquiries wait two days for a reply now; this sends the price book the same hour.",
};
const WIN_BACK = { name: "Win back quiet readers" };

async function seedAnniversary(ctx: SeedCtx, senderId: string | null): Promise<void> {
  const { db, tamsin, topics, now } = ctx;
  const welcome = (await db.execute(sql`SELECT e.contact_id AS id FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id WHERE j.name = ${WELCOME.name}`)) as unknown as Array<{ id: string }>;
  const six = await mailable(db, topics.newsletter, 6, welcome.map((w) => w.id));
  if (six.length < 6) return;
  const startedAt = new Date(now.getTime() - DAY - 2 * HOUR);
  const made = await createJourney(db, tamsin, { name: YEAR.name, timeZone: ZONE }, new Date(startedAt.getTime() - 3 * DAY));
  if ("error" in made) throw new Error(made.error);
  const saved = await updateJourney(
    db,
    tamsin,
    made.id,
    {
      description: "A note to each reader on the day they joined us, a year on.",
      definition: {
        topic_id: topics.newsletter,
        sender_id: senderId,
        time_zone: ZONE,
        trigger: { kind: "date", date: "added", attribute_key: null, time: "09:00" },
        steps: [
          {
            kind: "email",
            label: "A year with us",
            subject: YEAR.subject,
            document: letter("A year with us", "It is a year since you joined our list. Since then we have added a second yard, a Saturday delivery round and a trade counter that opens at seven.", { label: "See what changed", href: "https://larkmoor-supply.example/a-year" }, "A year of the yard, in three changes."),
          },
        ],
      },
    },
    new Date(startedAt.getTime() - 2 * DAY),
  );
  if ("error" in saved) throw new Error(saved.error);
  const live = await startJourney(db, tamsin, made.id, { via: "screen" }, startedAt);
  if ("error" in live) throw new Error(live.error);
  // Two whose day has come (yesterday, today), four tomorrow.
  const ago = [366, 365, 364, 364, 364, 364];
  for (let i = 0; i < 6; i++) {
    const added = new Date(now.getTime() - ago[i]! * DAY);
    added.setUTCHours(8, 30 + i, 0, 0);
    await db.execute(sql`UPDATE contacts SET created_at = ${added.toISOString()} WHERE id = ${six[i]}`);
  }
  const step = live.version.definition.steps[0] as EmailStep;
  const carrier = await db.transaction((tx) => carrierFor(tx, { id: made.id, name: YEAR.name, startedBy: tamsin.id }, { versionId: live.version.id, definition: live.version.definition, step }, 1, startedAt));
  if ("error" in carrier) throw new Error(carrier.error);
  for (let i = 0; i < 2; i++) {
    const entered = new Date(now.getTime() - (1 - i) * DAY);
    entered.setUTCHours(9, 1 + i, 0, 0);
    if (entered > now) continue;
    const sent = new Date(entered.getTime() + MIN);
    const enrolmentId = `jen_seedyear${six[i]!.slice(-8)}`;
    await db.execute(sql`
      INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, attempts, allowance_taken, queued_at, sent_at, delivered_at, first_attempt_at, opens, first_opened_at, last_opened_at, updated_at)
      SELECT ${carrier.id}, c.id, c.email, 'delivered', 1, true, ${sent.toISOString()}, ${sent.toISOString()}, ${new Date(sent.getTime() + 20_000).toISOString()}, ${sent.toISOString()},
        ${i === 0 ? 1 : 0}, ${i === 0 ? new Date(sent.getTime() + 2 * HOUR).toISOString() : null}, ${i === 0 ? new Date(sent.getTime() + 2 * HOUR).toISOString() : null}, ${sent.toISOString()}
      FROM contacts c WHERE c.id = ${six[i]} ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO journey_enrolments (id, journey_id, version_id, contact_id, round, entry_key, entered_at, active_at, state, ended_at, exit_reason)
      VALUES (${enrolmentId}, ${made.id}, ${live.version.id}, ${six[i]}, 1, ${`date:${six[i]}:${entered.getUTCFullYear()}`}, ${entered.toISOString()}, ${entered.toISOString()}, 'done', ${new Date(sent.getTime() + MIN).toISOString()}, 'finished')
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO journey_step_runs (enrolment_id, journey_id, version_id, step_id, kind, started_at, finished_at, outcome, carrier_id)
      VALUES (${enrolmentId}, ${made.id}, ${live.version.id}, ${step.id}, 'email', ${entered.toISOString()}, ${sent.toISOString()}, 'sent', ${carrier.id})
      ON CONFLICT DO NOTHING`);
  }
  await refreshCounts(db, carrier.id);
  // The days scanned so far are the two above; the engine takes it from there.
  const today = localDay(now, ZONE);
  const through = now >= localTime(today, "09:00", ZONE) ? today : localDay(new Date(now.getTime() - DAY), ZONE);
  await db.update(journeys).set({ datesThrough: through, nextScanAt: new Date(Date.now() + MIN), nextCheckAt: new Date(Date.now() + 5 * MIN), watchFrom: startedAt }).where(eq(journeys.id, made.id));
}

/** The agent asked to start it through a tool, so it waits for Tamsin. */
async function seedTradeAsk(ctx: SeedCtx, senderId: string | null): Promise<void> {
  const { db, tamsin, agent, topics, now } = ctx;
  const forms = await listForms(db);
  let form = forms.find((f) => f.name === TRADE.form)?.id ?? null;
  if (!form) {
    const made = await createForm(db, tamsin, {
      name: TRADE.form,
      title: "Open a trade account",
      intro: "Tell us who you are and we will set up your trade prices.",
      topicMode: "one",
      topicIds: [topics.product],
      fields: [
        { field: "first_name", label: "First name", required: true },
        { field: "company", label: "Company", required: true },
      ],
      consentWording: "Yes, send me Larkmoor's product updates and trade prices by email. I can unsubscribe at any time with the link in every email.",
      afterMessage: "Thank you. Our trade desk will be in touch, and the price book is on its way.",
      tags: ["trade-enquiry"],
    }, { via: "screen" });
    if ("error" in made) throw new Error(`${TRADE.form}: ${made.error}`);
    form = made.id;
  }
  const askedAt = new Date(now.getTime() - 3 * HOUR);
  const made = await createJourney(db, agent, { name: TRADE.name, timeZone: ZONE }, new Date(askedAt.getTime() - 20 * MIN));
  if ("error" in made) throw new Error(made.error);
  const saved = await updateJourney(
    db,
    agent,
    made.id,
    {
      description: "The price book the hour someone asks for a trade account, and a word from the trade desk the next day.",
      definition: {
        topic_id: topics.product,
        sender_id: senderId,
        time_zone: ZONE,
        trigger: { kind: "form_signup", form_id: form },
        steps: [
          { kind: "email", label: "The price book", subject: "Your trade price book", document: LETTERS.e3() },
          { kind: "wait", label: "Wait 1 day", for: { amount: 1, unit: "days" } },
          { kind: "email", label: "From the trade desk", subject: "Your trade account: what happens next", document: LETTERS.e2() },
        ],
      },
    },
    new Date(askedAt.getTime() - 10 * MIN),
  );
  if ("error" in saved) throw new Error(saved.error);
  const asked = await startJourney(db, agent, made.id, { via: "tool", note: TRADE.note }, askedAt);
  if ("error" in asked) throw new Error(asked.error);
  if (!asked.waiting) throw new Error(`${TRADE.name} started without a person: the demo's hold should be on.`);
}

async function seedWinBack(ctx: SeedCtx, senderId: string | null): Promise<void> {
  const { db, tamsin, topics, now } = ctx;
  const made = await createJourney(db, tamsin, { starter: "win_back", name: WIN_BACK.name, topicId: topics.newsletter, senderId, timeZone: ZONE }, new Date(now.getTime() - 2 * DAY));
  if ("error" in made) throw new Error(made.error);
  const j = await journeyWithVersions(db, made.id);
  const def = structuredClone(workingVersion(j!)!.definition);
  const [first, , branch] = def.steps as [EmailStep, Step, Extract<Step, { kind: "branch" }>];
  first.subject = "Still want to hear from us?";
  first.document = letter("Still want to hear from us?", "We have not heard from you in a while. If the newsletter is not for you any more, there is a link at the bottom to stop it; if it is, there is a lot new at the yard.", { label: "See what is new", href: "https://larkmoor-supply.example/new" }, "One click keeps you on the list.");
  const last = branch.no[0] as EmailStep;
  last.subject = "Last one unless you say so";
  last.document = letter("Last one unless you say so", "This is the last email we will send you unless you click below. No hard feelings: the yard is always open.", { label: "Keep me on the list", href: "https://larkmoor-supply.example/stay" }, "Click once to stay.");
  const saved = await updateJourney(db, tamsin, made.id, { definition: def }, new Date(now.getTime() - 2 * DAY + 20 * MIN));
  if ("error" in saved) throw new Error(saved.error);
}

// "Welcome to Larkmoor": a month of history, its numbers fixed (the results test reads the same).

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const WELCOME = {
  name: "Welcome to Larkmoor",
  subjects: {
    e1: "Welcome to the yard",
    e2v1: "Three questions trade customers ask us",
    e2: "Three things trade customers ask us first",
    e3: "In case you missed it: the price book",
  },
  numbers: {
    entered: 64,
    finished: 41,
    wait5: 9,
    wait2: 6,
    queued: 3,
    left: { unsubscribedE1: 2, unsubscribedE2: 1, removed: 2 },
    e1: { sent: 61, delivered: 58, opened: 36, clickedByPeople: 17, onlyScanners: 2 },
    e2: { sent: 51, clickedByPeople: 11 },
    branch: { yes: 21, no: 20 },
    e3: { sent: 20, clickedByPeople: 3 },
    goal: { reached: 24, of: 46 },
    published: { moved: 18, stayed: 0 },
  },
} as const;

export interface WelcomeHistory {
  journeyId: string;
  v1: string;
  v2: string;
  steps: { e1: string; w2: string; e2: string; w5: string; branch: string; e3: string };
}

export function letter(heading: string, line: string, button: { label: string; href: string }, preheader: string): EmailDocument {
  const doc = blankDocument();
  return {
    ...doc,
    settings: { ...doc.settings, preheader },
    blocks: [
      { type: "heading", id: "head01", align: "left", level: 1, content: [{ type: "text", text: heading }] },
      {
        type: "text",
        id: "text01",
        align: "left",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "mergeField", attrs: { field: "first_name", fallback: "there" } }, { type: "text", text: "," }] },
            { type: "paragraph", content: [{ type: "text", text: line }] },
          ],
        },
      },
      { type: "button", id: "butn01", label: button.label, href: button.href, align: "left" },
      { type: "text", id: "text02", align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Tamsin Reed, Larkmoor Supply Co." }] }] } },
    ],
  } as EmailDocument;
}

const LETTERS = {
  e1: () => letter("Welcome to the yard", "Thank you for joining. Every month we write about new stock, trade prices and what is on at the yard.", { label: "See what is in stock", href: "https://larkmoor-supply.example/stock" }, "What to expect from us, and where to start."),
  e2: () => letter("Three things trade customers ask us first", "Can you deliver on a Saturday? Do you hold timber for a job? Is there a trade account? Yes, yes and yes.", { label: "Open a trade account", href: "https://larkmoor-supply.example/trade" }, "Delivery, held stock and the trade account."),
  e3: () => letter("In case you missed it: the price book", "Our trade price book for the season is out: every line we stock, with the price a trade account pays.", { label: "Read the price book", href: "https://larkmoor-supply.example/price-book" }, "This season's trade prices, in one place."),
};

function welcomeDefinition(topicId: string, senderId: string | null) {
  const email = (label: string, subject: string, document: EmailDocument) => ({ kind: "email", label, subject, document });
  return {
    topic_id: topicId,
    sender_id: senderId,
    time_zone: ZONE,
    trigger: { kind: "topic_joined", topic_id: topicId, include_imports: false },
    steps: [
      email("Email 1", WELCOME.subjects.e1, LETTERS.e1()),
      { kind: "wait", label: "Wait 2 days", for: { amount: 2, unit: "days" } },
      email("Email 2", WELCOME.subjects.e2v1, LETTERS.e2()),
      { kind: "wait", label: "Wait 5 days", for: { amount: 5, unit: "days" } },
      { kind: "branch", label: "Clicked in Email 1 or Email 2?", condition: { kind: "email", step_id: null, did: "clicked" }, yes: [], no: [email("Email 3", WELCOME.subjects.e3, LETTERS.e3())] },
    ],
    goal: { condition: { kind: "email", step_id: null, did: "clicked" }, within_days: 14 },
  };
}

type Group = "early_f" | "late_f" | "unsub_e1" | "unsub_e2" | "removed" | "wait5" | "wait2" | "queued";

interface Person {
  contactId: string;
  group: Group;
  entered: Date;
  /** Its place among the 41 who finished, for who clicked what. */
  f?: number;
}

/**
 * Ending at `now`, as the engine would have left it. The journey, its versions and its emails are made
 * by the real functions as `by`; the people's passes, step runs and copies are written with their times.
 * `contacts` are 64 contacts subscribed to the topic, mailable now.
 */
export async function writeWelcomeHistory(db: Db, input: { by: User; now: Date; contacts: readonly string[]; topicId: string; senderId: string | null }): Promise<WelcomeHistory> {
  if (input.contacts.length !== 64) throw new Error("The welcome history needs 64 contacts.");
  const { now, by } = input;
  const start = new Date(now.getTime() - 30 * DAY);
  const published = new Date(now.getTime() - 12 * DAY);
  const made = await createJourney(db, by, { name: WELCOME.name, timeZone: ZONE }, start);
  if ("error" in made) throw new Error(made.error);
  const v1Saved = await updateJourney(db, by, made.id, { description: "Three emails for each new Newsletter subscriber over their first week.", definition: welcomeDefinition(input.topicId, input.senderId) }, start);
  if ("error" in v1Saved) throw new Error(v1Saved.error);
  const v1 = await startJourney(db, by, made.id, { via: "screen" }, start);
  if ("error" in v1) throw new Error(v1.error);
  const [s1, s2, s3, s4, s5] = v1.version.definition.steps;
  const e3 = (s5 as { no: EmailStep[] }).no[0]!;
  const changed = await updateJourneyEmail(db, by, made.id, s3!.id, { subject: WELCOME.subjects.e2 }, published);
  if ("error" in changed) throw new Error(changed.error);
  const v2 = await publishJourney(db, by, made.id, { via: "screen" }, published);
  if ("error" in v2) throw new Error(v2.error);
  const steps = { e1: s1!.id, w2: s2!.id, e2: s3!.id, w5: s4!.id, branch: s5!.id, e3: e3.id };
  const defs: Record<string, JourneyDefinition> = { [v1.version.id]: v1.version.definition, [v2.version.id]: v2.version.definition };

  // The places run oldest first, so the people take them in the order they joined, and nobody enters
  // before they joined.
  const joined = new Map(((await db.execute(sql`SELECT id, created_at FROM contacts WHERE id IN ${input.contacts}`)) as unknown as Array<{ id: string; created_at: string }>).map((r) => [r.id, new Date(r.created_at).getTime()]));
  const c = [...input.contacts].sort((a, b) => (joined.get(a) ?? 0) - (joined.get(b) ?? 0));
  const people: Person[] = [];
  const spread = (from: number, to: number, i: number, n: number) => new Date(from + ((to - from) * (i + 0.5)) / n);
  const earlyFrom = start.getTime() + 10 * MIN;
  const earlyTo = now.getTime() - 19 * DAY - 20 * MIN;
  const odd: Record<number, Group> = { 3: "unsub_e1", 9: "unsub_e1", 15: "unsub_e2", 6: "removed", 21: "removed" };
  let f = 0;
  for (let i = 0; i < 28; i++) {
    const group = odd[i] ?? "early_f";
    people.push({ contactId: c[i]!, group, entered: spread(earlyFrom, earlyTo, i, 28), ...(group === "early_f" ? { f: f++ } : {}) });
  }
  for (let i = 0; i < 18; i++) people.push({ contactId: c[28 + i]!, group: "late_f", entered: spread(now.getTime() - 19 * DAY + HOUR, now.getTime() - 15 * DAY, i, 18), f: f++ });
  for (let i = 0; i < 9; i++) people.push({ contactId: c[46 + i]!, group: "wait5", entered: spread(now.getTime() - 6.5 * DAY, now.getTime() - 2.5 * DAY, i, 9) });
  for (let i = 0; i < 6; i++) people.push({ contactId: c[55 + i]!, group: "wait2", entered: spread(now.getTime() - 1.8 * DAY, now.getTime() - 2 * HOUR, i, 6) });
  for (let i = 0; i < 3; i++) people.push({ contactId: c[61 + i]!, group: "queued", entered: new Date(now.getTime() - 2 * MIN) });

  const run = welcomeRun(db, { id: made.id, name: WELCOME.name, startedBy: by.id }, { by, now, topicId: input.topicId, published, v1: v1.version.id, v2: v2.version.id, steps, defs });

  // The F places are the 41 who finished, in the order they entered.
  const w5p = people.filter((p) => p.group === "wait5");
  const w2p = people.filter((p) => p.group === "wait2");
  const e1Person = (p: Person) => (p.f !== undefined && p.f <= 13) || p === w5p[0] || p === w5p[1] || p === w2p[0];
  const e1Scanner = (p: Person) => p.f === 21 || p.f === 22;
  const e1Opened = (p: Person) => e1Person(p) || e1Scanner(p) || (p.f !== undefined && p.f >= 24 && p.f <= 38) || p.group === "unsub_e1";
  const e1Undelivered = (p: Person) => p === w2p[3] || p === w2p[4] || p === w2p[5];
  const e2Person = (p: Person) => (p.f !== undefined && p.f >= 12 && p.f <= 20) || p === w5p[2] || p === w5p[3];
  const yes = (p: Person) => p.f !== undefined && p.f <= 20;
  const e3Person = (p: Person) => p.f === 21 || p.f === 22 || p.f === 23;

  for (const p of people) {
    await writeWelcomePass(run, p, {
      versionId: p.group === "late_f" || p.entered >= published ? v2.version.id : v1.version.id,
      e1: { person: e1Person(p), scanner: e1Scanner(p), opened: e1Opened(p), undelivered: e1Undelivered(p) },
      e2: { person: e2Person(p), opened: e2Person(p) },
      e3: { person: e3Person(p), opened: e3Person(p) },
      yes: yes(p),
      goal: yes(p) || e3Person(p) ? new Date(p.entered.getTime() + 3 * HOUR) : null,
    });
  }

  for (const { id } of run.carriers.values()) await refreshCounts(db, id);
  // The publish moved the 18 in it then; the engine reads events only from now on (the people above are
  // history).
  await db.update(journeyVersions).set({ moved: WELCOME.numbers.published.moved, stayed: WELCOME.numbers.published.stayed }).where(eq(journeyVersions.id, v2.version.id));
  await db
    .update(journeys)
    .set({ scanFrom: new Date(Date.now() + 10 * MIN), nextScanAt: new Date(Date.now() + MIN), nextCheckAt: new Date(Date.now() + 5 * MIN), watchFrom: published, updatedAt: now })
    .where(eq(journeys.id, made.id));
  return { journeyId: made.id, v1: v1.version.id, v2: v2.version.id, steps };
}

type Carrier = { id: string; link: string | null };

interface WelcomeRun {
  db: Db;
  journeyId: string;
  by: User;
  now: Date;
  topicId: string;
  published: Date;
  steps: WelcomeHistory["steps"];
  carriers: Map<string, Carrier>;
  carrierAt: (stepKey: "e1" | "e2" | "e3", at: Date) => Promise<Carrier>;
}

interface PassHow {
  versionId: string;
  e1: { person?: boolean; scanner?: boolean; opened?: boolean; undelivered?: boolean };
  e2: { person?: boolean; opened?: boolean };
  e3: { person?: boolean; opened?: boolean };
  yes: boolean;
  goal: Date | null;
}

function welcomeRun(
  db: Db,
  journey: { id: string; name: string; startedBy: string | null },
  w: { by: User; now: Date; topicId: string; published: Date; v1: string; v2: string; steps: WelcomeHistory["steps"]; defs: Record<string, JourneyDefinition> },
): WelcomeRun {
  // Version 1's before the publish, version 2's after.
  const carriers = new Map<string, Carrier>();
  const carrierAt = async (stepKey: "e1" | "e2" | "e3", at: Date) => {
    const versionId = at < w.published ? w.v1 : w.v2;
    const key = `${versionId}:${stepKey}`;
    if (!carriers.has(key)) {
      const def = w.defs[versionId]!;
      const step = (stepKey === "e3" ? (def.steps[4] as { no: EmailStep[] }).no[0] : def.steps[stepKey === "e1" ? 0 : 2]) as EmailStep;
      const made = await db.transaction((tx) => carrierFor(tx, journey, { versionId, definition: def, step }, 1, at));
      if ("error" in made) throw new Error(made.error);
      const [link] = await db.select({ id: campaignLinks.id }).from(campaignLinks).where(and(eq(campaignLinks.campaignId, made.id), eq(campaignLinks.position, 1))).limit(1);
      carriers.set(key, { id: made.id, link: link?.id ?? null });
    }
    return carriers.get(key)!;
  };
  return { db, journeyId: journey.id, by: w.by, now: w.now, topicId: w.topicId, published: w.published, steps: w.steps, carriers, carrierAt };
}

/** As the engine would have left them at `run.now`. */
async function writeWelcomePass(run: WelcomeRun, p: Person, how: PassHow): Promise<void> {
  const { db, by, now, steps, journeyId, carrierAt } = run;
  {
    const t = p.entered.getTime();
    const at = (ms: number) => new Date(t + ms);
    const versionId = how.versionId;
    const enrolmentId = `jen_seed${p.contactId.slice(-12)}`;
    const runs: Array<{ step: string; kind: string; started: Date; finished: Date | null; outcome: string | null; carrier: string | null }> = [];
    const copy = async (stepKey: "e1" | "e2" | "e3", sentAt: Date, how: { person?: boolean; scanner?: boolean; opened?: boolean; undelivered?: boolean; unsubscribed?: Date | null; queued?: boolean }) => {
      const carrier = await carrierAt(stepKey, sentAt);
      const clicks = how.person || how.scanner ? 1 : 0;
      const clickAt = how.person ? new Date(sentAt.getTime() + 3 * HOUR) : how.scanner ? new Date(sentAt.getTime() + 20_000) : null;
      await db.execute(sql`
        INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, attempts, allowance_taken, queued_at, sent_at, delivered_at, first_attempt_at,
          opens, first_opened_at, last_opened_at, clicks, auto_clicks, first_clicked_at, last_clicked_at, clicked_links, unsubscribed_at, updated_at)
        SELECT ${carrier.id}, c.id, c.email, ${how.queued ? "queued" : how.undelivered ? "sent" : "delivered"}, ${how.queued ? 0 : 1}, ${!how.queued}, ${sentAt.toISOString()},
          ${how.queued ? null : sentAt.toISOString()}, ${how.queued || how.undelivered ? null : new Date(sentAt.getTime() + 20_000).toISOString()}, ${how.queued ? null : sentAt.toISOString()},
          ${how.opened ? 1 : 0}, ${how.opened ? new Date(sentAt.getTime() + HOUR).toISOString() : null}, ${how.opened ? new Date(sentAt.getTime() + HOUR).toISOString() : null},
          ${clicks}, ${how.scanner ? 1 : 0}, ${clickAt?.toISOString() ?? null}, ${clickAt?.toISOString() ?? null},
          ${clicks && carrier.link ? sql`ARRAY[${carrier.link}]::text[]` : sql`'{}'::text[]`}, ${how.unsubscribed?.toISOString() ?? null}, ${sentAt.toISOString()}
        FROM contacts c WHERE c.id = ${p.contactId}
        ON CONFLICT DO NOTHING`);
      if (clicks && carrier.link) await db.execute(sql`UPDATE campaign_links SET clicks = clicks + 1, people = people + 1 WHERE id = ${carrier.link}`);
      return carrier.id;
    };

    const e1At = at(MIN);
    if (p.group === "queued") {
      const id = await copy("e1", e1At, { queued: true });
      runs.push({ step: steps.e1, kind: "email", started: e1At, finished: null, outcome: null, carrier: id });
    } else {
      const unsub = p.group === "unsub_e1" ? at(3 * HOUR) : null;
      const id = await copy("e1", e1At, { ...how.e1, unsubscribed: unsub });
      runs.push({ step: steps.e1, kind: "email", started: e1At, finished: at(2 * MIN), outcome: "sent", carrier: id });
    }
    let state = "active";
    let stepId: string | null = null;
    let stepAt: Date | null = null;
    let waitingOn: string | null = null;
    let nextRunAt: Date | null = null;
    let carrierId: string | null = null;
    let ended: { at: Date; reason: string; detail: string | null; by: string | null } | null = null;
    if (p.group === "queued") {
      stepId = steps.e1;
      stepAt = e1At;
      waitingOn = "send";
      nextRunAt = new Date(now.getTime() + MIN);
      carrierId = runs[0]!.carrier;
    } else if (p.group === "unsub_e1") {
      ended = { at: at(3 * HOUR + MIN), reason: "not_mailable", detail: "unsubscribed", by: null };
    } else {
      const w2At = at(2 * MIN);
      if (p.group === "wait2" || p.group === "removed") {
        runs.push({ step: steps.w2, kind: "wait", started: w2At, finished: null, outcome: null, carrier: null });
        if (p.group === "removed") ended = { at: at(DAY), reason: "removed", detail: null, by: by.id };
        else {
          stepId = steps.w2;
          stepAt = w2At;
          waitingOn = "time";
          nextRunAt = new Date(w2At.getTime() + 2 * DAY);
        }
      } else {
        runs.push({ step: steps.w2, kind: "wait", started: w2At, finished: at(2 * DAY + 2 * MIN), outcome: "waited", carrier: null });
        const e2At = at(2 * DAY + 3 * MIN);
        const unsub = p.group === "unsub_e2" ? at(2 * DAY + 5 * HOUR) : null;
        const id = await copy("e2", e2At, { ...how.e2, unsubscribed: unsub });
        runs.push({ step: steps.e2, kind: "email", started: e2At, finished: at(2 * DAY + 4 * MIN), outcome: "sent", carrier: id });
        if (p.group === "unsub_e2") ended = { at: at(2 * DAY + 5 * HOUR + MIN), reason: "not_mailable", detail: "unsubscribed", by: null };
        else {
          const w5At = at(2 * DAY + 4 * MIN);
          if (p.group === "wait5") {
            runs.push({ step: steps.w5, kind: "wait", started: w5At, finished: null, outcome: null, carrier: null });
            stepId = steps.w5;
            stepAt = w5At;
            waitingOn = "time";
            nextRunAt = new Date(w5At.getTime() + 5 * DAY);
          } else {
            runs.push({ step: steps.w5, kind: "wait", started: w5At, finished: at(7 * DAY + 4 * MIN), outcome: "waited", carrier: null });
            const bAt = at(7 * DAY + 5 * MIN);
            runs.push({ step: steps.branch, kind: "branch", started: bAt, finished: bAt, outcome: how.yes ? "yes" : "no", carrier: null });
            if (!how.yes) {
              const id3 = await copy("e3", bAt, how.e3);
              runs.push({ step: steps.e3, kind: "email", started: bAt, finished: at(7 * DAY + 6 * MIN), outcome: "sent", carrier: id3 });
            }
            ended = { at: at(7 * DAY + 6 * MIN), reason: "finished", detail: null, by: null };
          }
        }
      }
    }
    if (ended) state = ended.reason === "finished" ? "done" : "left";
    const goal = how.goal;
    await db.execute(sql`
      INSERT INTO journey_enrolments (id, journey_id, version_id, contact_id, round, entry_key, entered_at, active_at, state, step_id, step_at, waiting_on, carrier_id, next_run_at,
        ended_at, exit_reason, exit_detail, ended_by, goal_met_at)
      VALUES (${enrolmentId}, ${journeyId}, ${versionId}, ${p.contactId}, 1, ${`seed:${p.contactId}`}, ${p.entered.toISOString()}, ${p.entered.toISOString()}, ${state}, ${stepId}, ${stepAt?.toISOString() ?? null},
        ${waitingOn}, ${carrierId}, ${nextRunAt?.toISOString() ?? null}, ${ended?.at.toISOString() ?? null}, ${ended?.reason ?? null}, ${ended?.detail ?? null}, ${ended?.by ?? null},
        ${goal?.toISOString() ?? null})
      ON CONFLICT DO NOTHING`);
    for (const r of runs) {
      await db.execute(sql`
        INSERT INTO journey_step_runs (enrolment_id, journey_id, version_id, step_id, kind, started_at, finished_at, outcome, carrier_id)
        VALUES (${enrolmentId}, ${journeyId}, ${versionId}, ${r.step}, ${r.kind}, ${r.started.toISOString()}, ${r.finished?.toISOString() ?? null}, ${r.outcome}, ${r.carrier})
        ON CONFLICT DO NOTHING`);
    }
    // On the topic too, by their own hand.
    if (p.group === "unsub_e1" || p.group === "unsub_e2") {
      await db.transaction((tx) => recordConsent(tx, [{ contactId: p.contactId, topicId: run.topicId, kind: "unsubscribed", basis: "consent", source: "contact" }]));
    }
  }
}

/** The same on a second run. */
const pick = (key: string, n: number) => [...key].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % n;

/**
 * Who joined the Newsletter while it ran and has no pass yet. Nothing that would happen after `now` is
 * written. Returns how many passes it wrote (none on a second run).
 */
export async function writeWelcomeJoiners(ctx: SeedCtx, joiners: ReadonlyArray<{ contactId: string; email: string; at: Date }>): Promise<number> {
  const { db, tamsin, now, topics } = ctx;
  const [journey] = await db.select().from(journeys).where(eq(journeys.name, WELCOME.name)).limit(1);
  if (!journey?.startedAt) return 0;
  const versions = await db.select().from(journeyVersions).where(eq(journeyVersions.journeyId, journey.id));
  const [v1, v2] = versions.filter((v) => v.publishedAt).sort((a, b) => a.publishedAt!.getTime() - b.publishedAt!.getTime());
  if (!v1 || !v2) return 0;
  const [s1, s2, s3, s4, s5] = v1.definition.steps;
  const steps = { e1: s1!.id, w2: s2!.id, e2: s3!.id, w5: s4!.id, branch: s5!.id, e3: (s5 as { no: EmailStep[] }).no[0]!.id };
  const published = v2.publishedAt!;
  const run = welcomeRun(db, { id: journey.id, name: journey.name, startedBy: journey.startedBy }, { by: tamsin, now, topicId: topics.newsletter, published, v1: v1.id, v2: v2.id, steps, defs: { [v1.id]: v1.definition, [v2.id]: v2.definition } });
  const have = new Set(((await db.execute(sql`SELECT contact_id FROM journey_enrolments WHERE journey_id = ${journey.id}`)) as unknown as Array<{ contact_id: string }>).map((r) => r.contact_id));
  const before = (at: Date) => at.getTime() <= now.getTime();
  let written = 0;
  let moved = 0;
  for (const j of [...joiners].sort((a, b) => a.at.getTime() - b.at.getTime() || a.email.localeCompare(b.email))) {
    if (have.has(j.contactId) || j.at < journey.startedAt || !before(new Date(j.at.getTime() + MIN))) continue;
    const t = j.at.getTime();
    const done = before(new Date(t + 7 * DAY + 6 * MIN));
    const group: Group = done ? "late_f" : before(new Date(t + 2 * DAY + 4 * MIN)) ? "wait5" : "wait2";
    // In version 1 only who had finished before the publish; who was part way through was moved to version
    // 2.
    const versionId = j.at < published && new Date(t + 7 * DAY + 6 * MIN) < published ? v1.id : v2.id;
    if (versionId === v2.id && j.at < published) moved++;
    const draw = (what: string, under: number) => pick(`welcome:${j.email.toLowerCase()}:${what}`, 100) < under;
    const click = (sentAt: number) => before(new Date(sentAt + 3 * HOUR));
    const e1At = t + MIN;
    const e2At = t + 2 * DAY + 3 * MIN;
    const bAt = t + 7 * DAY + 5 * MIN;
    const e1 = { person: draw("e1-click", 25) && click(e1At), opened: draw("e1-open", 55) && before(new Date(e1At + HOUR)) };
    const e2 = group === "wait2" ? {} : { person: draw("e2-click", 20) && click(e2At) };
    const yes = Boolean(e1.person || e2.person);
    const e3 = { person: !yes && draw("e3-click", 10) && click(bAt) };
    const firstClick = e1.person ? e1At : e2.person ? e2At : done && e3.person ? bAt : null;
    await writeWelcomePass(run, { contactId: j.contactId, group, entered: j.at }, {
      versionId,
      e1: { ...e1, opened: e1.opened || e1.person },
      e2: { ...e2, opened: e2.person },
      e3: { ...e3, opened: e3.person },
      yes,
      goal: firstClick === null ? null : new Date(firstClick + 3 * HOUR),
    });
    written++;
  }
  for (const { id } of run.carriers.values()) await refreshCounts(db, id);
  if (moved) await db.update(journeyVersions).set({ moved: sql`coalesce(${journeyVersions.moved}, 0) + ${moved}` }).where(eq(journeyVersions.id, v2.id));
  return written;
}

export const STAGES = {
  pipeline: "pip_demo_trade",
  survey: "stg_demo_survey",
  quote: "stg_demo_quote",
  visit: "stg_demo_visit",
  won: "stg_demo_won",
  lost: "stg_demo_lost",
} as const;
export const DEAL_SURVEY = { name: "Deal reached survey" };

/** Run after every area has seeded, by name and id so a second run changes nothing. */
export async function seedJourneysLate(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, topics, now } = ctx;
  await db.execute(sql`UPDATE instance_settings SET cap_emails = 3, cap_days = 7 WHERE cap_emails IS NULL`);

  await db.execute(sql`
    INSERT INTO fennec_stage_names (kind, id, pipeline_id, name, position, won, lost, archived, seen_at) VALUES
      ('pipeline', ${STAGES.pipeline}, NULL, 'Trade', 0, false, false, false, now()),
      ('deal_stage', ${STAGES.survey}, ${STAGES.pipeline}, 'Survey booked', 1, false, false, false, now()),
      ('deal_stage', ${STAGES.quote}, ${STAGES.pipeline}, 'Quote sent', 2, false, false, false, now()),
      ('deal_stage', ${STAGES.visit}, ${STAGES.pipeline}, 'Site visit', 3, false, false, true, now()),
      ('deal_stage', ${STAGES.won}, ${STAGES.pipeline}, 'Won', 4, true, false, false, now()),
      ('deal_stage', ${STAGES.lost}, ${STAGES.pipeline}, 'Lost', 5, false, true, false, now()),
      ('lead_stage', 'new', NULL, 'New', 1, false, false, false, now()),
      ('lead_stage', 'contacted', NULL, 'Contacted', 2, false, false, false, now()),
      ('lead_stage', 'discovery', NULL, 'Discovery', 3, false, false, false, now())
    ON CONFLICT (kind, id) DO NOTHING`);
  // The entry the move made is seen a few minutes after, as the ten-minute read would have.
  await db.execute(sql`
    UPDATE fennec_deals SET pipeline_id = ${STAGES.pipeline},
      stage_id = CASE status WHEN 'won' THEN ${STAGES.won} WHEN 'lost' THEN ${STAGES.lost} ELSE CASE WHEN abs(hashtext(id)) % 3 = 0 THEN ${STAGES.quote} ELSE ${STAGES.survey} END END,
      stage_entered_at = CASE status WHEN 'won' THEN coalesce(won_at, opened_at) WHEN 'lost' THEN coalesce(lost_at, opened_at) ELSE least(${now.toISOString()}::timestamptz - interval '1 hour', opened_at + interval '3 days') END
    WHERE stage_id IS NULL`);
  await db.execute(sql`
    INSERT INTO fennec_deal_stage_entries (id, deal_id, pipeline_id, stage_id, entered_at, seen_at)
    SELECT 'dse_demo_' || substr(md5(d.id), 1, 16), d.id, d.pipeline_id, d.stage_id, d.stage_entered_at, d.stage_entered_at + interval '6 minutes'
    FROM fennec_deals d WHERE d.stage_id IS NOT NULL
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    UPDATE contacts SET fennec_lead_stage = CASE abs(hashtext(normalized_email)) % 3 WHEN 0 THEN 'discovery' WHEN 1 THEN 'contacted' ELSE 'new' END
    WHERE fennec_contact_id IS NOT NULL AND fennec_lead_stage IS NULL`);

  const [had] = await db.select({ id: journeys.id }).from(journeys).where(eq(journeys.name, DEAL_SURVEY.name)).limit(1);
  if (had) return;
  const [sender] = (await listSenders(db)).filter((x) => x.isDefault && !x.archivedAt);
  const startedAt = new Date(now.getTime() - 9 * DAY);
  const made = await createJourney(db, tamsin, { name: DEAL_SURVEY.name, timeZone: ZONE }, new Date(startedAt.getTime() - 20 * MIN));
  if ("error" in made) throw new Error(made.error);
  const saved = await updateJourney(
    db,
    tamsin,
    made.id,
    {
      description: "When a trade deal in Fennec reaches Survey booked: a call from the deal's owner, and a word two days later.",
      definition: {
        topic_id: topics.product,
        sender_id: sender?.id ?? null,
        time_zone: ZONE,
        trigger: { kind: "deal_stage", stage_ids: [STAGES.survey], who: "main" },
        steps: [
          { kind: "fennec_task", label: "Call before the survey", title: "Call {first_name} at {company} before the survey", body: "Confirm the day and who meets the surveyor.", due_business_days: 1, assign: { to: "deal_owner" } },
          { kind: "wait", label: "Wait 2 days", for: { amount: 2, unit: "days" } },
          { kind: "email", label: "After your survey", subject: "After your racking survey: what happens next", document: LETTERS.e2() },
        ],
      },
    },
    new Date(startedAt.getTime() - 10 * MIN),
  );
  if ("error" in saved) throw new Error(saved.error);
  // Without asking the demo for a link to Fennec it does not have (the stages above stand in).
  const version = saved.version;
  await db.update(journeyVersions).set({ state: "live", publishedAt: startedAt, publishedBy: tamsin.id }).where(eq(journeyVersions.id, version.id));
  await db
    .update(journeys)
    .set({ state: "live", liveVersionId: version.id, draftVersionId: null, topicId: topics.product, startedAt, startedBy: tamsin.id, watchFrom: startedAt, scanFrom: new Date(now.getTime() + 10 * MIN), nextScanAt: new Date(now.getTime() + MIN), updatedAt: now })
    .where(eq(journeys.id, made.id));
  // While they may be mailed on the topic.
  const entered = (await db.execute(sql`
    SELECT * FROM (
      SELECT DISTINCT ON (c.id) c.id AS contact_id, c.normalized_email, c.fennec_contact_id, e.id AS entry_id, e.seen_at
      FROM fennec_deal_stage_entries e JOIN fennec_deals d ON d.id = e.deal_id AND NOT d.is_test AND d.gone_at IS NULL
      JOIN contacts c ON c.fennec_contact_id = d.contact_fennec_ids[1] ${MAILABILITY_JOINS(topics.product)}
      WHERE e.stage_id = ${STAGES.survey} AND (${WHY_NOT_MAILABLE}) IS NULL
      ORDER BY c.id, e.seen_at) x
    ORDER BY md5(x.normalized_email)`)) as unknown as Array<{ contact_id: string; fennec_contact_id: string; entry_id: string; seen_at: string }>;
  const [taskStep, waitStep] = version.definition.steps as [Step, Step, Step];
  for (const [i, p] of entered.entries()) {
    const at = new Date(Math.max(new Date(p.seen_at).getTime(), startedAt.getTime()) + 5 * MIN);
    const done = i < entered.length - 1;
    const enrolment = `jen_demo_survey_${String(i).padStart(2, "0")}`;
    await db.execute(sql`
      INSERT INTO journey_enrolments (id, journey_id, version_id, contact_id, round, entry_key, state, active_at, step_id, step_at, next_run_at, entered_at)
      VALUES (${enrolment}, ${made.id}, ${version.id}, ${p.contact_id}, 1, ${`dse:${p.entry_id}:${p.contact_id}`}, 'active', ${at.toISOString()}, ${waitStep.id}, ${at.toISOString()},
        ${new Date(at.getTime() + 2 * DAY).toISOString()}, ${at.toISOString()})
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO journey_step_runs (enrolment_id, journey_id, version_id, step_id, kind, started_at, finished_at, outcome)
      VALUES (${enrolment}, ${made.id}, ${version.id}, ${taskStep.id}, 'fennec_task', ${at.toISOString()}, ${done ? at.toISOString() : null}, ${done ? "done" : "queued"})
      ON CONFLICT DO NOTHING`);
    const [who] = (await db.execute(sql`SELECT first_name, last_name, email, company FROM contacts WHERE id = ${p.contact_id}`)) as unknown as Array<{ first_name: string | null; last_name: string | null; email: string; company: string | null }>;
    const title = fillTaskFields("Call {first_name} at {company} before the survey", { firstName: who!.first_name, lastName: who!.last_name, email: who!.email, company: who!.company, journey: DEAL_SURVEY.name });
    await db.execute(sql`
      INSERT INTO journey_fennec_tasks (id, journey_id, version_id, step_id, enrolment_id, contact_id, fennec_contact_id, title, body, due_business_days, state, attempts, queued_at, sent_at)
      VALUES (${`jft_demo_survey_${String(i).padStart(2, "0")}`}, ${made.id}, ${version.id}, ${taskStep.id}, ${enrolment}, ${p.contact_id}, ${p.fennec_contact_id}, ${title},
        'Confirm the day and who meets the surveyor.', 1, ${done ? "sent" : "queued"}, ${done ? 1 : 0}, ${at.toISOString()}, ${done ? new Date(at.getTime() + MIN).toISOString() : null})
      ON CONFLICT DO NOTHING`);
  }
  console.log(`Journeys and stages: ${entered.length} ${entered.length === 1 ? "pass" : "passes"} through ${DEAL_SURVEY.name}, the frequency cap on`);
}
