import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { changeSubscriptions } from "@/lib/audience/consent";
import { createTopic, listTopics } from "@/lib/audience/topics";
import { getCampaign, listCampaigns, updateCampaign, type CampaignRow } from "@/lib/campaigns/campaigns";
import { refreshCounts } from "@/lib/campaigns/counts";
import { fanoutPage } from "@/lib/campaigns/fanout";
import { freezeOf } from "@/lib/campaigns/release";
import { writeAudit } from "@/lib/audit/write";
import { campaignLinks, campaignRecipients, campaigns, contacts, testimonials } from "@/lib/db/schema";
import { createReviewCampaign, monthOf } from "@/lib/feedback/campaign";
import { addReviewSite, listReviewSites } from "@/lib/feedback/reviews";
import { addTestimonial, saveTestimonial, updateTestimonial, withdrawTestimonialByToken } from "@/lib/feedback/testimonials";
import { agreementToken, testimonialToken } from "@/lib/feedback/tokens";
import { listForms } from "@/lib/forms/forms";
import { applyReport } from "@/lib/mail/reports";
import { recordClick, recordOpen } from "@/lib/tracking/record";
import { createPage, getPage, updatePage } from "@/lib/pages/pages";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { publishPage } from "@/lib/pages/publish";
import { pages } from "@/lib/db/schema";
import { localDay, localTime } from "@/lib/journeys/time";
import { type SeedCtx, ZONE } from "./ctx";
import { pickKey, stablePick, storyContacts } from "./story-people";

/**
 * Made by name, so a second run changes nothing. It may rely on release 1's data and on the areas seeded
 * before it (`./areas.ts`). Everything goes through the area's own functions at the moment it would have
 * happened (each takes a `now`); nothing is sent.
 */

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** On Columbus's clock, the company's. */
const daysAgoAt = (now: Date, days: number, time: string): Date => localTime(localDay(new Date(now.getTime() - days * DAY), ZONE), time, ZONE);
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
/** The same every run. */
const pick = (seed: string, n: number) => createHash("sha256").update(seed).digest().readUInt32BE(0) % n;
const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`${what}: ${(v as { error: string }).error}`);
  return v as T;
};

export async function seedFeedback(ctx: SeedCtx): Promise<void> {
  const topicId = await customerTopic(ctx);
  const sites = await reviewSiteRows(ctx);
  await reviewRequest(ctx, topicId, sites);
  await moreTestimonials(ctx);
  await narrowAislePage(ctx);
  await dateArea(ctx);
}

async function customerTopic({ db, tamsin }: SeedCtx): Promise<string> {
  const found = (await listTopics(db)).find((t) => t.name === "Customer feedback");
  if (found) return found.id;
  const made = ok(await createTopic(db, tamsin, { name: "Customer feedback", description: "Surveys and review requests to customers", rule: "customers" }), "Customer feedback");
  const rows = (await db.execute(sql`
    SELECT c.id FROM contacts c
    WHERE c.attributes->>'plan' IN ('Trade', 'Contract') AND c.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL)
    ORDER BY (c.first_name, c.last_name) IN (('Nina', 'Hale'), ('Hana', 'Sato'), ('Grace', 'Oduya'), ('Priya', 'Nand'), ('Theo', 'Marsh')) DESC, md5(lower(c.email))
    LIMIT 120`)) as unknown as Array<{ id: string }>;
  ok(await changeSubscriptions(db, tamsin, { via: "screen", contactIds: rows.map((r) => r.id), topicId: made.id, to: "subscribed", basis: "customer", note: "Existing customers; told at order and may opt out" }), "customers");
  return made.id;
}

async function reviewSiteRows({ db, tamsin }: SeedCtx) {
  const have = await listReviewSites(db);
  const site = async (kind: "google" | "trustpilot" | "own_page", url?: string) => have.find((s) => s.kind === kind) ?? ok(await addReviewSite(db, tamsin, { kind, ...(url ? { url } : {}) }), kind);
  return { google: await site("google", "https://g.page/r/larkmoor-supply-demo/review"), trustpilot: await site("trustpilot", "https://www.trustpilot.com/evaluate/larkmoor-supply.example"), own: await site("own_page") };
}

