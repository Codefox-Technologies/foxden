import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { MAILABILITY_JOINS, WHY_NOT_MAILABLE } from "@/lib/audience/consent";
import { createTopic, listTopics, updateTopic } from "@/lib/audience/topics";
import { refreshCounts } from "@/lib/campaigns/counts";
import { campaignLinks, destinationPosts, destinations, journeyEnrolments, journeys, sequences } from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import { runAction, isAction } from "@/lib/journeys/actions";
import { laneFor } from "@/lib/journeys/actions/split";
import { carrierFor } from "@/lib/journeys/carriers";
import { archiveJourney, pauseJourney } from "@/lib/journeys/control";
import type { EmailStep, JourneyDefinition, Step } from "@/lib/journeys/definition";
import { createJourney, updateJourney } from "@/lib/journeys/drafts";
import { settleWebhookRuns } from "@/lib/journeys/engine/tick";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { publishJourney, startJourney } from "@/lib/journeys/release";
import { admit } from "@/lib/journeys/enter";
import { setStepTranslation, setStepTranslationReady } from "@/lib/journeys/step-translations";
import { translationVersion } from "@/lib/campaigns/translations";
import { tagContacts } from "@/lib/audience/contacts";
import { type SeedCtx, ZONE } from "./ctx";
import { letter } from "./journeys";

/**
 * Run after every area (score rules, the guide, the sites, the sequences and the destinations exist
 * then), through the product's own functions. Each person's pass is written as the engine would have
 * left it, its actions run through their own code. Made by name: a second run changes nothing.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const JOURNEY_KINDS = {
  trade: "New trade customer",
  price: "Price page follow-up",
  ready: "Sales-ready: call them",
  guide: "Racking guide follow-up",
  sunset: "Sunset quiet readers",
  invites: "Columbus open day invitations",
} as const;

const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`journey kinds seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};
/** A digest, so two keys that differ in their first word do not move together. */
const pick = (key: string, n: number) => createHash("sha256").update(key).digest().readUInt32BE(0) % n;
const lines = (heading: string, line: string, button: string, href: string) => letter(heading, line, { label: button, href }, line.split(".")[0]!.slice(0, 90));

export async function seedJourneyKinds(ctx: SeedCtx): Promise<void> {
  const have = new Set((await ctx.db.select({ name: journeys.name }).from(journeys)).map((j) => j.name));
  if (!have.has(JOURNEY_KINDS.trade)) await trade(ctx);
  if (!have.has(JOURNEY_KINDS.price)) await price(ctx);
  if (!have.has(JOURNEY_KINDS.ready)) await ready(ctx);
  if (!have.has(JOURNEY_KINDS.guide)) await guide(ctx);
  if (!have.has(JOURNEY_KINDS.sunset)) await sunset(ctx);
  if (!have.has(JOURNEY_KINDS.invites)) await invites(ctx);
  await frenchWelcome(ctx);
  // As the journeys' minute leaves it on a running server: never "has not run since it started".
  await ctx.db.execute(sql`UPDATE journeys SET scanned_at = ${new Date(ctx.now.getTime() - 3 * MIN).toISOString()}::timestamptz WHERE state = 'live' AND scanned_at IS NULL`);
}

/** All at `startedAt`. */
async function made(ctx: SeedCtx, name: string, starter: string, startedAt: Date, change: (def: JourneyDefinition) => void, description: string) {
  const { db, tamsin } = ctx;
  const j = ok(await createJourney(db, tamsin, { name, starter, topicId: ctx.topics.newsletter, timeZone: ZONE }, new Date(startedAt.getTime() - 2 * DAY)), name);
  const full = await journeyWithVersions(db, j.id);
  const def = structuredClone(workingVersion(full!)!.definition);
  change(def);
  ok(await updateJourney(db, tamsin, j.id, { description, definition: def }, new Date(startedAt.getTime() - DAY)), `saving ${name}`);
  const live = ok(await startJourney(db, tamsin, j.id, { via: "screen" }, startedAt), `starting ${name}`);
  if (live.waiting) throw new Error(`${name} waits for a person: Tamsin started it herself.`);
  const [row] = await db.select().from(journeys).where(eq(journeys.id, j.id)).limit(1);
  return { journey: row!, version: live.version };
}

