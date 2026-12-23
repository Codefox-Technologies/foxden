import { and, eq, isNull, sql } from "drizzle-orm";
import { reports, resultsReports } from "@/lib/db/schema";
import { addReport, type ReportInput } from "@/lib/reports/reports";
import { addResultsNote } from "@/lib/analytics/notes";
import { linkFor } from "@/lib/reports/links";
import { archiveReport as archiveMail, createReport as createMail, pauseReport, updateReport as updateMail } from "@/lib/results-reports/reports";
import { periodBefore } from "@/lib/results-reports/schedule";
import { createShare, revokeShare } from "@/lib/results-share/shares";
import { addCost, listCosts, type CostInput } from "@/lib/revenue/costs";
import type { SeedCtx } from "./ctx";

/**
 * Last in the areas' order: it reads what every area made. Every one is found by its name before it is
 * made, so a second run makes nothing.
 */

const REPORTS: ReadonlyArray<ReportInput & { name: string }> = [
  { name: "New people by source", description: `Where new people first came from.`, dataset: "people", group_by: ["source"], chart: "bars", period: "90d", everyone: true },
  { name: "Email outcomes by campaign", description: `What happened to each campaign's sends.`, dataset: "email_sends", group_by: ["campaign", "state"], chart: "stack", period: "90d", everyone: true },
  { name: "What each channel brought", description: `Won and spent, month by month, per currency.`, dataset: "revenue", group_by: ["month", "channel"], measures: ["sum:won", "sum:spent"], chart: "time", period: "12m", everyone: true },
  { name: "Opens and clicks by campaign", description: `Each campaign's sends, opens and clicks, as a table.`, dataset: "email_sends", group_by: ["campaign"], measures: ["count", "sum:opens", "sum:clicks"], chart: "none", period: "90d", everyone: true },
];

/** The two weeks after the new price book went live (34 days back). */
const priceBookDays = (now: Date): string => {
  const day = (back: number) => new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  return `${day(34)}:${day(21)}`;
};

export async function seedReports({ db, tamsin, agent, now }: SeedCtx): Promise<void> {
  const ids = new Map<string, string>();
  const ownDays = { name: "After the price book", description: `Where new people came from in the two weeks after the price book went live.`, dataset: "people", group_by: ["source"], chart: "bars", from: priceBookDays(now).split(":")[0], to: priceBookDays(now).split(":")[1], everyone: true };
  for (const input of [...REPORTS, ownDays]) {
    const [had] = await db.select({ id: reports.id }).from(reports).where(and(eq(reports.name, input.name), isNull(reports.ownerId))).limit(1);
    if (had) {
      ids.set(input.name, had.id);
      continue;
    }
    const made = await addReport(db, tamsin, input);
    if ("error" in made) throw new Error(`the demo's report ${input.name}: ${made.error}`);
    ids.set(input.name, made.id);
  }
  const people = ids.get("New people by source")!;
  const channels = ids.get("What each channel brought")!;
  const outcomes = ids.get("Email outcomes by campaign")!;
  // As Tamsin's own change (she can see revenue).
  const [mail] = await db.select().from(resultsReports).where(eq(resultsReports.name, "Monday numbers")).limit(1);
  if (mail && !mail.reportIds.includes(channels)) {
    const done = await updateMail(db, tamsin, mail.id, { report_ids: [...mail.reportIds, channels], fingerprint: mail.fingerprint }, "screen", now);
    if ("error" in done) throw new Error(`the demo's mail with its CSV: ${done.error}`);
  }
  const [asked] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM results_shares WHERE name = 'Monday morning for the partners'`);
  if (!asked!.n) {
    const made = await createShare(db, agent, { name: "Monday morning for the partners", sections: [], report_ids: [people, outcomes], note: "The partners asked for the week's figures; they name nobody." }, "tool");
    if ("error" in made) throw new Error(`the demo's waiting link: ${made.error}`);
  }
  const [waits] = await db.select({ id: resultsReports.id }).from(resultsReports).where(eq(resultsReports.name, "Sources for the sales call")).limit(1);
  if (!waits) {
    const made = await createMail(db, agent, { name: "Sources for the sales call", sections: ["traffic", "sources"], report_ids: [people], members: [tamsin.id], note: "Tom asked for the week's sources before Thursday's sales call." }, "tool", now);
    if ("error" in made) throw new Error(`the demo's waiting mail: ${made.error}`);
  }
  await seedResultsEverything({ db, tamsin, agent, now } as SeedCtx, channels);
}