/**
 * As release 1's seed sends its newsletter; the readers at `bounce` (by place) soft-bounced. Nothing is
 * sent.
 */
async function sentAsThen(ctx: SeedCtx, draft: CampaignRow, started: Date, bounce: readonly number[]): Promise<CampaignRow> {
  const { db, tamsin } = ctx;
  const frozen = ok(await freezeOf(db, draft, started), draft.name);
  const links = frozen.tracking?.links ?? [];
  if (links.length) await db.insert(campaignLinks).values(links.map((l) => ({ id: l.id, campaignId: draft.id, position: l.position, blockId: l.blockId, kind: l.kind, destination: l.href, words: l.words, untracked: l.untracked })));
  await db.update(campaigns).set({ state: "paused", pauseReason: "person", stage: "send", frozen, startedAt: started, watchFrom: started, releasedBy: tamsin.id, updatedAt: started }).where(eq(campaigns.id, draft.id));
  while (!(await fanoutPage(db, draft.id)));
  await db.execute(sql`
    UPDATE campaign_recipients SET state = 'sent', attempts = 1, allowance_taken = true, provider_message_id = 'seed-' || campaign_id || '-' || contact_id,
      first_attempt_at = ${started.toISOString()}::timestamptz + (abs(hashtext(lower(email))) % 900) * interval '1 second',
      sent_at = ${started.toISOString()}::timestamptz + (abs(hashtext(lower(email))) % 900) * interval '1 second'
    WHERE campaign_id = ${draft.id} AND state = 'queued'`);
  const rows = await db.select({ contactId: campaignRecipients.contactId, email: campaignRecipients.email, sentAt: campaignRecipients.sentAt }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, draft.id), eq(campaignRecipients.state, "sent")));
  // Picked by address among people no story names, never by a run's random ids.
  const story = await storyContacts(db);
  const back = new Set(stablePick(rows, story, `fb-bounce:${draft.name}`).filter((_, i) => bounce.includes(i)).map((r) => r.contactId));
  for (const r of rows) {
    const base = { provider: "resend" as const, deliveryId: `seed_fb_${draft.id}_${r.contactId}`, messageId: `seed-${draft.id}-${r.contactId}`, tags: { app: "growth", email_type: "campaign", campaign_id: draft.id, contact_id: r.contactId }, to: [r.email], at: new Date(r.sentAt!.getTime() + 20_000) };
    await applyReport(db, back.has(r.contactId) ? { ...base, type: "bounced", bounce: "soft", detail: "452 4.2.2 The recipient's inbox is out of storage space" } : { ...base, type: "delivered" });
  }
  const finished = new Date(started.getTime() + 18 * 60_000);
  await db.update(campaigns).set({ state: "sent", finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, draft.id));
  const counts = await refreshCounts(db, draft.id);
  await writeAudit(db, { actor: { type: "user", id: tamsin.id }, action: "campaign.released", targetType: "campaign", targetId: draft.id, meta: { recipients: counts.total - counts.skipped } });
  await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: draft.id, meta: { count: counts.handed } });
  return (await getCampaign(db, draft.id))!;
}

/** In a fixed order of its own. */
async function reached(ctx: SeedCtx, campaignId: string): Promise<Array<{ contactId: string; email: string; first: string | null; last: string | null; company: string | null; sentAt: Date }>> {
  const rows = await ctx.db
    .select({ contactId: campaignRecipients.contactId, sentAt: campaignRecipients.sentAt, first: contacts.firstName, last: contacts.lastName, company: contacts.company, email: contacts.email, campaign: campaigns.name })
    .from(campaignRecipients)
    .innerJoin(contacts, eq(contacts.id, campaignRecipients.contactId))
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.state, "delivered")));
  // Keyed by the campaign's name and each reader's address: the same order on every run and database.
  return rows
    .map((r) => ({ contactId: r.contactId, email: r.email.toLowerCase(), first: r.first, last: r.last, company: r.company, sentAt: r.sentAt!, key: pickKey(r.email, r.campaign) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ key: _key, ...r }) => r);
}

const named = (first: string, last: string) => (r: { first: string | null; last: string | null }) => r.first === first && r.last === last;

