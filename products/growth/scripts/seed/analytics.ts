import { eq, sql } from "drizzle-orm";
import { formSignups, forms, trackedSites } from "@/lib/db/schema";
import { recordSignup } from "@/lib/forms/signup";
import { startStamp } from "@/lib/forms/tokens";
import { runDigest } from "@/lib/analytics/digest";
import { addResultsNote } from "@/lib/analytics/notes";
import { createReport, getReport } from "@/lib/results-reports/reports";
import { periodBefore } from "@/lib/results-reports/schedule";
import { createShare } from "@/lib/results-share/shares";
import { creditAllDue, runCreditDue } from "@/lib/revenue/credit-jobs";
import { recordTouch, writeClickTouches, writeVisitTouches } from "@/lib/revenue/touches";
import type { SeedCtx } from "./ctx";

/**
 * Shaped on revenue's seeded counts. Idempotent: nothing is added to a day that has its visitors
 * already.
 */

/** Revenue's seeded site (`./revenue.ts`): an id the collector takes (`sit_` and 16 letters or digits). */
const SITE = "sit_larkmoorwebsite0";

export async function seedAnalytics(ctx: SeedCtx): Promise<void> {
  await seedVisitRows(ctx);
  await seedSiteSignups(ctx);
  await seedPageVisitors(ctx);
  await seedCountries(ctx);
  // Before the returns: the visits these two write are first visits too, so a second run finds nothing new
  // to add.
  await seedDealJourneys(ctx);
  await seedFlagshipCohort(ctx);
  await seedReturns(ctx);
  await seedGoals(ctx);
  await seedSharing(ctx);
}

/**
 * Last of all: the returns, the touches and the digest of everything the other parts made, so a second
 * run of the seed adds none.
 */
export async function seedAnalyticsLast({ db, now }: SeedCtx): Promise<void> {
  await seedReturns({ db, now });
  // For the views written since analytics' part (the areas after it add page and post views).
  await seedPageVisitors({ db });
  await pageCountries({ db });
  // Every email click since revenue's part, as the click worker would make it.
  await writeClickTouches(db);
  // As the visits worker turns them into touches, so the retention below counts each person from their
  // first touch.
  await writeVisitTouches(db);
  await runDigest(db, new Date(now.getTime() + DAY));
}

/** Never after today. Each return is at its own whole hour, added once. */
export async function seedReturns({ db, now }: Pick<SeedCtx, "db" | "now">, site = SITE): Promise<void> {
  await db.execute(sql`
    WITH first AS (
      SELECT v.visitor_id, min(v.started_at) AS f FROM site_visits v WHERE v.site_id = ${site} GROUP BY v.visitor_id
    ), back AS (
      SELECT f.visitor_id, b.contact_id, date_trunc('hour', f.f) + w * interval '7 days' + interval '3 hours' AS at, w
      FROM first f JOIN site_visitors b ON b.id = f.visitor_id CROSS JOIN generate_series(1, 6) w
      WHERE abs(hashtext(f.visitor_id || ':' || w::text)) % 100 < 56 - w * 8
    )
    INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, referrer_host, source, medium, campaign, click_kind, pages, paths, path_secs, contact_id)
    SELECT visitor_id, ${site}, at, at + interval '4 minutes', at + interval '34 minutes', 'www.larkmoor-supply.example', (ARRAY['/racking', '/price-book', '/'])[1 + w % 3], '', CASE WHEN w % 2 = 0 THEN 'newsletter' ELSE '' END,
           CASE WHEN w % 2 = 0 THEN 'email' ELSE '' END, '', '', 2, ARRAY[(ARRAY['/racking', '/price-book', '/'])[1 + w % 3], '/contact'], ARRAY[0, 120], contact_id
    FROM back b
    WHERE at < ${now.toISOString()}::timestamptz AND NOT EXISTS (SELECT 1 FROM site_visits v WHERE v.visitor_id = b.visitor_id AND v.started_at = b.at)`);
  await db.execute(sql`
    UPDATE site_visitors b SET last_seen_at = v.last FROM (SELECT visitor_id, max(started_at) AS last FROM site_visits WHERE site_id = ${site} GROUP BY 1) v
    WHERE v.visitor_id = b.id AND b.last_seen_at < v.last`);
}