/** By name, so a second run makes nothing. */
const EVERY_DATASET: ReadonlyArray<ReportInput & { name: string }> = [
  { name: "Who opened and clicked", description: `Each campaign's opens, clicks, stops and spam marks.`, dataset: "email_engagement", group_by: ["campaign", "kind"], chart: "stack", period: "90d", everyone: true },
  { name: "Journeys: what came of each step", description: `Each journey's steps and what came of them.`, dataset: "journeys", group_by: ["journey", "outcome"], chart: "stack", period: "90d", everyone: true },
  { name: "Pages and forms: views and sign-ups", description: `Each page's views and the sign-ups it brought.`, dataset: "pages_forms", group_by: ["page"], measures: ["sum:views", "sum:signups"], chart: "bars", period: "30d", everyone: true },
  { name: "Blog: most read", description: `The blog's posts by views.`, dataset: "blog", group_by: ["post"], measures: ["sum:views"], chart: "bars", period: "90d", everyone: true },
  { name: "Posts by network", description: `What went out on each network.`, dataset: "posts", group_by: ["network"], chart: "bars", period: "90d", everyone: true },
  { name: "Website, day by day", description: `Visitors and page views each day.`, dataset: "website", group_by: ["day"], measures: ["sum:visitors", "sum:views"], chart: "time", period: "30d", everyone: true },
  { name: "Mentions by source", description: `Where Larkmoor was talked about.`, dataset: "mentions", group_by: ["source"], measures: ["sum:mentions"], chart: "bars", period: "30d", everyone: true },
  { name: "Ads: audiences and conversions", description: `What the ad platforms were sent, by platform.`, dataset: "ads", group_by: ["platform", "kind"], chart: "stack", period: "90d", everyone: true },
];