const OWN_PAGE_WORDS = [
  { text: "Larkmoor planned our whole mezzanine around a forklift route we had not thought about. It works.", nameAs: "full", featured: true },
  { text: "Same-week delivery on pallet racking, and the fitters left the floor cleaner than they found it.", nameAs: "initial", featured: true },
  { text: "Straight answers on load ratings, in writing, every time we ask.", nameAs: "full", featured: false },
  { text: "The packing stools are the first ones our team has not complained about.", nameAs: "none", featured: false },
] as const;

/** Never to a segment. */
async function reviewRequest(ctx: SeedCtx, topicId: string, sites: { google: { id: string; url: string | null }; trustpilot: { id: string; url: string | null }; own: { id: string } }) {
  const { db, tamsin } = ctx;
  const started = daysAgoAt(ctx.now, 3, "14:00");
  const name = `Review request: ${monthOf(started)}`;
  if ((await listCampaigns(db, { limit: 100 })).rows.some((c) => c.name === name)) return;
  const draft = ok(await createReviewCampaign(db, tamsin, [sites.google.id, sites.trustpilot.id, sites.own.id], { name }, started), name);
  const ready = ok(await updateCampaign(db, tamsin, draft.id, { topicId, audience: "topic" }), name);
  const sent = await sentAsThen(ctx, ready, started, [17]);
  // Not the people whose words have their own story: the order is a hash, so either could otherwise write
  // on the page.
  const people = (await reached(ctx, sent.id)).filter((p) => !named("Nina", "Hale")(p) && !named("Hana", "Sato")(p) && !named("Theo", "Marsh")(p));
  const links = sent.frozen?.tracking?.links ?? [];
  const google = links.find((l) => l.href === sites.google.url);
  const trustpilot = links.find((l) => l.href === sites.trustpilot.url);
  // A reader opens before clicking, and a few more opened it and went no further.
  for (const [i, p] of people.entries()) {
    if (i < 33 || pick(`review-open:${p.email}`, 100) < 25) await recordOpen(db, { campaignId: sent.id, contactId: p.contactId, at: new Date(p.sentAt.getTime() + (1.5 + pick(`review-click:${p.email}`, 40)) * HOUR), userAgent: BROWSER });
  }
  for (const [i, p] of people.slice(0, 29).entries()) {
    const link = i < 21 ? google : trustpilot;
    if (link) await recordClick(db, { linkId: link.id, contactId: p.contactId, at: new Date(p.sentAt.getTime() + (2 + pick(`review-click:${p.email}`, 40)) * HOUR), userAgent: BROWSER });
  }
  for (const [i, words] of OWN_PAGE_WORDS.entries()) {
    const p = people[29 + i]!;
    const at = new Date(p.sentAt.getTime() + (3 + i * 7) * HOUR);
    const done = await saveTestimonial(db, testimonialToken({ contactId: p.contactId, campaignId: sent.id }), { agree: true, text: words.text, name: [p.first, p.last].filter(Boolean).join(" "), nameAs: words.nameAs, detail: p.company ?? "" }, { ip: "203.0.113.41", userAgent: BROWSER }, at);
    if (done !== "done") throw new Error(`own page: ${done}`);
    if (words.featured) {
      const [row] = await db.select().from(testimonials).where(and(eq(testimonials.contactId, p.contactId), eq(testimonials.campaignId, sent.id))).limit(1);
      if (row) ok(await updateTestimonial(db, tamsin, row.id, { featured: true }), "feature");
    }
  }
}

