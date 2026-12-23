import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { createContact } from "@/lib/audience/contacts";
import { refreshCounts } from "@/lib/campaigns/counts";
import { campaigns, contacts, formSignups, forms, pages, trackedSites } from "@/lib/db/schema";
import { confirmSignup, submitSignup } from "@/lib/forms/signup";
import { confirmToken, startStamp } from "@/lib/forms/tokens";
import { addCampaignName, listCampaignNames } from "@/lib/revenue/campaign-names";
import { creditAllDue, runCreditDue } from "@/lib/revenue/credit-jobs";
import { recordTouch, writeClickTouches, writeVisitTouches } from "@/lib/revenue/touches";
import { recordClick, recordOpen } from "@/lib/tracking/record";
import type { SeedCtx } from "./ctx";

/** Idempotent: fixed ids, and nothing is added twice. */

// An id the collector takes (`sit_` and 16 letters or digits), so the demo's site can be sent visits.
const SITE = "sit_larkmoorwebsite0";
// The address every seed uses (the blog's site is on www of it).
const HOSTS = ["larkmoor-supply.example", "www.larkmoor-supply.example"];
const COOKIE_DOMAIN = "larkmoor-supply.example";
/** The site's spike and Dana's click follow the newsletter. */
const NEWSLETTER_DAYS_BACK = 6;
const FENNEC = "https://fennec.larkmoor.example";
const DAY = 86_400_000;
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