/**
 * The demo's visit rows: day numbers 1,900,000,001 to 1,900,001,000, each started on a whole minute. A
 * real visitor's day number (31 bits of its code) does reach numbers this high, but a real visit, timed
 * to the millisecond, all but never starts on the minute. Every count below reads only these, so a site
 * sent real visits keeps them out of the demo's figures.
 */
const ROWS_FROM = 1_900_000_000;
const ROWS_MAX = 1_000;
const DAY = 86_400_000;
const demoRows = (site: string) => sql`site_id = ${site} AND day_number BETWEEN ${ROWS_FROM + 1} AND ${ROWS_FROM + ROWS_MAX} AND started_at = date_trunc('minute', started_at)`;

/**
 * The site's day counts are worked out from these rows, as the collector writes both from one visit, so
 * the overview, goals, paths and funnels read one set of visits.
 */
export async function seedVisitRows({ db, now }: Pick<SeedCtx, "db" | "now">, site = SITE): Promise<void> {
  const [had] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_visit_rows WHERE ${demoRows(site)}`);
  if (had!.n) return;
  const today = now.toISOString().slice(0, 10);
  await db.execute(sql`
    WITH counted AS (SELECT day, sum(arrivals)::int AS arrivals FROM site_page_days WHERE site_id = ${site} GROUP BY day),
    v AS (
      SELECT d, n, (${today}::date - d) AS day, (${today}::date - d)::timestamp + make_interval(hours => 8 + (n % 10), mins => (n * 7) % 60) AS started,
             abs(hashtext('s' || d::text || ':' || n::text)) % 7 AS s
      FROM generate_series(1, 120) d
      LEFT JOIN counted c ON c.day = ${today}::date - d
      CROSS JOIN LATERAL generate_series(1, least(${ROWS_MAX}, coalesce(c.arrivals, 50 + (abs(hashtext(d::text)) % 25)))) n
    ), shaped AS (
      SELECT v.*,
        CASE n % 10 WHEN 0 THEN ARRAY['/', '/racking', '/racking/narrow-aisle'] WHEN 1 THEN ARRAY['/', '/price-book'] WHEN 2 THEN ARRAY['/blog/winter-racking-checks', '/racking']
                    WHEN 3 THEN ARRAY['/'] WHEN 4 THEN ARRAY['/racking', '/racking/narrow-aisle', '/contact'] WHEN 5 THEN ARRAY['/price-book', '/price-book/2027']
                    WHEN 6 THEN CASE WHEN d <= 30 THEN ARRAY['/open-day'] ELSE ARRAY['/racking/heavy-duty'] END WHEN 7 THEN ARRAY['/stools', '/racking/heavy-duty']
                    WHEN 8 THEN ARRAY['/about', '/contact'] ELSE ARRAY['/racking', '/racking/heavy-duty'] END AS paths,
        CASE n % 10 WHEN 0 THEN CASE WHEN n % 20 = 0 THEN ARRAY['Book a check'] ELSE '{}'::text[] END WHEN 4 THEN ARRAY['Quote sent'] WHEN 5 THEN ARRAY['File download'] ELSE '{}'::text[] END AS actions
      FROM v
    )
    INSERT INTO site_visit_rows (site_id, day, day_number, started_at, last_at, host, entry, exit, paths, path_secs, actions, action_secs, pages, seconds,
                                 bounced, source, medium, campaign, referrer_host, click_kind, country, region, device, browser, os)
    SELECT ${site}, day, ${ROWS_FROM} + 1 + ((n - 1) * 5) / 6, started, started + make_interval(secs => 40 * cardinality(paths) + 30), 'www.larkmoor-supply.example', paths[1], paths[cardinality(paths)], paths,
           ARRAY(SELECT (i - 1) * 40 FROM generate_series(1, cardinality(paths)) i), actions, ARRAY(SELECT 40 * cardinality(paths) - 20 FROM unnest(actions)),
           cardinality(paths), 40 * cardinality(paths) + 30, cardinality(paths) = 1 AND cardinality(actions) = 0,
           (ARRAY['', '', '', 'linkedin', 'google', '', 'newsletter'])[1 + s], (ARRAY['', '', '', 'social', 'cpc', '', 'email'])[1 + s],
           (ARRAY['', '', '', 'bay-of-the-week', 'spring-open-day', '', ''])[1 + s], (ARRAY['www.linkedin.com', 'www.google.com', '', '', 'www.google.com', 'harbourmasters.example', ''])[1 + s],
           (ARRAY['', '', '', '', 'gclid', '', ''])[1 + s],
           (ARRAY['US', 'US', 'GB', 'IE', 'ZA', 'US', 'DE'])[1 + n % 7], '', (ARRAY['desktop', 'phone', 'desktop', 'tablet'])[1 + n % 4],
           (ARRAY['chrome', 'safari', 'edge', 'firefox'])[1 + n % 4], (ARRAY['windows', 'ios', 'macos', 'android'])[1 + n % 4]
    FROM shaped`);
  // Revenue's own counts of the same days give way to these.
  await db.execute(sql`DELETE FROM site_page_days WHERE site_id = ${site}`);
  await db.execute(sql`DELETE FROM site_source_days WHERE site_id = ${site}`);
  await db.execute(sql`DELETE FROM site_visitor_days WHERE site_id = ${site}`);
  await db.execute(sql`DELETE FROM site_device_days WHERE site_id = ${site}`);
  await db.execute(sql`
    INSERT INTO site_device_days (site_id, day, device, browser, os, views, arrivals)
    SELECT site_id, day, device, browser, os, sum(pages), count(*) FROM site_visit_rows WHERE ${demoRows(site)} GROUP BY site_id, day, device, browser, os`);
  await db.execute(sql`
    INSERT INTO site_page_days (site_id, day, host, path, views, arrivals, visitors, entries, entry_bounces, entry_seconds, exits)
    SELECT r.site_id, r.day, r.host, u.p, count(*), count(*) FILTER (WHERE u.i = 1), count(DISTINCT r.day_number), count(*) FILTER (WHERE u.i = 1),
           count(*) FILTER (WHERE u.i = 1 AND r.bounced), coalesce(sum(r.seconds) FILTER (WHERE u.i = 1), 0), count(*) FILTER (WHERE u.i = cardinality(r.paths))
    FROM site_visit_rows r CROSS JOIN LATERAL unnest(r.paths) WITH ORDINALITY AS u(p, i) WHERE ${demoRows(site)}
    GROUP BY r.site_id, r.day, r.host, u.p`);
  await db.execute(sql`
    INSERT INTO site_source_days (site_id, day, source, medium, campaign, content, term, referrer_host, click_kind, views, arrivals, visitors, visits, bounces, visit_seconds)
    SELECT site_id, day, source, medium, campaign, content, term, referrer_host, click_kind, sum(pages), count(*), count(DISTINCT day_number), count(*), count(*) FILTER (WHERE bounced), sum(seconds)
    FROM site_visit_rows WHERE ${demoRows(site)} GROUP BY site_id, day, source, medium, campaign, content, term, referrer_host, click_kind`);
  await db.execute(sql`
    INSERT INTO site_visitor_days (site_id, day, visitors, visits, bounces, visit_seconds, pages)
    SELECT site_id, day, count(DISTINCT day_number), count(*), count(*) FILTER (WHERE bounced), sum(seconds), sum(pages)
    FROM site_visit_rows WHERE ${demoRows(site)} GROUP BY site_id, day`);
  await db.execute(sql`
    INSERT INTO site_event_days (site_id, day, name, kind, currency, events, value_minor)
    SELECT site_id, day, a, CASE a WHEN 'File download' THEN 'download' ELSE 'custom' END, CASE a WHEN 'Quote sent' THEN 'USD' ELSE '' END, count(*), CASE a WHEN 'Quote sent' THEN count(*) * 180000 ELSE 0 END
    FROM site_visit_rows, unnest(actions) a WHERE ${demoRows(site)} GROUP BY 1, 2, 3 ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    INSERT INTO site_event_page_days (site_id, day, name, path, events)
    SELECT site_id, day, a, exit, count(*) FROM site_visit_rows, unnest(actions) a WHERE ${demoRows(site)} GROUP BY 1, 2, 3, 4 ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    INSERT INTO site_event_prop_days (site_id, day, name, key, value, currency, events, value_minor)
    SELECT site_id, day, 'Quote sent', 'aisle', CASE WHEN day_number % 3 = 0 THEN 'wide' ELSE 'narrow' END, 'USD', count(*), count(*) * 180000
    FROM site_visit_rows WHERE ${demoRows(site)} AND 'Quote sent' = ANY(actions) GROUP BY 1, 2, 5 ON CONFLICT DO NOTHING`);
}

/** 34 in the last 30 days, 26 over the 90 days before. */
export const SITE_SIGNUPS = { recent: 34, earlier: 26 } as const;
const FIRST = ["Alma", "Bruno", "Cara", "Dmitri", "Esme", "Felix", "Gemma", "Hamid", "Ines", "Jude", "Kofi", "Lena", "Marco", "Nadia", "Oscar", "Petra", "Rafael", "Sian", "Tomas", "Vera"];
const LAST = ["Ashworth", "Brennan", "Castell", "Dorsey", "Ellery", "Fenwick", "Garland", "Holt", "Ingram", "Kerr", "Lomax", "Mercer", "Norris", "Oakley", "Pargeter"];
const FIRMS = ["Ashgrove Builders", "Bramley Foods", "Copse Logistics", "Dale Hardware", "Eastgate Motors", "Ferris Print", "Glenmore Farm Supply", "Hollin Brewing"];
const signupPick = (key: string, n: number) => [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 11) % n;

/**
 * Through the one sign-up path, each dated within the site's counted days; the confirmation mail each
 * would have sent is not queued. Once: a second run adds nothing. Answers how many it made.
 */
export async function seedSiteSignups({ db, now, topics }: Pick<SeedCtx, "db" | "now" | "topics">, site = SITE): Promise<number> {
  const [tracked] = await db.select({ hosts: trackedSites.hosts }).from(trackedSites).where(eq(trackedSites.id, site)).limit(1);
  if (!tracked?.hosts.length) return 0;
  const host = tracked.hosts.at(-1)!;
  const hostList = `{${tracked.hosts.join(",")}}`;
  const [had] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM form_signups WHERE evidence->>'page' IN ('script', 'popup') AND evidence->>'host' = ANY(${hostList}::text[])`);
  if (had!.n) return 0;
  const [form] = await db.select().from(forms).where(eq(forms.name, "Newsletter sign-up")).limit(1);
  if (!form) return 0;
  const made: Array<{ id: string; at: Date }> = [];
  const total = SITE_SIGNUPS.recent + SITE_SIGNUPS.earlier;
  for (let i = 0; i < total; i++) {
    const daysBack = i < SITE_SIGNUPS.recent ? 1 + signupPick(`d${i}`, 29) : 31 + signupPick(`d${i}`, 89);
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - daysBack * DAY + (8 + signupPick(`h${i}`, 10)) * 3_600_000 + signupPick(`m${i}`, 60) * 60_000);
    const first = FIRST[signupPick(`f${i}`, FIRST.length)]!;
    const last = LAST[signupPick(`l${i}`, LAST.length)]!;
    const firm = FIRMS[signupPick(`c${i}`, FIRMS.length)]!;
    const values = new FormData();
    values.set("email", `${first}.${last}.s${i}@${firm.toLowerCase().replace(/[^a-z]+/g, "")}.example`.toLowerCase());
    values.set("first_name", first);
    if (topics.newsletter) values.set("topic", topics.newsletter);
    values.set("consent", "yes");
    values.set("started", startStamp(form.id, Date.now() - 40_000));
    await recordSignup(db, form, { values, ip: `203.0.113.${10 + (i % 200)}`, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", page: i % 3 === 0 ? "popup" : "script", host });
    const [row] = await db.select({ id: formSignups.id }).from(formSignups).where(eq(formSignups.formId, form.id)).orderBy(sql`created_at DESC`).limit(1);
    if (row) made.push({ id: row.id, at });
  }
  if (made.length) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' IN ${made.map((m) => m.id)}`);
  for (const m of made) {
    await db.update(formSignups).set({ createdAt: m.at, lastMailedAt: m.at, expiresAt: new Date(m.at.getTime() + 7 * DAY) }).where(eq(formSignups.id, m.id));
    await db.execute(sql`UPDATE contacts c SET created_at = ${m.at.toISOString()}::timestamptz, updated_at = ${m.at.toISOString()}::timestamptz FROM form_signups s WHERE s.id = ${m.id} AND c.id = s.contact_id AND c.created_at > ${m.at.toISOString()}::timestamptz`);
  }
  return made.length;
}