/** The first `n` by id. */
async function people(db: Db, topicId: string, n: number, where = sql`true`): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT c.id FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE (${WHY_NOT_MAILABLE}) IS NULL AND s.state = 'subscribed' AND ${where}
      AND NOT EXISTS (SELECT 1 FROM journey_enrolments e WHERE e.contact_id = c.id AND e.state IN ('active', 'held'))
    ORDER BY md5(lower(c.email)) LIMIT ${n}`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

type Live = Awaited<ReturnType<typeof made>>;
interface Choices {
  yes?: (step: Step, contactId: string) => boolean;
  opens?: number;
}

/** Walked step by step up to `until`, its actions run through their own code at their moment. */
async function pass(ctx: SeedCtx, live: Live, contactId: string, entered: Date, until: Date, choose: Choices = {}): Promise<void> {
  const { db } = ctx;
  const { journey, version } = live;
  const def = version.definition;
  const id = `jen_k${journey.id.slice(-6)}${contactId.slice(-10)}`;
  await db.insert(journeyEnrolments).values({ id, journeyId: journey.id, versionId: version.id, contactId, round: 1, entryKey: `seed:${contactId}`, enteredAt: entered, activeAt: entered, state: "active" }).onConflictDoNothing();
  const [enrolment] = await db.select().from(journeyEnrolments).where(eq(journeyEnrolments.id, id)).limit(1);
  // Who opens, clicks and does is picked by address and the step's place, never by a run's random ids.
  const [{ email: who } = { email: contactId }] = (await db.execute(sql`SELECT normalized_email AS email FROM contacts WHERE id = ${contactId}`)) as unknown as Array<{ email: string }>;
  const key = (step: Step) => `${journey.name}:${step.kind}:${(step as { label?: string }).label ?? ""}:${who}`;
  const runs: Array<{ step: string; kind: string; started: Date; finished: Date | null; outcome: string | null; carrier: string | null; detail?: string | null }> = [];
  let t = entered.getTime();
  let stop: { step: string; at: Date; waitingOn: "time" | "activity" | "send"; next: Date } | null = null;
  let ended = false;
  let settleAt: Date | null = null;

  const walk = async (steps: readonly Step[]): Promise<void> => {
    for (const step of steps) {
      if (stop || ended) return;
      const at = new Date(t);
      if (at > until) {
        stop = { step: step.id, at, waitingOn: "time", next: at };
        return;
      }
      switch (step.kind) {
        case "email": {
          const carrier = await db.transaction((tx) => carrierFor(tx, { id: journey.id, name: journey.name, startedBy: journey.startedBy }, { versionId: version.id, definition: def, step: step as EmailStep }, 1, at));
          if ("error" in carrier) throw new Error(carrier.error);
          const opened = pick(`open:${key(step)}`, 100) < (choose.opens ?? 45);
          // One in three who open clicks the email's button, three hours on.
          const [link] = await db.select({ id: campaignLinks.id }).from(campaignLinks).where(and(eq(campaignLinks.campaignId, carrier.id), eq(campaignLinks.position, 1))).limit(1);
          const clicked = opened && link && pick(`click:${key(step)}`, 3) === 0 && t + 3 * HOUR < Date.now() ? link.id : null;
          const clickAt = new Date(t + 3 * HOUR).toISOString();
          await db.execute(sql`
            INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, attempts, allowance_taken, queued_at, sent_at, delivered_at, first_attempt_at, opens, first_opened_at, last_opened_at,
              clicks, first_clicked_at, last_clicked_at, clicked_links, updated_at)
            SELECT ${carrier.id}, c.id, c.email, 'delivered', 1, true, ${at.toISOString()}, ${at.toISOString()}, ${new Date(t + 20_000).toISOString()}, ${at.toISOString()},
              ${opened ? 1 : 0}, ${opened ? new Date(t + 2 * HOUR).toISOString() : null}, ${opened ? new Date(t + 2 * HOUR).toISOString() : null},
              ${clicked ? 1 : 0}, ${clicked ? clickAt : null}, ${clicked ? clickAt : null}, ${clicked ? sql`ARRAY[${clicked}]::text[]` : sql`'{}'::text[]`}, ${at.toISOString()}
            FROM contacts c WHERE c.id = ${contactId} ON CONFLICT DO NOTHING`);
          if (clicked) await db.execute(sql`UPDATE campaign_links SET clicks = clicks + 1, people = people + 1 WHERE id = ${clicked}`);
          runs.push({ step: step.id, kind: "email", started: at, finished: new Date(t + MIN), outcome: "sent", carrier: carrier.id });
          t += 2 * MIN;
          break;
        }
        case "wait": {
          const end = t + (step.for ? step.for.amount * (step.for.unit === "hours" ? HOUR : step.for.unit === "weeks" ? 7 * DAY : DAY) : DAY);
          if (end > until.getTime()) {
            runs.push({ step: step.id, kind: "wait", started: at, finished: null, outcome: null, carrier: null });
            stop = { step: step.id, at, waitingOn: "time", next: new Date(end) };
            return;
          }
          runs.push({ step: step.id, kind: "wait", started: at, finished: new Date(end), outcome: "waited", carrier: null });
          t = end + MIN;
          break;
        }
        case "branch": {
          const yes = choose.yes?.(step, contactId) ?? false;
          runs.push({ step: step.id, kind: "branch", started: at, finished: at, outcome: yes ? "yes" : "no", carrier: null });
          await walk(yes ? step.yes : step.no);
          break;
        }
        case "wait_for": {
          const within = step.within.amount * (step.within.unit === "hours" ? HOUR : step.within.unit === "weeks" ? 7 * DAY : DAY);
          const did = choose.yes?.(step, contactId) ?? false;
          const end = did ? t + (6 + pick(`did:${who}`, 40)) * HOUR : t + within;
          if (end > until.getTime()) {
            runs.push({ step: step.id, kind: "wait_for", started: at, finished: null, outcome: null, carrier: null });
            stop = { step: step.id, at, waitingOn: "activity", next: new Date(t + within) };
            return;
          }
          runs.push({ step: step.id, kind: "wait_for", started: at, finished: new Date(end), outcome: did ? "yes" : "no", carrier: null });
          t = end + MIN;
          await walk(did ? step.yes : step.no);
          break;
        }
        case "split": {
          const lane = laneFor({ journeyId: journey.id, stepId: step.id, contactId }, step.lanes[0].share);
          runs.push({ step: step.id, kind: "split", started: at, finished: at, outcome: lane === "a" ? "lane_a" : "lane_b", carrier: null });
          await walk(step.lanes[lane === "a" ? 0 : 1].steps);
          break;
        }
        case "end":
          runs.push({ step: step.id, kind: "end", started: at, finished: at, outcome: "ended", carrier: null });
          ended = true;
          return;
        default: {
          if (!isAction(step)) break;
          const done = await db.transaction((tx) => runAction(tx, enrolment!, step, { now: at, journey, def }));
          runs.push({ step: step.id, kind: step.kind, started: at, finished: done.outcome === "queued" ? null : at, outcome: done.outcome, carrier: null, detail: done.detail ?? null });
          if (step.kind === "webhook") settleAt = (await settlePost(ctx, id, step.id, at)) ?? settleAt;
          t += MIN;
        }
      }
    }
  };
  await walk(def.steps);
  for (const r of runs) {
    await db.execute(sql`
      INSERT INTO journey_step_runs (enrolment_id, journey_id, version_id, step_id, kind, started_at, finished_at, outcome, carrier_id, detail)
      VALUES (${id}, ${journey.id}, ${version.id}, ${r.step}, ${r.kind}, ${r.started.toISOString()}, ${r.finished?.toISOString() ?? null}, ${r.outcome}, ${r.carrier}, ${r.detail ?? null})
      ON CONFLICT DO NOTHING`);
  }
  // The journeys' minute after its post settled: the step run takes the post's outcome.
  if (settleAt) await settleWebhookRuns(db, new Date((settleAt as Date).getTime() + MIN));
  const s = stop as { step: string; at: Date; waitingOn: "time" | "activity" | "send"; next: Date } | null;
  if (s) await db.update(journeyEnrolments).set({ stepId: s.step, stepAt: s.at, waitingOn: s.waitingOn, nextRunAt: s.next }).where(eq(journeyEnrolments.id, id));
  else await db.update(journeyEnrolments).set({ state: "done", endedAt: new Date(t), exitReason: "finished" }).where(eq(journeyEnrolments.id, id));
  for (const c of new Set(runs.map((r) => r.carrier).filter((x): x is string => Boolean(x)))) await refreshCounts(db, c);
}

/**
 * As the destination's sender left it: posted while Warehouse scheduling answered, and not sent after it
 * began failing.
 */
async function settlePost(ctx: SeedCtx, enrolmentId: string, stepId: string, at: Date): Promise<Date | null> {
  const { db } = ctx;
  const [post] = await db.select({ id: destinationPosts.id, failingSince: destinations.failingSince }).from(destinationPosts).innerJoin(destinations, eq(destinations.id, destinationPosts.destinationId)).where(and(eq(destinationPosts.enrolmentId, enrolmentId), eq(destinationPosts.stepId, stepId))).limit(1);
  if (!post) return null;
  const failing = post.failingSince && at >= post.failingSince;
  const done = failing ? new Date(Math.min(at.getTime() + 30 * MIN, ctx.now.getTime() - MIN)) : new Date(at.getTime() + 2_000);
  await db.update(destinationPosts).set(failing
    ? { state: "failed", status: 503, attempts: 3, reason: "The receiver had a problem of its own (503).", finishedAt: done, body: null }
    : { state: "posted", status: 200, attempts: 1, finishedAt: done, body: null }).where(eq(destinationPosts.id, post.id));
  return done;
}

/** It mails existing customers, so a journey may put trade customers on it. */
async function tradeNews(ctx: SeedCtx): Promise<string> {
  const live = (await listTopics(ctx.db)).find((t) => t.name === "Trade news");
  if (live) return live.id;
  const made = ok(await createTopic(ctx.db, ctx.tamsin, { name: "Trade news", description: "From the trade desk to trade customers: stock, lead times and the price book." }), "Trade news");
  ok(await updateTopic(ctx.db, ctx.tamsin, made.id, { rule: "customers" }), "Trade news's rule");
  return made.id;
}

async function trade(ctx: SeedCtx): Promise<void> {
  const startedAt = new Date(ctx.now.getTime() - 24 * DAY);
  const news = await tradeNews(ctx);
  const live = await made(ctx, JOURNEY_KINDS.trade, "tag_drip", startedAt, (def) => {
    def.trigger = { kind: "matches", condition: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: "trade" }] } }, at_start: "skip" };
    const [first, wait, second] = def.steps as [EmailStep, Step, EmailStep];
    first.label = "Your trade account";
    first.subject = "Your trade account is open";
    first.document = lines("Your trade account is open", "Your trade prices are on every page of the website once you sign in, and the counter knows your account number.", "Sign in for trade prices", "https://larkmoor-supply.example/trade");
    second.label = "Ordering at trade prices";
    second.subject = "Ordering at trade prices, in three steps";
    second.document = lines("Ordering at trade prices", "Order on the website, by phone or at the counter: your prices follow you, and the price book comes every January.", "See how to order", "https://larkmoor-supply.example/trade/order");
    def.steps = [
      { kind: "tag", label: "Tag as onboarding", tags: ["onboarding"], remove: false } as Step,
      { kind: "topic_on", label: "Put on Trade news", topic_ids: [news] } as Step,
      { kind: "field", label: "Set trade since", attribute_key: "trade_since", set: { to: "today" } } as Step,
      first,
      wait,
      second,
      { kind: "notify", label: "Tell Tamsin", member_ids: [ctx.tamsin.id], note: "A new trade customer has had both onboarding emails." } as Step,
    ];
  }, "Every new trade customer: tagged, on Trade news, and two emails on how trade prices work.");
  const who = await people(ctx.db, ctx.topics.newsletter, 14, sql`'trade' = ANY(c.tags)`);
  for (const [i, c] of who.entries()) await pass(ctx, live, c, new Date(startedAt.getTime() + (1 + i * 1.6) * DAY + pick(`entered:${i}`, 8) * HOUR), ctx.now);
}

async function price(ctx: SeedCtx): Promise<void> {
  const startedAt = new Date(ctx.now.getTime() - 21 * DAY);
  const pausedAt = new Date(ctx.now.getTime() - 2 * DAY);
  const live = await made(ctx, JOURNEY_KINDS.price, "price_page", startedAt, (def) => {
    const step = def.steps[0] as Extract<Step, { kind: "wait_for" }>;
    const mail = step.no[0] as EmailStep;
    mail.subject = "Questions about our prices?";
    mail.document = lines("Questions about our prices?", "You looked at our racking prices this week. Every bay is priced with its beams and decks; the trade desk can price a whole run from a drawing.", "Send us your drawing", "https://larkmoor-supply.example/quote");
  }, "Someone who looks at the prices page and does not sign up within three days gets one email from the trade desk.");
  const who = await people(ctx.db, ctx.topics.newsletter, 9, sql`c.company IS NOT NULL`);
  for (const [i, c] of who.entries()) await pass(ctx, live, c, new Date(startedAt.getTime() + (1 + i * 2) * DAY + pick(`entered:${i}`, 6) * HOUR), pausedAt, { yes: () => i % 3 === 0 });
  ok(await pauseJourney(ctx.db, ctx.tamsin, live.journey.id, pausedAt), "pausing the price page follow-up");
}

async function ready(ctx: SeedCtx): Promise<void> {
  const { db } = ctx;
  const [sequence] = await db.select({ id: sequences.id }).from(sequences).where(and(eq(sequences.name, "New site openings"), eq(sequences.state, "live"))).limit(1);
  const startedAt = new Date(ctx.now.getTime() - 12 * DAY);
  const live = await made(ctx, JOURNEY_KINDS.ready, "score_ready", startedAt, (def) => {
    const [notify, mail] = def.steps as [Extract<Step, { kind: "notify" }>, EmailStep];
    notify.member_ids = [ctx.tamsin.id];
    mail.subject = "A word from the Larkmoor team";
    mail.document = lines("A word from our team", "You have been reading a lot about racking lately. If a run is being planned, we can survey the site and draw it for you, free.", "Book a site survey", "https://larkmoor-supply.example/survey");
    def.steps = [
      notify,
      {
        kind: "split",
        label: "Outreach or a call",
        lanes: [
          { key: "a", label: "Outreach", share: 50, steps: [{ kind: "outreach", label: "Add to New site openings", sequence_id: sequence?.id ?? null, reason: "Their score says they are ready to talk." } as Step] },
          { key: "b", label: "A call", share: 50, steps: [{ kind: "fennec_task", label: "Call them", title: "Call {first_name} at {company}: sales-ready", body: "Their score crossed Sales-ready: ask about the site they are planning.", due_business_days: 1, assign: { to: "deal_owner" } } as Step] },
        ],
      } as Step,
      mail,
    ];
  }, "When someone's score reaches Sales-ready: Tamsin hears at once, half go into outreach, half get a call, then a note from the team.");
  // While they may be mailed on the Newsletter and are in no other pass.
  const ids = await people(db, ctx.topics.newsletter, 10, sql`c.fennec_contact_id IS NOT NULL AND c.id IN (SELECT cs.contact_id FROM contact_scores cs WHERE cs.score_key = 'main' ORDER BY cs.value DESC, cs.contact_id LIMIT 80)`);
  for (const [i, c] of ids.entries()) await pass(ctx, live, c, new Date(startedAt.getTime() + (0.5 + i * 1.1) * DAY), ctx.now);
}

async function guide(ctx: SeedCtx): Promise<void> {
  const { db } = ctx;
  const [warehouse] = await db.select({ id: destinations.id }).from(destinations).where(and(eq(destinations.name, "Warehouse scheduling"), eq(destinations.kind, "webhook"))).limit(1);
  const startedAt = new Date(ctx.now.getTime() - 18 * DAY);
  const live = await made(ctx, JOURNEY_KINDS.guide, "after_guide", startedAt, (def) => {
    const mail = def.steps[1] as EmailStep;
    mail.subject = "Did the racking guide help?";
    mail.document = lines("Did the racking guide help?", "Two days ago you downloaded our racking guide. If a page raised a question about your own aisles, reply and the trade desk will answer it.", "Ask the trade desk", "https://larkmoor-supply.example/ask");
    def.steps.push({ kind: "webhook", label: "Tell warehouse scheduling", destination_id: warehouse?.id ?? null, send: ["email", "name", "company"], attribute_keys: ["region"] } as Step);
  }, "Two days after someone downloads the racking guide: an email, and the warehouse scheduling system hears who to plan a visit for.");
  const who = (await db.execute(sql`
    SELECT x.id, x.at FROM (
      SELECT DISTINCT ON (r.contact_id) r.contact_id AS id, r.first_download_at AS at, c.normalized_email FROM guide_requests r JOIN contacts c ON c.id = r.contact_id ${MAILABILITY_JOINS(ctx.topics.newsletter)}
      WHERE r.first_download_at > ${startedAt.toISOString()} AND (${WHY_NOT_MAILABLE}) IS NULL AND s.state = 'subscribed'
        AND NOT EXISTS (SELECT 1 FROM journey_enrolments e WHERE e.contact_id = c.id AND e.state IN ('active', 'held'))
      ORDER BY r.contact_id, r.first_download_at) x
    ORDER BY md5(x.normalized_email) LIMIT 16`)) as unknown as Array<{ id: string; at: string }>;
  for (const r of who) await pass(ctx, live, r.id, new Date(new Date(r.at).getTime() + 5 * MIN), ctx.now);
}

async function sunset(ctx: SeedCtx): Promise<void> {
  const startedAt = new Date(ctx.now.getTime() - 40 * DAY);
  const archivedAt = new Date(ctx.now.getTime() - 5 * DAY);
  const live = await made(ctx, JOURNEY_KINDS.sunset, "sunset", startedAt, (def) => {
    const [first, , branch] = def.steps as [EmailStep, Step, Extract<Step, { kind: "branch" }>];
    first.subject = "Still want to hear from us?";
    first.document = lines("Still want to hear from us?", "We have not seen you open one of our emails in half a year. One click below keeps the newsletter coming.", "Keep me on the list", "https://larkmoor-supply.example/stay");
    const last = branch.no[0] as EmailStep;
    last.subject = "We will stop writing unless you say so";
    last.document = lines("We will stop writing unless you say so", "This is our last newsletter unless you click below. No hard feelings: the yard is always open.", "Keep the newsletter", "https://larkmoor-supply.example/stay");
  }, "Readers quiet for half a year: a last word, and those who still do not click are taken off the Newsletter.");
  const who = await people(ctx.db, ctx.topics.newsletter, 8, sql`c.created_at < now() - interval '200 days' AND 'customer' <> ALL(c.tags)`);
  for (const [i, c] of who.entries()) await pass(ctx, live, c, new Date(startedAt.getTime() + (i < 5 ? 0 : 22 + i) * DAY + 9 * HOUR), archivedAt, { yes: () => i === 1, opens: 15 });
  ok(await archiveJourney(ctx.db, ctx.tamsin, live.journey.id, archivedAt), "archiving the sunset");
}

/** The journey's scan held the rest at its daily limit (the Held notice on its page). */
async function invites(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const startedAt = new Date(ctx.now.getTime() - 5 * HOUR);
  const live = await made(ctx, JOURNEY_KINDS.invites, "tag_drip", startedAt, (def) => {
    def.trigger = { kind: "matches", condition: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: "open-day-invite" }] } }, at_start: "skip" };
    def.entry.daily_limit = 5;
    const [first, wait, second] = def.steps as [EmailStep, Step, EmailStep];
    first.label = "The invitation";
    first.subject = "You are invited: our spring open day in Columbus";
    first.document = lines("Our spring open day, Thursday 19 March", "The new long-span shelving on the showroom floor in Columbus, the fitters on hand all day, and coffee from eight.", "Save your place", "https://larkmoor-supply.example/open-day");
    second.label = "A week to go";
    second.subject = "A week to go: the spring open day";
    second.document = lines("A week to go", "Bring a drawing of your stockroom and the fitters will sketch a layout while you wait.", "Save your place", "https://larkmoor-supply.example/open-day");
    def.steps = [first, wait, second];
  }, "Midwest readers tagged for the spring open day: the invitation, then a reminder a week before. Five a day, so the showroom can call each one back.");
  const who = await people(db, ctx.topics.newsletter, 34, sql`c.attributes->>'region' = 'Midwest'`);
  if (who.length <= 5) throw new Error(`journey kinds seed: only ${who.length} Midwest readers for the open day's invitations, too few to pass its daily limit`);
  ok(await tagContacts(db, tamsin, who, ["open-day-invite"], { via: "screen" }), "tagging the open day's invitations");
  // Both inside today (UTC), the day the limit counts: a seed run just after midnight still holds them.
  const now = ctx.now.getTime();
  const first = Math.max(Date.UTC(ctx.now.getUTCFullYear(), ctx.now.getUTCMonth(), ctx.now.getUTCDate()) + MIN, now - 4 * HOUR);
  for (const [i, c] of who.slice(0, 5).entries()) await pass(ctx, live, c, new Date(first + i * MIN), ctx.now);
  const scanned = new Date(Math.min(now, Math.max(first + 6 * MIN, now - HOUR)));
  await db.transaction((tx) => admit(tx, live.journey, live.version, who.slice(5).map((c) => ({ contactId: c, entryKey: `match:${c}:1` })), scanned));
}

