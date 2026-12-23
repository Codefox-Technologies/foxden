import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/campaigns";
import { cancelCampaign } from "@/lib/campaigns/control";
import { refreshCounts } from "@/lib/campaigns/counts";
import { fanoutPage } from "@/lib/campaigns/fanout";
import { evaluateSelfPause, pauseCampaign } from "@/lib/campaigns/pausing";
import { PAUSE_SAMPLE } from "@/lib/campaigns/limits";
import { createTopic, listTopics, updateTopic } from "@/lib/audience/topics";
import { freezeOf, releaseCampaign, sendBack, writeLinks } from "@/lib/campaigns/release";
import { audienceHour, planSendHours } from "@/lib/campaigns/send-hour";
import { decideTest, setSubjectTest } from "@/lib/campaigns/subject-test";
import { campaignLinks, campaignRecipients, campaigns, templates } from "@/lib/db/schema";
import { archiveTemplate, createTemplate } from "@/lib/design/templates";
import { applyReport } from "@/lib/mail/reports";
import { recordClick, recordOpen } from "@/lib/tracking/record";
import { localDay, localTime } from "@/lib/journeys/time";
import { type SeedCtx, ZONE } from "./ctx";
import { mayJoinLate } from "./joiners";
import { dealTestByAddress, pickKey, storyContacts } from "./story-people";
import { letter } from "./journeys";

/**
 * Each goes out through the release's own freeze, fan-out and report handling, written in while paused
 * so no worker takes it up halfway. Made by name: a second run changes nothing.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const EMAIL_STATES = {
  sending: "Cold-store racking, winter offer",
  paused: "Trade counter: new opening hours",
  cancelled: "Clearance weekend",
  sentBack: "Holiday deliveries: last order dates",
  testing: "January stock check",
  pick: "Ridgeway stool, back in stock",
  archivedTemplate: "Autumn open day invitation",
  bounced: "Delivery days change from January",
} as const;

/** Its rule: not unsubscribed. */
const NOTICES = "Delivery and account notices";

/**
 * Growth pauses it itself (`evaluateSelfPause`, as after every batch). Run last, so the do-not-mail
 * entries those bounces make reach no other part's choice of people. Made by name, once.
 */
export async function seedBouncePause(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const [had] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, EMAIL_STATES.bounced)).limit(1);
  if (had) return;
  const topic = (await listTopics(db)).find((t) => t.name === NOTICES) ?? ok(await createTopic(db, ctx.tamsin, { name: NOTICES, description: "Changes to delivery days, the counter's hours and your account: to every contact, unless they said no." }), NOTICES);
  if (topic.rule !== "not_unsubscribed") ok(await updateTopic(db, ctx.tamsin, topic.id, { rule: "not_unsubscribed" }), `${NOTICES}'s rule`);
  const c = await draft(ctx, ctx.tamsin, EMAIL_STATES.bounced, "From January, deliveries go out on Tuesdays and Thursdays", topic.id, {
    heading: "New delivery days from January",
    line: "From Monday 4 January our vans go out on Tuesdays and Thursdays, with next-day collection at the counter every weekday.",
    button: "See the delivery days",
    href: "https://larkmoor-supply.example/delivery",
    preheader: "Tuesdays and Thursdays from 4 January.",
  });
  const started = new Date(now.getTime() - 5 * HOUR);
  await writeIn(ctx, c.id, started);
  // Only to people the story had on the list when it began: a copy to someone dated after that is taken
  // out later by `dateTheJoiners`, and the pause figures fixed here would then count copies its page does
  // not.
  const joined = sql`CASE WHEN c.source = 'form' THEN least(c.created_at, (SELECT min(f.created_at) FROM form_signups f WHERE f.contact_id = c.id)) ELSE c.created_at END`;
  const queued = (
    (await db.execute(sql`
      SELECT r.contact_id FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ${c.id} AND r.state = 'queued' AND NOT (${mayJoinLate()} AND ${joined} > ${started.toISOString()}::timestamptz)
      ORDER BY md5(lower(c.email))`)) as unknown as Array<{ contact_id: string }>
  ).map((r) => r.contact_id);
  if (queued.length < PAUSE_SAMPLE + 20) throw new Error(`email states seed: ${EMAIL_STATES.bounced} reaches ${queued.length}, fewer than Growth's pause reads (${PAUSE_SAMPLE})`);
  // One in eleven of the first 510 bounced hard, past the 5% allowed.
  await handOver(ctx, c.id, sql`contact_id IN ${queued.slice(0, PAUSE_SAMPLE + 10)}`, started, { open: 25, click: 4, bounceEvery: 11 });
  await db.update(campaigns).set({ state: "sending", pauseReason: null }).where(eq(campaigns.id, c.id));
  const reason = await evaluateSelfPause(db, c.id, new Date(started.getTime() + 40 * MIN));
  if (reason !== "bounces") throw new Error(`email states seed: ${EMAIL_STATES.bounced} did not pause for its bounces (${reason})`);
  await refreshCounts(db, c.id);
}