/**
 * A remembered visit and its action, two days before the earlier of their sign-up and their deal
 * opening, so the flagship funnel follows them past its first step. Once each (an action's origin names
 * it).
 */
export async function seedDealJourneys({ db, now }: Pick<SeedCtx, "db" | "now">, site = SITE): Promise<number> {
  const people = await db.execute<{ visitor: string; contact: string; before: Date }>(sql`
    SELECT DISTINCT ON (b.contact_id) b.id AS visitor, b.contact_id AS contact,
           least(min(d.opened_at), (SELECT min(s.created_at) FROM form_signups s WHERE s.contact_id = b.contact_id)) AS before
    FROM site_visitors b JOIN contacts c ON c.id = b.contact_id JOIN fennec_deals d ON c.fennec_contact_id = ANY(d.contact_fennec_ids) AND NOT d.is_test AND d.gone_at IS NULL
    GROUP BY b.id, b.contact_id ORDER BY b.contact_id, b.id`);
  let made = 0;
  for (const p of people) {
    const origin = `demo:deal-journey:${p.contact}`;
    const [had] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM tracked_events WHERE origin = ${origin}`);
    if (had!.n) continue;
    const at = new Date(Math.min(new Date(p.before).getTime() - 2 * DAY, now.getTime() - DAY));
    at.setUTCMinutes(0, 0, 0);
    const [visit] = await db.execute<{ id: number }>(sql`
      INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, pages, paths, path_secs, contact_id)
      VALUES (${p.visitor}, ${site}, ${at.toISOString()}, ${new Date(at.getTime() + 300_000).toISOString()}, ${new Date(at.getTime() + 2_100_000).toISOString()}, 'www.larkmoor-supply.example', '/racking',
              2, ARRAY['/racking', '/racking/narrow-aisle'], ARRAY[0, 90], ${p.contact}) RETURNING id`);
    await db.execute(sql`INSERT INTO tracked_events (site_id, visitor_id, visit_id, contact_id, at, name, kind, path, origin)
      VALUES (${site}, ${p.visitor}, ${visit!.id}, ${p.contact}, ${new Date(at.getTime() + 150_000).toISOString()}, 'Book a check', 'custom', '/racking/narrow-aisle', ${origin})`);
    made += 1;
  }
  return made;
}

/** Who of the 36 asked for a check, had a deal opened, and won it. */
export const FLAGSHIP = { people: 36, asked: (i: number) => i % 3 !== 2, opened: (i: number) => i % 3 === 0, won: new Set([9, 12, 15, 18, 24, 30]) } as const;

/**
 * The deals go in as the deals door would answer them (the practice Fennec's book is written from these
 * at the end), each person given their Fennec id. Once: a second run finds the first browser and stops.
 */
export async function seedFlagshipCohort({ db, now }: Pick<SeedCtx, "db" | "now">, site = SITE): Promise<number> {
  const browser = (i: number) => `FlagshipBrowser${String(i).padStart(7, "0")}`;
  const [had] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_visitors WHERE id = ${browser(0)}`);
  if (had!.n) return 0;
  const people = await db.execute<{ id: string; company: string | null; first_name: string | null }>(sql`
    SELECT c.id, c.company, c.first_name FROM contacts c
    WHERE c.archived_at IS NULL AND c.fennec_contact_id IS NULL AND c.company IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM site_visitors b WHERE b.contact_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL)
    ORDER BY c.normalized_email LIMIT ${FLAGSHIP.people}`);
  const SOURCES: Array<[string, string, string]> = [["", "", "www.google.com"], ["linkedin", "social", ""], ["newsletter", "email", ""], ["", "", ""]];
  const deals: Array<Record<string, unknown>> = [];
  for (const [i, p] of people.entries()) {
    const at = new Date(now.getTime() - (2 + Math.floor((i * 26) / FLAGSHIP.people)) * DAY);
    at.setUTCHours(9 + (i % 8), (i * 7) % 60, 0, 0);
    const [source, medium, referrer] = SOURCES[i % SOURCES.length]!;
    await db.execute(sql`INSERT INTO site_visitors (id, first_seen_at, last_seen_at, said_yes_at, yes_region, yes_words, contact_id, joined_at, joined_how)
      VALUES (${browser(i)}, ${at.toISOString()}, ${at.toISOString()}, ${at.toISOString()}, 'elsewhere', 'default-1', ${p.id}, ${at.toISOString()}, 'signup')`);
    const [visit] = await db.execute<{ id: number }>(sql`
      INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, referrer_host, source, medium, campaign, pages, paths, path_secs, contact_id)
      VALUES (${browser(i)}, ${site}, ${at.toISOString()}, ${new Date(at.getTime() + 300_000).toISOString()}, ${new Date(at.getTime() + 2_100_000).toISOString()}, 'www.larkmoor-supply.example', '/racking',
              ${referrer}, ${source}, ${medium}, '', 2, ARRAY['/racking', '/racking/narrow-aisle'], ARRAY[0, 90], ${p.id}) RETURNING id`);
    await recordTouch(db, { contactId: p.id, at, kind: "visit", source, medium, campaign: "", referrerHost: referrer, clickKind: "", origin: `demo:flagship:${p.id}` });
    if (!FLAGSHIP.asked(i)) continue;
    // Named as the deal journeys name theirs, so that part never gives these people a second one.
    await db.execute(sql`INSERT INTO tracked_events (site_id, visitor_id, visit_id, contact_id, at, name, kind, path, origin)
      VALUES (${site}, ${browser(i)}, ${visit!.id}, ${p.id}, ${new Date(at.getTime() + 150_000).toISOString()}, 'Book a check', 'custom', '/racking/narrow-aisle', ${`demo:deal-journey:${p.id}`})`);
    if (!FLAGSHIP.opened(i)) continue;
    const fennecId = `fen_demo_flag_${String(i).padStart(2, "0")}`;
    await db.execute(sql`UPDATE contacts SET fennec_contact_id = ${fennecId} WHERE id = ${p.id} AND fennec_contact_id IS NULL`);
    const opened = new Date(Math.min(at.getTime() + (1 + (i % 3)) * DAY + 2 * 3_600_000, now.getTime() - 6 * 3_600_000));
    const won = FLAGSHIP.won.has(i) ? new Date(Math.min(opened.getTime() + (3 + (i % 5)) * DAY, now.getTime() - 2 * 3_600_000)) : null;
    const company = p.company ?? "A racking customer";
    deals.push({ id: `deal_demo_flag_${String(i).padStart(2, "0")}`, title: `${company}, ${12 + ((i * 5) % 30)} bays`, company_id: `co_demo_flag_${i}`, company_name: company, status: won ? "won" : "open", value_minor: (8 + ((i * 7) % 20)) * 100_000, currency: "USD", opened_at: opened.toISOString(), won_at: won?.toISOString() ?? null, contact_fennec_ids: [fennecId] });
  }
  if (deals.length) {
    await db.execute(sql`INSERT INTO fennec_deals (id, title, company_id, company_name, status, value_minor, currency, opened_at, won_at, contact_fennec_ids, url, fennec_updated_at)
      SELECT id, title, company_id, company_name, status, value_minor, currency, opened_at, won_at, ARRAY(SELECT json_array_elements_text(contact_fennec_ids)), 'https://fennec.larkmoor.example/deals/' || id, now()
      FROM json_to_recordset(${JSON.stringify(deals)}::json) AS x(id text, title text, company_id text, company_name text, status text, value_minor bigint, currency text, opened_at timestamptz, won_at timestamptz, contact_fennec_ids json)
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`UPDATE fennec_deals_state SET deals = (SELECT count(*) FROM fennec_deals), won = (SELECT count(*) FROM fennec_deals WHERE status = 'won') WHERE id = 1`);
    // Made now rather than by the worker, as revenue's part makes it.
    await creditAllDue(db);
    while ((await runCreditDue(db)).left);
  }
  return people.length;
}

async function seedGoals({ db, tamsin, now }: SeedCtx): Promise<void> {
  await db.execute(sql`
    INSERT INTO goals (id, name, kind, event_name, value_kind, value_minor, currency, position, created_by) VALUES ('gol_demoaskedcheck01', 'Asked for a check', 'event', 'Book a check', 'fixed', 12000, 'USD', 0, ${tamsin.id})
    ON CONFLICT (id) DO NOTHING`);
  await db.execute(sql`INSERT INTO goals (id, name, kind, path_pattern, position, created_by) VALUES ('gol_demopricebook001', 'Read the price book', 'page', '/price-book*', 1, ${tamsin.id}) ON CONFLICT (id) DO NOTHING`);
  await db.execute(sql`INSERT INTO goals (id, name, kind, position, created_by) VALUES ('gol_demosignedup0001', 'Signed up', 'signup', 2, ${tamsin.id}) ON CONFLICT (id) DO NOTHING`);
  // Through the screens' own writers, by name and once.
  const { addGoal, listGoals } = await import("@/lib/analytics/goals");
  const goalNamed = new Map((await listGoals(db)).map((g) => [g.name, g.id]));
  const [enquiry] = await db.execute<{ id: string }>(sql`SELECT id FROM forms WHERE name = 'Trade account enquiry' AND archived_at IS NULL LIMIT 1`);
  const moreGoals = [
    { name: "Narrow-aisle quote", kind: "event", event_name: "Quote sent", prop_key: "aisle", prop_value: "narrow", value_kind: "event" },
    { name: "Downloaded a file", kind: "event", event_name: "File download" },
    ...(enquiry ? [{ name: "Asked for a trade account", kind: "signup", form_id: enquiry.id, value_kind: "fixed", value: "250", currency: "USD" }] : []),
  ];
  for (const g of moreGoals) {
    if (goalNamed.has(g.name)) continue;
    const made = await addGoal(db, tamsin, g);
    if ("error" in made) throw new Error(`the goal ${g.name}: ${made.error}`);
    goalNamed.set(made.name, made.id);
  }
  await runDigest(db, new Date(now.getTime() + DAY));
}

/** No mail leaves a seed: last week's send is only recorded. */
async function seedSharing({ db, tamsin, agent, now }: SeedCtx): Promise<void> {
  const [noted] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM results_notes WHERE text = 'New price book live'`);
  if (!noted!.n) await addResultsNote(db, tamsin, { day: new Date(now.getTime() - 34 * DAY).toISOString().slice(0, 10), text: "New price book live", site_id: SITE });
  const shares = new Set((await db.execute<{ name: string }>(sql`SELECT name FROM results_shares`)).map((s) => s.name));
  if (!shares.has("For the Harbour Group board")) {
    await createShare(db, tamsin, { name: "For the Harbour Group board", sections: ["traffic", "pages", "places", "goals"], site_id: SITE, periods: ["30d", "90d", "12m"] }, "screen");
  }
  if (!shares.has("Open day results")) await createShare(db, agent, { name: "Open day results", sections: ["traffic", "pages", "goals"], note: "For the open day's partners, as Tamsin asked on Monday." }, "tool");
  const [mailed] = await db.execute<{ id: string }>(sql`SELECT id FROM results_reports WHERE name = 'Monday numbers' LIMIT 1`);
  let mailId = mailed?.id;
  if (!mailId) {
    const made = await createReport(db, tamsin, { name: "Monday numbers", sections: ["traffic", "pages", "sources", "goals"], site_id: SITE, members: [tamsin.id] }, "screen", now);
    if ("error" in made) throw new Error(`the demo's mail: ${made.error}`);
    mailId = made.id;
  }
  const r = await getReport(db, mailId);
  if (r) {
    const period = periodBefore(r, now);
    await db.execute(sql`INSERT INTO results_report_sends (report_id, period_key, state, recipients, failed, posts, at) VALUES (${mailId}, ${period.key}, 'sent', 1, 0, 0, ${now.toISOString()}::timestamptz) ON CONFLICT DO NOTHING`);
    // As the send itself records it (`send.ts`): the mail's last send is that one.
    await db.execute(sql`UPDATE results_reports r SET last_sent_at = s.at FROM (SELECT max(at) AS at FROM results_report_sends WHERE report_id = ${mailId} AND state = 'sent') s
      WHERE r.id = ${mailId} AND s.at IS NOT NULL AND (r.last_sent_at IS NULL OR r.last_sent_at < s.at)`);
  }
}