/**
 * The change waits for a person: nothing the seed releases. Once: a change already started is left as it
 * is.
 */
async function frenchWelcome(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent } = ctx;
  const [j] = await db.select().from(journeys).where(eq(journeys.name, JOURNEY_KINDS.trade)).limit(1);
  if (!j || j.state !== "live") return;
  const full = await journeyWithVersions(db, j.id);
  if (!full?.live || full.draft) return;
  const step = full.live.definition.steps.find((s): s is EmailStep => s.kind === "email");
  if (!step) return;
  const base = { journeyId: j.id, stepId: step.id, language: "fr" };
  ok(await setStepTranslation(db, agent, { ...base, from: "copy" }, "tool"), "the French copy of the trade email");
  const row = ok(
    await setStepTranslation(
      db,
      agent,
      {
        ...base,
        subject: "Votre compte professionnel est ouvert",
        document: lines("Votre compte professionnel est ouvert", "Vos prix professionnels s'affichent sur chaque page du site une fois connecté, et le comptoir connaît votre numéro de compte.", "Voir vos prix", "https://larkmoor-supply.example/trade"),
      },
      "tool",
    ),
    "the French trade email",
  );
  ok(await setStepTranslationReady(db, tamsin, { ...base, ready: true, version: translationVersion(row) }, "screen"), "Tamsin's ready on the French trade email");
  const asked = ok(await publishJourney(db, agent, j.id, { via: "tool", note: "The welcome email in French, for the Quebec trade accounts. Tamsin has read it." }), "Fox's ask to publish the French email");
  if (!asked.waiting) throw new Error("journey kinds seed: Fox's publish went live; it must wait for a person.");
}