async function moreTestimonials(ctx: SeedCtx) {
  const { db, tamsin } = ctx;
  const person = async (first: string, last: string) => (await db.select().from(contacts).where(and(eq(contacts.firstName, first), eq(contacts.lastName, last))).limit(1))[0];
  const hana = await person("Hana", "Sato");
  if (hana && !(await db.select({ id: testimonials.id }).from(testimonials).where(eq(testimonials.contactId, hana.id)).limit(1)).length) {
    const made = ok(await addTestimonial(db, tamsin, { text: "The samples came the next morning, and the racking quote matched to the dollar.", authorName: "Hana Sato", detail: hana.company ?? "", contactId: hana.id }), "Hana Sato");
    await db.update(testimonials).set({ createdAt: new Date(ctx.now.getTime() - 2 * DAY), updatedAt: new Date(ctx.now.getTime() - 2 * DAY) }).where(eq(testimonials.id, made.id));
  }
  const nina = await person("Nina", "Hale");
  if (nina && !(await db.select({ id: testimonials.id }).from(testimonials).where(eq(testimonials.contactId, nina.id)).limit(1)).length) {
    const asked = new Date(ctx.now.getTime() - 6 * DAY);
    const made = ok(await addTestimonial(db, tamsin, { text: "The racking survey team found two damaged uprights we had missed.", authorName: "Nina Hale", detail: nina.company ?? "", contactId: nina.id }), "Nina Hale");
    await db.update(testimonials).set({ createdAt: asked, updatedAt: asked }).where(eq(testimonials.id, made.id));
    const agreed = await saveTestimonial(db, agreementToken(made.id), { agree: true, text: made.text, name: "Nina Hale", nameAs: "full", detail: nina.company ?? "" }, { ip: "203.0.113.42", userAgent: BROWSER }, new Date(asked.getTime() + DAY));
    if (agreed !== "done") throw new Error(`Nina Hale: ${agreed}`);
    ok(await updateTestimonial(db, tamsin, made.id, { featured: true }), "feature");
  }
  const theo = await person("Theo", "Marsh");
  if (theo && !(await db.select({ id: testimonials.id }).from(testimonials).where(eq(testimonials.contactId, theo.id)).limit(1)).length) {
    const asked = new Date(ctx.now.getTime() - 22 * DAY);
    const made = ok(await addTestimonial(db, tamsin, { text: "Our clinics' stockrooms finally have shelving that fits the boxes we actually get.", authorName: "Theo Marsh", detail: theo.company ?? "", contactId: theo.id }), "Theo Marsh");
    await db.update(testimonials).set({ createdAt: asked, updatedAt: asked }).where(eq(testimonials.id, made.id));
    const token = agreementToken(made.id);
    const agreed = await saveTestimonial(db, token, { agree: true, text: made.text, name: "Theo Marsh", nameAs: "full", detail: theo.company ?? "" }, { ip: "203.0.113.42", userAgent: BROWSER }, new Date(asked.getTime() + DAY));
    if (agreed !== "done") throw new Error(`Theo Marsh: ${agreed}`);
    await withdrawTestimonialByToken(db, token, new Date(ctx.now.getTime() - 7 * DAY));
  }
}