/** By share (the rest unknown). */
const COUNTRIES: Array<[string, number]> = [
  ["US", 0.38],
  ["GB", 0.22],
  ["IE", 0.08],
  ["ZA", 0.07],
  ["DE", 0.06],
  ["NL", 0.05],
  ["AU", 0.04],
  ["", 0.1],
];

async function seedCountries({ db, now }: SeedCtx): Promise<void> {
  const shares = JSON.stringify(COUNTRIES.map(([country, share]) => ({ country, share })));
  await db.execute(sql`
    INSERT INTO site_country_days (site_id, day, country, region, views, visitors, visits, bounces, visit_seconds)
    SELECT v.site_id, v.day, c.country, '', round(v.pages * c.share)::int, round(v.visitors * c.share)::int, round(v.visits * c.share)::int, round(v.bounces * c.share)::int, round(v.visit_seconds * c.share)::bigint
    FROM site_visitor_days v CROSS JOIN json_to_recordset(${shares}::json) AS c(country text, share float8)
    WHERE v.site_id = ${SITE}
    ON CONFLICT (site_id, day, country, region) DO NOTHING`);
  await pageCountries({ db });
  await db.execute(sql`
    UPDATE analytics_settings SET geo_file_month = ${now.toISOString().slice(0, 7)}, geo_checked_at = ${now.toISOString()}::timestamptz
    WHERE id = 'default' AND geo_file_month IS NULL`);
}