const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`email states seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};

/** A digest, so two keys that differ in their first word do not move together. */
const pick = (key: string, n: number): number => createHash("sha256").update(key).digest().readUInt32BE(0) % n;

export async function seedEmailStates(ctx: SeedCtx): Promise<void> {
  const { db } = ctx;
  const have = new Set((await db.select({ name: campaigns.name }).from(campaigns)).map((c) => c.name));
  if (!have.has(EMAIL_STATES.sending)) await sending(ctx);
  if (!have.has(EMAIL_STATES.paused)) await pausedByProvider(ctx);
  if (!have.has(EMAIL_STATES.cancelled)) await cancelled(ctx);
  if (!have.has(EMAIL_STATES.sentBack)) await sentBack(ctx);
  if (!have.has(EMAIL_STATES.testing)) await subjectTest(ctx, EMAIL_STATES.testing, false);
  if (!have.has(EMAIL_STATES.pick)) await subjectTest(ctx, EMAIL_STATES.pick, true);
  for (const issue of EARLIER_ISSUES) if (!have.has(issue.name)) await earlierIssue(ctx, issue);
  const [put] = await db.select({ id: templates.id }).from(templates).where(eq(templates.name, EMAIL_STATES.archivedTemplate)).limit(1);
  if (!put) {
    const made = ok(
      await createTemplate(db, ctx.tamsin, {
        name: EMAIL_STATES.archivedTemplate,
        description: "October's open day invitation: kept for its words, put away once the day had been.",
        document: letter("Our autumn open day", "Come and see the new long-span shelving at the Columbus showroom on Thursday 15 October, with coffee from eight.", { label: "Save your place", href: "https://larkmoor-supply.example/open-day" }, "The Columbus showroom, Thursday 15 October."),
      }),
      "the autumn template",
    );
    ok(await archiveTemplate(db, ctx.tamsin, made.id), "putting the autumn template away");
    await db.execute(sql`UPDATE templates SET created_at = now() - interval '70 days', updated_at = now() - interval '45 days', archived_at = now() - interval '45 days' WHERE id = ${made.id}`);
  }
}

/** From the weeks before, so a send's "Against your usual" has earlier sends to read. */
const EARLIER_ISSUES = [
  { name: "Busy season: racking that keeps up", daysAgo: 47, subject: "Racking that keeps up with the busy season", heading: "Ready for the busy season", line: "Three checks before the autumn rush: beam locks, base plates and the load signs on every bay.", button: "Read the three checks", href: "https://larkmoor-supply.example/busy-season", preheader: "Three checks before the autumn rush." },
  { name: "Mezzanine floors, explained", daysAgo: 26, subject: "A mezzanine floor: what it takes, and what it costs", heading: "Mezzanine floors, explained", line: "How much floor a mezzanine adds, what the building needs, and how long a fit takes, from the jobs we did this year.", button: "See the mezzanine guide", href: "https://larkmoor-supply.example/mezzanine", preheader: "What a mezzanine adds, and how long a fit takes." },
] as const;

async function earlierIssue(ctx: SeedCtx, issue: (typeof EARLIER_ISSUES)[number]): Promise<void> {
  const { db, now } = ctx;
  const c = await draft(ctx, ctx.tamsin, issue.name, issue.subject, ctx.topics.newsletter, issue);
  const started = localTime(localDay(new Date(now.getTime() - issue.daysAgo * DAY), ZONE), "10:15", ZONE);
  await writeIn(ctx, c.id, started);
  await handOver(ctx, c.id, sql`true`, started, { open: 38, click: 9 });
  const finished = new Date(started.getTime() + 25 * MIN);
  await db.update(campaigns).set({ state: "sent", pauseReason: null, finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, c.id));
  const counts = await refreshCounts(db, c.id);
  await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: c.id, meta: { count: counts.handed } });
}

async function draft(ctx: SeedCtx, by: SeedCtx["tamsin"], name: string, subject: string, topicId: string, body: { heading: string; line: string; button: string; href: string; preheader: string }, extra: Parameters<typeof updateCampaign>[3] = {}) {
  const made = ok(await createCampaign(ctx.db, by, { name }), name);
  return ok(
    await updateCampaign(ctx.db, by, made.id, { subject, topicId, audience: "topic", document: letter(body.heading, body.line, { label: body.button, href: body.href }, body.preheader), ...extra }),
    name,
  );
}

/** Paused while it is written in, so no worker takes it up. */
async function writeIn(ctx: SeedCtx, id: string, started: Date): Promise<void> {
  const { db, tamsin } = ctx;
  const c = (await getCampaign(db, id))!;
  const frozen = ok(await freezeOf(db, c, started), `freezing ${c.name}`);
  await db.transaction((tx) => writeLinks(tx, id, frozen));
  await db.update(campaigns).set({ state: "paused", pauseReason: "person", stage: "send", frozen, startedAt: started, watchFrom: started, releasedBy: tamsin.id, updatedAt: started }).where(eq(campaigns.id, id));
  while (!(await fanoutPage(db, id)));
  await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "campaign.released", targetType: "campaign", targetId: id, meta: { via: "screen" } });
}

/**
 * The rows `where` picks, over ten minutes from `from`: all delivered but the addresses in `bounce`,
 * then opens and clicks at the rates given.
 */
async function handOver(ctx: SeedCtx, id: string, where: ReturnType<typeof sql>, from: Date, rates: { open: number; click: number; bounceEvery?: number }): Promise<void> {
  const { db } = ctx;
  const handed = (await db.execute(sql`
    UPDATE campaign_recipients SET state = 'sent', attempts = 1, allowance_taken = true, provider_message_id = 'seed-' || campaign_id || '-' || contact_id,
      first_attempt_at = coalesce(send_at, ${from.toISOString()}::timestamptz) + (abs(hashtext(contact_id)) % 600) * interval '1 second',
      sent_at = coalesce(send_at, ${from.toISOString()}::timestamptz) + (abs(hashtext(contact_id)) % 600) * interval '1 second'
    WHERE campaign_id = ${id} AND state = 'queued' AND ${where}
    RETURNING contact_id, email, sent_at`)) as unknown as Array<{ contact_id: string; email: string; sent_at: string }>;
  const [link] = await db.select().from(campaignLinks).where(and(eq(campaignLinks.campaignId, id), sql`untracked IS NULL`)).orderBy(campaignLinks.position).limit(1);
  // In address order (never a run's random ids), and the bounces only among people no story names and no
  // outreach sequence holds: a hard bounce stops a person on every channel, so it would take the outreach
  // part's people out of their sequences.
  const story = await storyContacts(db);
  for (const r of (await db.execute(sql`SELECT DISTINCT contact_id FROM enrolments WHERE contact_id IS NOT NULL`)) as unknown as Array<{ contact_id: string }>) story.add(r.contact_id);
  const [{ name } = { name: id }] = await db.select({ name: campaigns.name }).from(campaigns).where(eq(campaigns.id, id)).limit(1);
  let pickable = 0;
  for (const r of handed.sort((a, b) => pickKey(a.email).localeCompare(pickKey(b.email)))) {
    const who = `${name}:${r.email.toLowerCase()}`;
    const sentAt = new Date(r.sent_at);
    const base = { provider: "resend" as const, deliveryId: `seed_${id}_${r.contact_id}`, messageId: `seed-${id}-${r.contact_id}`, tags: { app: "growth", email_type: "campaign", campaign_id: id, contact_id: r.contact_id }, to: [r.email], at: new Date(sentAt.getTime() + 20_000) };
    if (rates.bounceEvery && !story.has(r.contact_id) && pickable++ % rates.bounceEvery === 1) {
      await applyReport(db, { ...base, type: "bounced", bounce: "hard", detail: "550 5.1.1 The email account that you tried to reach does not exist" });
      continue;
    }
    await applyReport(db, { ...base, type: "delivered" });
    const opens = pick(`open:${who}`, 100) < rates.open;
    const openAt = new Date(Math.min(sentAt.getTime() + (10 + pick(`at:${who}`, 150)) * MIN, Date.now() - 2 * MIN));
    if (opens && openAt > sentAt) await recordOpen(db, { campaignId: id, contactId: r.contact_id, at: openAt, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1" });
    if (opens && link && pick(`click:${who}`, 100) < rates.click && openAt > sentAt) await recordClick(db, { linkId: link.id, contactId: r.contact_id, at: new Date(openAt.getTime() + MIN), userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36" });
  }
}

/**
 * Three to twenty hours back: the release time at which Growth's own plan leaves the most readers on the
 * smaller side of now, the nearest to nine hours back among equals.
 */
async function splitStart(ctx: SeedCtx, campaignId: string): Promise<Date> {
  const { db, now } = ctx;
  const ids = ((await db.execute(sql`SELECT contact_id FROM subscriptions WHERE topic_id = ${ctx.topics.product} AND state = 'subscribed'`)) as unknown as Array<{ contact_id: string }>).map((r) => r.contact_id);
  const audience = await audienceHour(db);
  const gone = now.getTime() - 10 * MIN;
  let best = { start: new Date(now.getTime() - 9 * HOUR), fewer: 0 };
  for (const back of [9, 8, 10, 7, 11, 6, 12, 5, 13, 14, 4, 15, 16, 17, 18, 3, 19, 20]) {
    const start = new Date(now.getTime() - back * HOUR);
    const plan = [...(await planSendHours(db, campaignId, ids, start, 24, audience)).values()];
    const went = plan.filter((p) => p.sendAt.getTime() <= gone).length;
    const fewer = Math.min(went, plan.filter((p) => p.sendAt.getTime() > now.getTime()).length);
    if (fewer > best.fewer) best = { start, fewer };
  }
  // Readers with no opens of their own all go at the audience's one hour, so no release splits them: nine
  // hours back (a database seeded with only this part, as its own test makes).
  return best.start;
}

async function sending(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const c = await draft(ctx, ctx.tamsin, EMAIL_STATES.sending, "Cold-store racking: 12% off until 31 January", ctx.topics.product, {
    heading: "Racking built for the cold store",
    line: "Galvanised frames and stainless fixings, rated to minus 30. Order before 31 January and take 12% off any cold-store bay.",
    button: "See the cold-store range",
    href: "https://larkmoor-supply.example/cold-store",
    preheader: "12% off cold-store bays until 31 January.",
  }, { sendTiming: "person_hour", sendWindowHours: 24 });
  // Each reader's hour is read from their opens, which move with the seed's clock, so a fixed "nine hours
  // ago" can leave nobody still waiting.
  const started = await splitStart(ctx, c.id);
  await writeIn(ctx, c.id, started);
  await handOver(ctx, c.id, sql`send_at <= ${new Date(now.getTime() - 10 * MIN).toISOString()}::timestamptz`, started, { open: 45, click: 12 });
  // The send's chain the fan-out queued takes each waiting row at its hour.
  await db.update(campaigns).set({ state: "sending", pauseReason: null, updatedAt: started }).where(eq(campaigns.id, c.id));
  await refreshCounts(db, c.id);
}

/**
 * Growth pauses it as a send does (`lib/campaigns/send.ts`), with the five refused back in the queue for
 * the resume. (Growth's own pause for bounces is `seedBouncePause`'s.)
 */
async function pausedByProvider(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const c = await draft(ctx, ctx.tamsin, EMAIL_STATES.paused, "The trade counter opens at seven from Monday", ctx.topics.newsletter, {
    heading: "The trade counter opens at seven",
    line: "From Monday the counter in Columbus opens at 07:00 on weekdays, an hour earlier, so you can collect before the first shift.",
    button: "See the counter's hours",
    href: "https://larkmoor-supply.example/trade-counter",
    preheader: "An hour earlier on weekdays, from Monday.",
  });
  const started = new Date(now.getTime() - 26 * HOUR);
  await writeIn(ctx, c.id, started);
  const first = (await db.select({ contactId: campaignRecipients.contactId }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.state, "queued"))).orderBy(sql`md5(lower(${campaignRecipients.email}))`).limit(40)).map((r) => r.contactId);
  await handOver(ctx, c.id, sql`contact_id IN ${first}`, started, { open: 30, click: 5, bounceEvery: 20 });
  await db.update(campaigns).set({ state: "sending", pauseReason: null }).where(eq(campaigns.id, c.id));
  const at = new Date(started.getTime() + 12 * MIN);
  const paused = await pauseCampaign(db, c.id, { reason: "provider", detail: "it refused 5 messages in a row: 554 Message rejected: Sending paused for this account. Review your account's reputation, then ask for sending to resume." }, at);
  if (!paused) throw new Error(`email states seed: ${EMAIL_STATES.paused} did not pause`);
  await refreshCounts(db, c.id);
}

async function cancelled(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const c = await draft(ctx, ctx.tamsin, EMAIL_STATES.cancelled, "Clearance weekend: ex-display racking from $40 a bay", ctx.topics.newsletter, {
    heading: "Clearance weekend",
    line: "Ex-display pallet racking and shelving from the Columbus showroom, from $40 a bay, this Saturday and Sunday only, while it lasts.",
    button: "See what is left",
    href: "https://larkmoor-supply.example/clearance",
    preheader: "Ex-display racking from $40 a bay, this weekend only.",
  });
  const started = new Date(now.getTime() - 10 * DAY);
  await writeIn(ctx, c.id, started);
  const first = (await db.select({ contactId: campaignRecipients.contactId }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.state, "queued"))).orderBy(sql`md5(lower(${campaignRecipients.email}))`).limit(70)).map((r) => r.contactId);
  await handOver(ctx, c.id, sql`contact_id IN ${first}`, started, { open: 52, click: 20 });
  ok(await cancelCampaign(db, ctx.tamsin, c.id, new Date(started.getTime() + 40 * MIN)), "cancelling the clearance");
  await db.update(campaigns).set({ updatedAt: new Date(started.getTime() + 40 * MIN) }).where(eq(campaigns.id, c.id));
}

async function sentBack(ctx: SeedCtx): Promise<void> {
  const { db, agent, now } = ctx;
  const c = await draft(ctx, agent, EMAIL_STATES.sentBack, "Order by Tuesday 22 December for delivery before the holidays", ctx.topics.newsletter, {
    heading: "Last order dates before the holidays",
    line: "Order by Tuesday 22 December and we deliver before the yard closes on the 24th. Orders after that go out on 4 January.",
    button: "Order now",
    href: "https://larkmoor-supply.example/order",
    preheader: "Order by Tuesday 22 December.",
  });
  const at = new Date(now.getTime() + 2 * DAY);
  ok(await releaseCampaign(db, agent, c.id, { via: "tool", at: at.toISOString(), note: "Customers asked last year when the last delivery day was. This tells the newsletter on Thursday morning, with the dates from the shared calendar." }), "the agent's ask");
  ok(await sendBack(db, ctx.tamsin, c.id, "The last delivery day is Friday 18 December, not the 22nd: the drivers finish that week. Change the date and ask again."), "sending it back");
  await db.update(campaigns).set({ askedAt: new Date(now.getTime() - 5 * HOUR), sentBackAt: new Date(now.getTime() - 3 * HOUR), updatedAt: new Date(now.getTime() - 3 * HOUR) }).where(eq(campaigns.id, c.id));
}

/**
 * The first went whole twelve days ago, with no bounce: a bounce would put a reader the later parts
 * write to on the do-not-mail list, and a test whose clock still ran would finish on the preview's own
 * worker, whose mail no service reports on. The second's wait is over and a person picks.
 */
async function subjectTest(ctx: SeedCtx, name: string, manual: boolean): Promise<void> {
  const { db, now } = ctx;
  const c = manual
    ? await draft(ctx, ctx.tamsin, name, "The Ridgeway stool is back", ctx.topics.newsletter, {
        heading: "The Ridgeway stool is back",
        line: "The stool that sold out in November is back in oak and in black ash, with a footrest at two heights.",
        button: "See the Ridgeway stool",
        href: "https://larkmoor-supply.example/ridgeway",
        preheader: "Back in oak and black ash.",
      })
    : await draft(ctx, ctx.tamsin, name, "Your January stock check, in one page", ctx.topics.newsletter, {
        heading: "The January stock check",
        line: "A one-page list for counting what is on your racking before the new year's orders: bays, beams, decks and the safety signs.",
        button: "Download the list",
        href: "https://larkmoor-supply.example/stock-check",
        preheader: "One page, for counting before the year's first orders.",
      });
  ok(await setSubjectTest(db, ctx.tamsin, c.id, { subject: manual ? "Back in stock: the stool that sold out" : "Count your racking before the price change", sharePercent: 30, waitMinutes: 240, pick: manual ? "manual" : "auto" }), `${name}'s test`);
  const started = manual ? new Date(now.getTime() - 22 * HOUR) : new Date(now.getTime() - 12 * DAY - 6 * HOUR);
  await writeIn(ctx, c.id, started);
  await dealTestByAddress(db, c.id);
  await handOver(ctx, c.id, sql`in_test`, started, { open: manual ? 48 : 34, click: manual ? 18 : 9 });
  const decideAt = new Date(started.getTime() + 10 * MIN + 4 * HOUR);
  await db.update(campaigns).set({ state: "sending", pauseReason: null, testPhase: "waiting", testDecideAt: decideAt, updatedAt: started }).where(eq(campaigns.id, c.id));
  if (!manual) {
    // Written in while paused, as every seeded send is.
    if (!(await decideTest(db, c.id, new Date(decideAt.getTime() + MIN)))) throw new Error(`email states seed: ${name} was not decided`);
    await db.update(campaigns).set({ state: "paused", pauseReason: "person" }).where(eq(campaigns.id, c.id));
    await handOver(ctx, c.id, sql`NOT in_test`, new Date(decideAt.getTime() + 2 * MIN), { open: 38, click: 11 });
    const finished = new Date(decideAt.getTime() + 14 * MIN);
    await db.update(campaigns).set({ state: "sent", pauseReason: null, finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, c.id));
    const counts = await refreshCounts(db, c.id);
    await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: c.id, meta: { count: counts.handed } });
    return;
  }
  await refreshCounts(db, c.id);
}