export async function narrowAislePage(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  if ((await db.select({ id: pages.id }).from(pages).where(eq(pages.name, "Narrow-aisle racking")).limit(1)).length) return;
  const agreed = await db.select({ id: testimonials.id, name: testimonials.shownAs, featured: testimonials.featured }).from(testimonials).where(eq(testimonials.state, "agreed"));
  const nina = agreed.find((t) => t.name.startsWith("Nina"));
  const wall = [...(nina ? [nina] : []), ...agreed.filter((t) => t !== nina).sort((a, b) => Number(b.featured) - Number(a.featured))].slice(0, 3).map((t) => t.id);
  const made = ok(await createPage(db, tamsin, { name: "Narrow-aisle racking", slug: "narrow-aisle-racking", starter: "product" }), "Narrow-aisle racking");
  const draft = structuredClone(made.draft);
  const words: Record<string, string[]> = {
    "[What it does, in one line]": ["Racking that fits the aisle you have"],
    "[Who it is for]": ["For stockrooms and trade counters where every centimetre of floor counts."],
    "[The next step]": ["Book a free site check"],
    "[A benefit]": ["Narrower aisles", "Built for your loads", "Fitted in a day"],
    "[What it means]": ["Up to a third more stock on the same floor.", "Every bay rated for what you keep on it.", "No week of boxes in the corridor."],
    "[The first step]": ["We measure your floor and your heaviest loads."],
    "[The second step]": ["You get a drawing and a fixed price within a week."],
    "[The third step]": ["Our team fits it in a day, with the old racking taken away."],
  };
  const used: Record<string, number> = {};
  const fill = (text: string) =>
    text.replace(/\[[^\]]+\]/g, (m) => {
      const list = words[m];
      if (!list) return m;
      const i = used[m] ?? 0;
      used[m] = i + 1;
      return list[Math.min(i, list.length - 1)]!;
    });
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return void node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === "string" && ["text", "label", "heading"].includes(key)) record[key] = fill(value);
      else walk(value);
    }
  };
  walk(draft.blocks);
  for (const b of draft.blocks) if (b.type === "testimonials") b.testimonialIds = wall;
  draft.settings = { ...draft.settings, title: "Narrow-aisle racking", description: "Racking that fits the aisle you have, measured, drawn and fitted in a day." };
  ok(await updatePage(db, tamsin, made.id, { document: draft }), "Narrow-aisle racking draft");
  const out = await publishPage(db, tamsin, made.id, { via: "screen", fingerprint: pageFingerprint((await getPage(db, made.id))!) });
  if ("error" in out) throw new Error(`seed: Narrow-aisle racking: ${out.error}`);
  // Two hours after the last of its wall's testimonials was agreed, and visited since, so the first live
  // page on Pages has views to show.
  const [agreedAt] = (await db.execute(sql`SELECT max(agreed_at) AS at FROM testimonials WHERE id IN ${wall.length ? wall : [""]}`)) as unknown as Array<{ at: string | null }>;
  const liveAt = new Date(Math.min(new Date(agreedAt?.at ?? ctx.now.getTime() - 2 * DAY).getTime() + 2 * 3_600_000, ctx.now.getTime() - 3_600_000));
  const at = liveAt.toISOString();
  await db.execute(sql`UPDATE page_versions SET made_at = ${at}, published_at = CASE WHEN published_at IS NULL THEN NULL ELSE ${at}::timestamptz END WHERE page_id = ${made.id}`);
  await db.execute(sql`UPDATE pages SET created_at = ${at}, published_at = ${at}, draft_updated_at = ${at}, updated_at = ${at} WHERE id = ${made.id}`);
  await db.execute(sql`UPDATE audit_events SET at = ${at} WHERE target_id = ${made.id} AND action IN ('page.created', 'page.updated', 'page.published')`);
  const firstDay = Date.UTC(liveAt.getUTCFullYear(), liveAt.getUTCMonth(), liveAt.getUTCDate());
  for (let day = firstDay, n = 0; day <= ctx.now.getTime(); day += DAY, n++) {
    for (const [source, views] of [["direct", 18 + pick(`narrow-aisle:direct:${n}`, 15)], ["linkedin.com", 4 + pick(`narrow-aisle:linkedin:${n}`, 7)]] as const) {
      await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${made.id}, ${new Date(day).toISOString().slice(0, 10)}, ${source}, ${views}) ON CONFLICT (page_id, day, source) DO NOTHING`);
    }
  }
}

async function dateArea({ db, now }: SeedCtx) {
  const thisRun = sql`now() - interval '1 hour'`;
  const daysAgo = (n: number) => new Date(now.getTime() - n * DAY).toISOString();
  // The customers were put on the topic when it was made, before the first survey went.
  await db.execute(sql`UPDATE topics SET created_at = ${daysAgo(70)}, updated_at = ${daysAgo(70)} WHERE name = 'Customer feedback' AND created_at > ${thisRun}`);
  // Only the database's owner may change the consent record. Where the seed runs as the app's own login,
  // those entries stay as they were written, and the preview's owner step dates them the same.
  const [may] = (await db.execute(sql`SELECT has_table_privilege('consent_events', 'UPDATE') AS ok`)) as unknown as Array<{ ok: boolean }>;
  if (may?.ok) {
    await db.execute(sql`
      UPDATE consent_events e SET at = ${daysAgo(70)}::timestamptz + interval '2 minutes'
      FROM topics t WHERE t.id = e.topic_id AND t.name = 'Customer feedback' AND e.at > ${thisRun} AND e.source <> 'form'`);
    await db.execute(sql`
      UPDATE subscriptions s SET since = e.at FROM consent_events e, topics t
      WHERE e.id = s.event_id AND t.id = s.topic_id AND t.name = 'Customer feedback' AND s.since > ${thisRun}`);
  }
  await db.execute(sql`
    UPDATE audit_events a SET at = t.created_at + interval '2 minutes' FROM topics t
    WHERE t.name = 'Customer feedback' AND a.at > ${thisRun} AND a.target_id = t.id`);
  await db.execute(sql`UPDATE review_sites SET created_at = ${daysAgo(66)}::timestamptz + (CASE kind WHEN 'own_page' THEN interval '20 minutes' WHEN 'trustpilot' THEN interval '10 minutes' ELSE interval '0' END), updated_at = ${daysAgo(66)} WHERE created_at > ${thisRun}`);
  await db.execute(sql`UPDATE testimonials SET created_at = agreed_at, updated_at = coalesce(withdrawn_at, agreed_at) WHERE agreed_at IS NOT NULL AND created_at > ${thisRun} AND source <> 'added'`);
  await db.execute(sql`UPDATE testimonials SET updated_at = coalesce(withdrawn_at, agreed_at, created_at) WHERE updated_at > ${thisRun}`);
  const entry = (actions: string[], to: ReturnType<typeof sql>, from: ReturnType<typeof sql>, where: ReturnType<typeof sql>) =>
    db.execute(sql`UPDATE audit_events a SET at = ${to} FROM ${from} WHERE a.action IN ${actions} AND a.at > ${thisRun} AND ${where}`);
  await entry(["review_site.added"], sql`x.created_at`, sql`review_sites x`, sql`x.id = a.target_id`);
  await entry(["testimonial.added"], sql`x.created_at`, sql`testimonials x`, sql`x.id = a.target_id`);
  await entry(["testimonial.agreed"], sql`x.agreed_at`, sql`testimonials x`, sql`x.id = a.target_id AND x.agreed_at IS NOT NULL`);
  await entry(["testimonial.withdrawn"], sql`x.withdrawn_at`, sql`testimonials x`, sql`x.id = a.target_id AND x.withdrawn_at IS NOT NULL`);
  await entry(["testimonial.featured"], sql`x.agreed_at + interval '1 day'`, sql`testimonials x`, sql`x.id = a.target_id AND x.agreed_at IS NOT NULL`);
}

/** After the destinations are made. */
export async function seedFeedbackLate(ctx: SeedCtx): Promise<void> {
  await seedCaptureSettings(ctx);
  await moreReviewSites(ctx);
}

/** By kind and once. */
async function moreReviewSites(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const have = await listReviewSites(db);
  if (!have.some((s) => s.kind === "g2")) ok(await addReviewSite(db, tamsin, { kind: "g2", url: "https://www.g2.com/products/larkmoor-stock/reviews" }), "G2");
  if (!have.some((s) => s.kind === "other")) ok(await addReviewSite(db, tamsin, { kind: "other", name: "Racking Directory", url: "https://reviews.racking-directory.example/larkmoor-supply", buttonLabel: "Review us on Racking Directory" }), "the trade directory");
}

async function seedCaptureSettings(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const { destinations } = await import("@/lib/db/schema");
  const { updateForm } = await import("@/lib/forms/forms");
  const named = async (name: string) => (await db.select({ id: destinations.id }).from(destinations).where(eq(destinations.name, name)).limit(1))[0]?.id ?? null;
  const marketing = await named("#marketing");
  const newsletter = (await listForms(db)).find((f) => f.name === "Newsletter sign-up");
  // Once: a form that asks the warehouse size already has these questions.
  if (newsletter && !JSON.stringify(newsletter.fields ?? []).includes("Warehouse size")) {
    ok(
      await updateForm(
        db,
        tamsin,
        newsletter.id,
        {
          fields: [
            { field: "first_name", label: "First name" },
            { field: "company", label: "Company", ask: "unknown" },
            { field: "attribute", key: "Warehouse size", label: "Warehouse size", ask: "unknown" },
          ],
          newAtOnce: 2,
          addressFields: [{ param: "ref", field: "Source" }],
          ...(marketing ? { signupDestinationIds: [marketing] } : {}),
        },
        { via: "screen" },
      ),
      "the newsletter form's questions",
    );
  }
}