/** For every day of views there is so far. */
async function pageCountries({ db }: Pick<SeedCtx, "db">): Promise<void> {
  const shares = JSON.stringify(COUNTRIES.map(([country, share]) => ({ country, share })));
  await db.execute(sql`
    INSERT INTO page_country_days (page_id, day, country, region, views, visitors)
    SELECT v.page_id, v.day, c.country, '', round(sum(v.views) * c.share)::int, round(sum(v.views) * 0.7 * c.share)::int
    FROM page_visits v CROSS JOIN json_to_recordset(${shares}::json) AS c(country text, share float8)
    GROUP BY v.page_id, v.day, c.country, c.share
    ON CONFLICT (page_id, day, country, region) DO NOTHING`);
  await db.execute(sql`
    INSERT INTO blog_country_days (target, day, country, region, views, visitors)
    SELECT v.target, v.day, c.country, '', round(sum(v.views) * c.share)::int, round(sum(v.views) * 0.72 * c.share)::int
    FROM blog_visits v CROSS JOIN json_to_recordset(${shares}::json) AS c(country text, share float8)
    GROUP BY v.target, v.day, c.country, c.share
    ON CONFLICT (target, day, country, region) DO NOTHING`);
}

/** Each day's visitors a little under its views, a visit about every 1.3 views. */
async function seedPageVisitors({ db }: Pick<SeedCtx, "db">): Promise<void> {
  await db.execute(sql`
    INSERT INTO page_visit_days (page_id, day, visitors, visits, bounces, visit_seconds)
    SELECT page_id, day, round(sum(views) * 0.7)::int, round(sum(views) * 0.76)::int, round(sum(views) * 0.76 * (0.4 + (abs(hashtext(page_id || day::text)) % 20) / 100.0))::int,
           (round(sum(views) * 0.76) * (40 + abs(hashtext(day::text || page_id)) % 80))::bigint
    FROM page_visits GROUP BY page_id, day
    ON CONFLICT (page_id, day) DO NOTHING`);
  await db.execute(sql`
    INSERT INTO blog_visit_days (target, day, visitors, visits, bounces, visit_seconds)
    SELECT target, day, round(sum(views) * 0.72)::int, round(sum(views) * 0.8)::int, round(sum(views) * 0.8 * (0.45 + (abs(hashtext(target || day::text)) % 20) / 100.0))::int,
           (round(sum(views) * 0.8) * (60 + abs(hashtext(day::text || target)) % 120))::bigint
    FROM blog_visits GROUP BY target, day
    ON CONFLICT (target, day) DO NOTHING`);
}