/** A stable number in [0, n) from a key, so a run twice gives the same demo. */
const pick = (key: string, n: number) => parseInt(createHash("sha256").update(`revenue:${key}`).digest("hex").slice(0, 8), 16) % n;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const visitorId = (i: number) => createHash("sha256").update(`visitor:${i}`).digest("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 22).padEnd(22, "A");

const PATHS = ["/", "/racking", "/racking/heavy-duty", "/stools", "/open-day", "/about", "/contact", "/blog/winter-racking-checks"];
const SOURCES: Array<{ source: string; medium: string; campaign: string; referrer_host: string; click_kind: string; weight: number }> = [
  { source: "", medium: "", campaign: "", referrer_host: "www.linkedin.com", click_kind: "", weight: 26 },
  { source: "", medium: "", campaign: "", referrer_host: "www.google.com", click_kind: "", weight: 24 },
  { source: "", medium: "", campaign: "", referrer_host: "", click_kind: "", weight: 18 },
  { source: "linkedin", medium: "social", campaign: "bay-of-the-week", referrer_host: "", click_kind: "", weight: 9 },
  { source: "google", medium: "cpc", campaign: "spring-open-day", referrer_host: "www.google.com", click_kind: "gclid", weight: 6 },
  { source: "", medium: "", campaign: "", referrer_host: "harbourmasters.example", click_kind: "", weight: 4 },
];

/**
 * Run once every part has seeded: credit goes stale when a later part changes what it reads. The visits
 * become touches as the visits worker makes them, then every won deal's credit is made again by the
 * credit job's own function, so a worker has nothing left to change.
 */
export async function seedRevenueLast({ db }: Pick<SeedCtx, "db">): Promise<void> {
  await writeVisitTouches(db);
  await creditAllDue(db);
  while ((await runCreditDue(db)).left);
}

export async function seedRevenue(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent, now } = ctx;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const since = new Date(today.getTime() - 121 * DAY);
  const heard = new Date(today.getTime() - DAY + 17 * 3_600_000);
  await db
    .insert(trackedSites)
    .values({ id: SITE, name: "Larkmoor website", hosts: HOSTS, cookieDomain: COOKIE_DOMAIN, mode: "remember", createdBy: tamsin.id, createdAt: since, updatedAt: since, lastHeardAt: heard, lastHeardHost: HOSTS[1] })
    .onConflictDoNothing();
  await db.execute(sql`UPDATE revenue_settings SET privacy_url = 'https://larkmoor-supply.example/privacy' WHERE privacy_url IS NULL`);
  const names = new Set((await listCampaignNames(db)).map((n) => n.slug));
  for (const label of ["Bay of the week", "November newsletter", "Spring open day"]) {
    const slug = label.toLowerCase().replace(/ /g, "-");
    if (!names.has(slug)) await addCampaignName(db, tamsin, { label, slug });
  }

  // About 140 visits a weekday.
  const [counted] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_page_days WHERE site_id = ${SITE}`);
  if (!counted!.n) {
    const pages: Array<Record<string, unknown>> = [];
    const sources: Array<Record<string, unknown>> = [];
    const answers: Array<Record<string, unknown>> = [];
    for (let back = 120; back >= 1; back--) {
      const d = new Date(today.getTime() - back * DAY);
      const day = dayOf(d);
      const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
      const spike = back === NEWSLETTER_DAYS_BACK ? 2.4 : 1;
      const visits = Math.round(((weekend ? 45 : 140) + pick(`v:${day}`, 30)) * spike);
      const total = SOURCES.reduce((n, s) => n + s.weight, 0);
      for (const s of SOURCES) {
        const arrivals = Math.max(0, Math.round((visits * s.weight) / total) + pick(`s:${day}:${s.referrer_host}${s.campaign}`, 4) - 2);
        if (arrivals) sources.push({ site_id: SITE, day, source: s.source, medium: s.medium, campaign: s.campaign, referrer_host: s.referrer_host, click_kind: s.click_kind, views: arrivals * 2, arrivals });
      }
      for (const [i, path] of PATHS.entries()) {
        const share = [30, 22, 12, 9, day >= dayOf(new Date(today.getTime() - 30 * DAY)) ? 14 : 2, 5, 4, 4][i]!;
        const arrivals = Math.round((visits * share) / 100);
        pages.push({ site_id: SITE, day, host: HOSTS[1], path, views: arrivals * 2 + pick(`p:${day}:${path}`, 6), arrivals });
      }
      for (const region of ["eu", "uk", "elsewhere"]) {
        const asked = Math.round(visits * (region === "elsewhere" ? 0.25 : 0.08));
        const yes = Math.round(asked * 0.64);
        answers.push({ site_id: SITE, day, region, yes, no: asked - yes });
      }
    }
    await db.execute(sql`INSERT INTO site_page_days (site_id, day, host, path, views, arrivals)
      SELECT site_id, day, host, path, views, arrivals FROM json_to_recordset(${JSON.stringify(pages)}::json) AS x(site_id text, day date, host text, path text, views int, arrivals int) ON CONFLICT DO NOTHING`);
    await db.execute(sql`INSERT INTO site_source_days (site_id, day, source, medium, campaign, referrer_host, click_kind, views, arrivals)
      SELECT site_id, day, source, medium, campaign, referrer_host, click_kind, views, arrivals
      FROM json_to_recordset(${JSON.stringify(sources)}::json) AS x(site_id text, day date, source text, medium text, campaign text, referrer_host text, click_kind text, views int, arrivals int) ON CONFLICT DO NOTHING`);
    await db.execute(sql`INSERT INTO site_answers_days (site_id, day, region, yes, no)
      SELECT site_id, day, region, yes, no FROM json_to_recordset(${JSON.stringify(answers)}::json) AS x(site_id text, day date, region text, yes int, no int) ON CONFLICT DO NOTHING`);
  }

  // The first 40 contacts by address get a Fennec id when they have none.
  const danaSince = new Date(today.getTime() - 75 * DAY + 10 * 3_600_000);
  let [dana] = await db.select().from(contacts).where(eq(contacts.normalizedEmail, "dana.whitfield@harbour-supplies.example")).limit(1);
  if (!dana) {
    const made = await createContact(db, tamsin, { email: "dana.whitfield@harbour-supplies.example", firstName: "Dana", lastName: "Whitfield", company: "Harbour Supplies", subscribe: { topicId: ctx.topics.newsletter, basis: "customer" } }, "screen");
    if ("error" in made) throw new Error(`seed: Dana Whitfield: ${made.error}`);
    await db.update(contacts).set({ fennecContactId: "fen_dana_whitfield", createdAt: danaSince, updatedAt: danaSince }).where(eq(contacts.id, made.id));
    // Append-only for the app's login: the preview's owner-only date fixes date it as she joined.
    await db.execute(sql`UPDATE audit_events SET at = ${danaSince.toISOString()} WHERE action = 'contact.created' AND target_id = ${made.id}`);
    [dana] = await db.select().from(contacts).where(eq(contacts.id, made.id)).limit(1);
  }
  dana = dana!;
  const known = await db.execute<{ id: string; fennec_contact_id: string | null }>(sql`SELECT id, fennec_contact_id FROM contacts WHERE id <> ${dana.id} ORDER BY normalized_email LIMIT 40`);
  for (const [i, c] of known.entries()) if (!c.fennec_contact_id) await db.execute(sql`UPDATE contacts SET fennec_contact_id = ${`fen_demo_${String(i).padStart(2, "0")}`} WHERE id = ${c.id} AND fennec_contact_id IS NULL`);
  const people = [dana.id, ...known.map((c) => c.id)];

  // Inside the other seeds' dates: each touch falls while the page, the post or the newsletter it names
  // was out.
  const at = (daysBack: number, hour: number) => new Date(today.getTime() - daysBack * DAY + hour * 3_600_000);
  const [newsletter] = await db.select({ id: campaigns.id, startedAt: campaigns.startedAt }).from(campaigns).where(eq(campaigns.name, "November newsletter")).limit(1);
  const clickAt = newsletter?.startedAt ? new Date(newsletter.startedAt.getTime() + 4 * 3_600_000 + 12 * 60_000) : at(NEWSLETTER_DAYS_BACK, 14);
  const pageAt = new Date(clickAt.getTime() + 48 * 60_000);
  const signupAt = new Date(pageAt.getTime() + 6 * 60_000);

  const [browsers] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_visitors`);
  if (!browsers!.n) {
    for (let i = 0; i < 300; i++) {
      const contact = i < people.length ? people[i]! : null;
      const region = ["elsewhere", "elsewhere", "uk", "eu"][pick(`r:${i}`, 4)]!;
      // The one she opened the open day page in, joined by her RSVP.
      const seen = i === 0 ? pageAt : new Date(today.getTime() - (1 + pick(`seen:${i}`, 100)) * DAY + pick(`h:${i}`, 10) * 3_600_000);
      const joined = i === 0 ? signupAt : seen;
      await db.execute(sql`INSERT INTO site_visitors (id, cookie_domain, first_seen_at, last_seen_at, said_yes_at, yes_region, yes_words, contact_id, joined_at, joined_how)
        VALUES (${visitorId(i)}, ${COOKIE_DOMAIN}, ${seen.toISOString()}, ${seen.toISOString()}, ${seen.toISOString()}, ${region}, 'default-1', ${contact}, ${contact ? joined.toISOString() : null}, ${contact ? (i % 2 ? "email" : "signup") : null})
        ON CONFLICT DO NOTHING`);
      const s = i === 0 ? SOURCES[2]! : SOURCES[pick(`src:${i}`, SOURCES.length)]!;
      const path = i === 0 ? "/open-day" : PATHS[pick(`path:${i}`, PATHS.length)];
      await db.execute(sql`INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, referrer_host, source, medium, campaign, click_kind, pages, contact_id)
        VALUES (${visitorId(i)}, ${SITE}, ${seen.toISOString()}, ${new Date(seen.getTime() + 600_000).toISOString()}, ${new Date(seen.getTime() + 2_400_000).toISOString()}, ${HOSTS[1]}, ${path}, ${s.referrer_host}, ${s.source}, ${s.medium}, ${s.campaign}, ${s.click_kind}, ${1 + pick(`pages:${i}`, 5)}, ${contact})`);
      if (contact && contact !== dana.id) {
        await recordTouch(db, { contactId: contact, at: seen, kind: "visit", source: s.source, medium: s.medium, campaign: s.campaign, referrerHost: s.referrer_host, clickKind: s.click_kind, origin: `demo:visit:${i}` });
      }
    }
  }

  // Each touch is written as its own worker writes it; the RSVP goes through the form's own path,
  // confirmed by her link.
  const danaVisits = [
    // Hours in UTC, in Harbour Supplies' working day (New York).
    { at: at(14, 14), kind: "visit" as const, source: "google", medium: "cpc", campaign: "spring-open-day", clickKind: "gclid", referrerHost: "www.google.com" },
    { at: at(8, 17), kind: "visit" as const, source: "linkedin", medium: "social", campaign: "bay-of-the-week", referrerHost: "www.linkedin.com" },
    { at: pageAt, kind: "visit" as const, referrerHost: "", campaign: "", detail: { path: "/open-day" } },
  ];
  for (const [i, t] of danaVisits.entries()) await recordTouch(db, { contactId: dana.id, origin: `demo:dana:${i}`, ...t });
  if (newsletter?.startedAt) {
    const went = new Date(newsletter.startedAt.getTime() + 9 * 60_000);
    const arrived = new Date(went.getTime() + 60_000);
    await db.execute(sql`INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, attempts, allowance_taken, provider_message_id, queued_at, first_attempt_at, sent_at, delivered_at, report_at, updated_at)
      VALUES (${newsletter.id}, ${dana.id}, ${dana.email}, 'delivered', 1, true, ${`seed-${dana.id}`}, ${newsletter.startedAt.toISOString()}, ${went.toISOString()}, ${went.toISOString()}, ${arrived.toISOString()}, ${arrived.toISOString()}, ${arrived.toISOString()})
      ON CONFLICT DO NOTHING`);
    const [link] = await db.execute<{ id: string }>(sql`SELECT id FROM campaign_links WHERE campaign_id = ${newsletter.id} AND untracked IS NULL ORDER BY (words ILIKE '%open day%') DESC, position LIMIT 1`);
    const [mine] = await db.execute<{ clicks: number }>(sql`SELECT clicks FROM campaign_recipients WHERE campaign_id = ${newsletter.id} AND contact_id = ${dana.id}`);
    if (link && !mine?.clicks) {
      await recordOpen(db, { campaignId: newsletter.id, contactId: dana.id, at: new Date(clickAt.getTime() - 90_000), userAgent: BROWSER });
      await recordClick(db, { linkId: link.id, contactId: dana.id, at: clickAt, userAgent: BROWSER });
    }
    await refreshCounts(db, newsletter.id);
  }
  const [rsvp] = await db.select().from(forms).where(eq(forms.name, "Open day RSVP")).limit(1);
  const [openDay] = await db.select({ id: pages.id }).from(pages).where(eq(pages.slug, "spring-open-day")).limit(1);
  if (rsvp && openDay) {
    const mineOf = async () => (await db.select().from(formSignups).where(and(eq(formSignups.formId, rsvp.id), eq(formSignups.contactId, dana!.id))).limit(1))[0];
    if (!(await mineOf())) {
      const values = new FormData();
      values.set("email", dana.email);
      values.set("first_name", "Dana");
      values.set("company", "Harbour Supplies");
      values.set("consent", "yes");
      values.set("page", openDay.id);
      values.set("started", startStamp(rsvp.id, signupAt.getTime() - 50_000));
      const answer = await submitSignup(db, rsvp, { values, ip: "198.51.100.200", userAgent: BROWSER, page: "page" }, signupAt);
      if (answer.kind !== "done") throw new Error(`seed: Dana's RSVP: ${answer.kind}`);
      const s = await mineOf();
      if (s?.expiresAt && s.state === "pending") await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()), new Date(signupAt.getTime() + 11 * 60_000));
      // Her confirmation email went that afternoon: it is not sent again now.
      if (s) await db.execute(sql`DELETE FROM job_outbox WHERE kind = 'forms.confirm_mail' AND payload->>'signupId' = ${s.id}`);
    }
  }
  // As the click worker would make it, before credit is made.
  await writeClickTouches(db);

  const [deals] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM fennec_deals`);
  if (!deals!.n) {
    const quarterStart = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3, 1));
    const sinceQuarter = Math.max(1, Math.floor((today.getTime() - quarterStart.getTime()) / DAY));
    const rows: Array<Record<string, unknown>> = [];
    rows.push({ id: "deal_demo_harbour", title: "Harbour Supplies, 40 bays", company_id: "co_harbour", company_name: "Harbour Supplies", status: "won", value_minor: 2_400_000, currency: "USD", opened_at: new Date(Math.max(signupAt.getTime() + DAY, at(Math.min(4, sinceQuarter - 1), 15).getTime())).toISOString(), won_at: at(Math.min(2, sinceQuarter - 1), 16).toISOString(), contact_fennec_ids: [dana.fennecContactId ?? "fen_dana_whitfield"] });
    const companies = ["Quay Freight", "Northgate Tools", "Ashby Joinery", "Pell & Daughters", "Tarn Valley Farm Supply", "Corbin Fabrication", "Westmere Hardware", "Fallow Street Bakery", "Riverton Auto", "Okafor Logistics", "Brightwater Marine", "Stannard Print", "Halden Garden Centre", "Mercer Labs", "Kestrel Cycles", "Dunmore Electrical", "Ivel Brewing", "Copperfield Home", "Lyle & Brand", "Saltmarsh Studios", "Rowan Packaging", "Greaves Catering"];
    for (const [i, company] of companies.entries()) {
      const won = i < 13;
      const opened = at(sinceQuarter + 20 + pick(`o:${i}`, 60), 10);
      const wonAt = at(1 + pick(`w:${i}`, Math.max(1, sinceQuarter - 1)), 14);
      rows.push({
        id: `deal_demo_${String(i).padStart(2, "0")}`,
        title: `${company}${i % 3 ? "" : ", fit-out"}`,
        company_id: `co_demo_${i}`,
        company_name: company,
        status: won ? "won" : i < 18 ? "open" : "lost",
        value_minor: won && (i === 4 || i === 9) ? null : (6 + pick(`val:${i}`, 30)) * 100_000,
        currency: i === 7 ? "EUR" : "USD",
        opened_at: (won ? opened : at(1 + pick(`op:${i}`, Math.max(1, sinceQuarter - 1)), 9)).toISOString(),
        won_at: won ? wonAt.toISOString() : null,
        // One person per deal, never two deals' companies on one person.
        contact_fennec_ids: i < 8 ? [`fen_demo_${String(i * 4).padStart(2, "0")}`] : i < 13 ? [`fen_demo_lead_${i}`] : [`fen_demo_${String(i + 18).padStart(2, "0")}`],
      });
    }
    await db.execute(sql`INSERT INTO fennec_deals (id, title, company_id, company_name, status, value_minor, currency, opened_at, won_at, contact_fennec_ids, url, fennec_updated_at)
      SELECT id, title, company_id, company_name, status, value_minor, currency, opened_at, won_at, ARRAY(SELECT json_array_elements_text(contact_fennec_ids)), ${FENNEC} || '/deals/' || id, now()
      FROM json_to_recordset(${JSON.stringify(rows)}::json) AS x(id text, title text, company_id text, company_name text, status text, value_minor bigint, currency text, opened_at timestamptz, won_at timestamptz, contact_fennec_ids json)
      ON CONFLICT DO NOTHING`);
    // A deal names the company its person works for: the person's record says so too.
    await db.execute(sql`UPDATE contacts c SET company = d.company_name FROM fennec_deals d
      WHERE d.id LIKE 'deal_demo_%' AND c.fennec_contact_id = ANY(d.contact_fennec_ids) AND c.company IS DISTINCT FROM d.company_name`);
    await db.execute(sql`INSERT INTO fennec_deals_state (id, read_at, full_read_at, default_currency, time_zone, deals, won)
      VALUES (1, now(), now(), 'USD', 'America/New_York', (SELECT count(*) FROM fennec_deals), (SELECT count(*) FROM fennec_deals WHERE status = 'won'))
      ON CONFLICT (id) DO UPDATE SET read_at = now(), default_currency = 'USD', time_zone = 'America/New_York'`);
  }

  await db.execute(sql`INSERT INTO channels (id, name, position) VALUES ('chn_demo_events', 'Events', 9) ON CONFLICT DO NOTHING`);
  const y = today.getUTCFullYear();
  await db.execute(sql`INSERT INTO marketing_costs (id, from_day, to_day, amount_minor, currency, channel_id, campaign_slug, note, created_by) VALUES
    ('cst_demo_social_nov', ${`${y}-11-01`}, ${`${y}-11-30`}, 60000, 'USD', 'chn_social', 'bay-of-the-week', 'Boosted Bay of the week posts', ${tamsin.id}),
    ('cst_demo_events_dec', ${`${y}-12-01`}, ${`${y}-12-31`}, 120000, 'USD', 'chn_demo_events', 'spring-open-day', 'Spring open day stand', ${tamsin.id}),
    ('cst_demo_search_q4', ${`${y}-10-01`}, ${`${y}-12-31`}, 36000, 'USD', 'chn_paid_search', NULL, NULL, ${tamsin.id})
    ON CONFLICT DO NOTHING`);

  // Made now rather than by the worker.
  await creditAllDue(db);
  while ((await runCreditDue(db)).left);

  // Written as a tool's raise waits: the agent is a member, and changing a site is a manager's, so its own
  // call would be refused before it could wait.
  const [site] = await db.select().from(trackedSites).where(eq(trackedSites.id, SITE)).limit(1);
  if (site && !site.askedAt && !site.hosts.includes("shop.larkmoor-supply.example")) {
    await db
      .update(trackedSites)
      .set({ askedHosts: ["shop.larkmoor-supply.example"], askedBy: agent.id, askedAt: now, askNote: "Add shop.larkmoor-supply.example to the Larkmoor website: the shop opens in January." })
      .where(eq(trackedSites.id, SITE));
  }
}