async function seedResultsEverything({ db, tamsin, now }: SeedCtx, channels: string): Promise<void> {
  const day = (back: number) => new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  const ids = new Map<string, string>();
  for (const input of EVERY_DATASET) {
    const [had] = await db.select({ id: reports.id }).from(reports).where(and(eq(reports.name, input.name), isNull(reports.ownerId))).limit(1);
    const made = had ?? (await addReport(db, tamsin, input));
    if ("error" in made) throw new Error(`the demo's report ${input.name}: ${made.error}`);
    ids.set(input.name, made.id);
  }
  // As the send leaves them; the first was not sent (the server had no mail service that week).
  const [monday] = await db.select().from(resultsReports).where(eq(resultsReports.name, "Monday numbers")).limit(1);
  if (monday) {
    const [sends] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM results_report_sends WHERE report_id = ${monday.id}`);
    if (sends!.n < 2) {
      for (const weeks of [4, 3, 2, 1]) {
        const at = new Date(now.getTime() - weeks * 7 * 86_400_000);
        const period = periodBefore(monday, at);
        if (weeks === 4) {
          await db.execute(sql`INSERT INTO results_report_sends (report_id, period_key, state, reason, recipients, failed, posts, at) VALUES (${monday.id}, ${period.key}, 'not_sent', 'no_mail_service', 0, 0, 0, ${at.toISOString()}::timestamptz) ON CONFLICT DO NOTHING`);
          continue;
        }
        await db.execute(sql`INSERT INTO results_report_sends (report_id, period_key, state, recipients, failed, posts, at) VALUES (${monday.id}, ${period.key}, 'sent', 1, 0, 0, ${at.toISOString()}::timestamptz) ON CONFLICT DO NOTHING`);
        await linkFor(db, monday.id, channels, period, at);
      }
      await db.execute(sql`UPDATE report_links SET first_opened_at = created_at + interval '3 hours' WHERE mail_id = ${monday.id} AND created_at = (SELECT max(created_at) FROM report_links WHERE mail_id = ${monday.id})`);
    }
  }
  const mails = new Set((await db.select({ name: resultsReports.name }).from(resultsReports)).map((m) => m.name));
  if (!mails.has("The owners' month")) {
    const made = await createMail(db, tamsin, { name: "The owners' month", sections: ["traffic", "sources", "goals"], frequency: "monthly", members: [tamsin.id], report_ids: [channels] }, "screen", now);
    if ("error" in made) throw new Error(`the demo's monthly mail: ${made.error}`);
    const paused = await pauseReport(db, tamsin, made.id, now);
    if ("error" in paused) throw new Error(`the demo's paused mail: ${paused.error}`);
  }
  if (!mails.has("Open day week")) {
    const made = await createMail(db, tamsin, { name: "Open day week", sections: ["traffic", "pages"], members: [tamsin.id] }, "screen", now);
    if ("error" in made) throw new Error(`the demo's archived mail: ${made.error}`);
    const archived = await archiveMail(db, tamsin, made.id, now);
    if ("error" in archived) throw new Error(`the demo's archived mail: ${archived.error}`);
  }
  const [shared] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM results_shares WHERE name = 'Autumn trade show figures'`);
  if (!shared!.n) {
    const made = await createShare(db, tamsin, { name: "Autumn trade show figures", sections: ["traffic", "places"], periods: ["30d"], password: "harbour-2026", ends: "30d" }, "screen", new Date(now.getTime() - 40 * 86_400_000));
    if ("error" in made) throw new Error(`the demo's revoked link: ${made.error}`);
    const revoked = await revokeShare(db, tamsin, made.share.id, new Date(now.getTime() - 12 * 86_400_000));
    if ("error" in revoked) throw new Error(`the demo's revoked link: ${revoked.error}`);
  }

  if (!(await listCosts(db)).some((c) => c.note === "Autumn trade show stand, Columbus")) {
    const campaign = async (name: string) => (await db.execute<{ id: string }>(sql`SELECT id FROM campaigns WHERE name = ${name} LIMIT 1`))[0]?.id ?? null;
    const november = await campaign("November newsletter");
    const costs: Array<CostInput & { note: string }> = [
      { from_day: "2026-09-01", to_day: "2026-09-30", amount_minor: 45000, currency: "USD", channel_id: "chn_paid_social", note: "LinkedIn sponsored posts, September" },
      { from_day: "2026-10-01", to_day: "2026-10-31", amount_minor: 52000, currency: "USD", channel_id: "chn_paid_social", note: "LinkedIn sponsored posts, October" },
      { from_day: "2026-10-14", to_day: "2026-10-16", amount_minor: 380000, currency: "USD", channel_id: "chn_demo_events", note: "Autumn trade show stand, Columbus" },
      { from_day: "2026-11-01", to_day: "2026-11-30", amount_minor: 18000, currency: "USD", channel_id: "chn_email", note: "Newsletter design and photography", ...(november ? { object_kind: "campaign", object_id: november } : {}) },
      { from_day: "2026-11-15", to_day: "2026-11-30", amount_minor: 24000, currency: "USD", channel_id: "chn_search", note: "Racking guide writing (SEO)" },
      { from_day: "2026-12-01", to_day: "2026-12-31", amount_minor: 9000, currency: "USD", channel_id: "chn_referral", note: "Referral thank-you gift cards" },
    ];
    // Events is the channel revenue's part made; a cost waits for its channel.
    const known = new Set((await db.execute<{ id: string }>(sql`SELECT id FROM channels`)).map((c) => c.id));
    for (const c of costs.filter((x) => known.has(String(x.channel_id)))) {
      const made = await addCost(db, tamsin, c);
      if ("error" in made) throw new Error(`the demo's cost ${c.note}: ${made.error}`);
    }
  }
  if (!(await db.execute<{ id: string }>(sql`SELECT id FROM tracked_sites WHERE id = ${WEBSITE}`)).length) return;
  const notes = new Set((await db.execute<{ text: string }>(sql`SELECT text FROM results_notes WHERE removed_at IS NULL`)).map((n) => n.text));
  for (const [back, text] of [[54, "Autumn trade show"], [19, "Racking safety week sent"], [9, "Spring open day page live"]] as const) {
    if (!notes.has(text)) await addResultsNote(db, tamsin, { day: day(back), text, site_id: WEBSITE });
  }
}

const WEBSITE = "sit_larkmoorwebsite0";
