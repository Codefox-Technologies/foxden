import { createHash } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { changeMatching } from "@/lib/audience/bulk";
import { failImport, importLists, listImports, runImportPage } from "@/lib/audience/imports";
import { readUploads } from "@/lib/audience/lists";
import { freezeSegment, listSegments } from "@/lib/audience/segments";
import { imports } from "@/lib/db/schema";
import { scoringRows } from "@/lib/scoring/rules";
import { createJobWorker } from "@codefox/shared/jobs/worker.ts";
import type { Db, DbOrTx } from "@/lib/db/client";
import { dispatchJob } from "@/lib/jobs/handlers";
import { registerAllHandlers } from "@/lib/jobs/register";
import { jobOutboxQueue } from "@/lib/jobs/service";
import { backfillSiteActivity } from "@/lib/scoring/activity/record";
import { scoringPass } from "@/lib/scoring/engine";
import { liveModel } from "@/lib/scoring/live";
import type { ScoreModel } from "@/lib/scoring/model";
import { addScorePoints, stopScoring } from "@/lib/scoring/people";
import { publishScoreRules, updateScoreRules } from "@/lib/scoring/rules";
import { recordTouch } from "@/lib/revenue/touches";
import { STARTERS } from "@/lib/scoring/starters";
import type { SeedCtx } from "./ctx";

/**
 * Run after revenue, the blog, feedback and journeys, and before the late pass, so journeys' late part
 * reads its thresholds. Everything goes through scoring's own functions, its past scored as the worker
 * would (its own job kinds only). Idempotent: once score rules exist nothing is added.
 */

const DAY = 86_400_000;
/** By her address: revenue's part makes her through `createContact`, which gives her an id of its own. */
const DANA_EMAIL = "dana.whitfield@harbour-supplies.example";
const danaId = async (db: DbOrTx): Promise<string | null> => (await db.execute<{ id: string }>(sql`SELECT id FROM contacts WHERE normalized_email = ${DANA_EMAIL} LIMIT 1`))[0]?.id ?? null;
const COLD = "sgp_larkmoorcoldstor";
const PRICES = "/racking/prices";
const SCORING_JOBS = ["scoring.backfill", "scoring.rescore"] as const;

/** A stable number in [0, n) from a key, so a run twice gives the same demo. */
const pick = (key: string, n: number) => parseInt(createHash("sha256").update(`scoring:${key}`).digest("hex").slice(0, 8), 16) % n;

const ok = <T extends object>(v: T | { error: string }, what: string): T => {
  if ("error" in v) throw new Error(`The scoring demo could not ${what}: ${v.error}`);
  return v as T;
};

let registered = false;
const worker = createJobWorker<DbOrTx>({ outbox: jobOutboxQueue, dispatch: dispatchJob });

/** As the worker would: scoring's own kinds only. */
async function scorePast(db: Db): Promise<void> {
  if (!registered) {
    registerAllHandlers();
    registered = true;
  }
  for (let i = 0; i < 2_000; i++) {
    const jobs = await jobOutboxQueue.leaseJobs(db, "demo-seed", 10, undefined, SCORING_JOBS);
    if (jobs.length === 0) return;
    await worker.processBatch(db, jobs);
  }
}

async function publish(ctx: SeedCtx, model: ScoreModel | (typeof STARTERS)[number]["model"]): Promise<void> {
  const draft = ok(await updateScoreRules(ctx.db, ctx.tamsin, { model }), "draft its rules");
  ok(await publishScoreRules(ctx.db, ctx.tamsin, { revision: draft.revision, rescore_days: 90 }, "screen"), "publish its rules");
  await scorePast(ctx.db);
}

async function pricePages(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  // Keyed by each person's address, never a run's random ids.
  const joined = await db.execute<{ visitor: string; contact: string; site: string; host: string; who: string }>(sql`
    SELECT DISTINCT ON (v.id) v.id AS visitor, v.contact_id AS contact, s.site_id AS site, s.landing_host AS host, c.normalized_email AS who
    FROM site_visitors v JOIN site_visits s ON s.visitor_id = v.id JOIN contacts c ON c.id = v.contact_id
    WHERE v.contact_id IS NOT NULL ORDER BY v.id, s.started_at`);
  const dana = await danaId(db);
  for (const b of joined) {
    const days = b.contact === dana ? [13, 9, 6, 4, 2] : pick(`views:${b.who}`, 2) ? [] : [3 + pick(`a:${b.who}`, 40), ...(pick(`b:${b.who}`, 3) ? [] : [1 + pick(`c:${b.who}`, 10)])];
    // Once only: a browser that already has a price page visit keeps what it has.
    const [had] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_visits WHERE visitor_id = ${b.visitor} AND landing_path = ${PRICES}`);
    if (!had!.n) {
      for (const back of days) {
        const at = new Date(now.getTime() - back * DAY - (9 + pick(`h:${b.who}:${back}`, 8)) * 3_600_000);
        await db.execute(sql`INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, pages, paths, contact_id)
          VALUES (${b.visitor}, ${b.site}, ${at.toISOString()}, ${new Date(at.getTime() + 300_000).toISOString()}, ${new Date(at.getTime() + 2_100_000).toISOString()}, ${b.host}, ${PRICES}, 2, ARRAY[${PRICES}, '/racking']::text[], ${b.contact})`);
      }
    }
    // Every remembered page of theirs, as activity that starts nothing.
    await backfillSiteActivity(db, b.visitor, b.contact);
  }
}

/**
 * Every seed that adds someone adds them today, so the first people Contacts shows need a history: a
 * browser joined to each, with its touches and activity. Run last of all, once every seed and the dates
 * have settled; a second run finds them joined and adds nothing.
 */
export async function seedNewestPeople({ db, now }: Pick<SeedCtx, "db" | "now">): Promise<string[]> {
  const [site] = await db.execute<{ id: string; host: string }>(sql`SELECT id, hosts[cardinality(hosts)] AS host FROM tracked_sites WHERE archived_at IS NULL ORDER BY created_at LIMIT 1`);
  if (!site) return [];
  const newest = await db.execute<{ id: string; created_at: Date }>(sql`
    SELECT c.id, c.created_at FROM contacts c WHERE c.archived_at IS NULL ORDER BY c.created_at DESC, md5(c.normalized_email) LIMIT 6`);
  const story = [
    { back: 12 * DAY, path: "/racking", paths: ["/racking", "/racking/heavy-duty"], source: "", medium: "", campaign: "", referrer: "www.google.com" },
    { back: 5 * DAY, path: PRICES, paths: [PRICES, "/racking"], source: "linkedin", medium: "social", campaign: "bay-of-the-week", referrer: "" },
    { back: 2 * 3_600_000, path: "/contact", paths: ["/contact"], source: "", medium: "", campaign: "", referrer: "" },
  ];
  const done: string[] = [];
  for (const c of newest) {
    // Visits of their own, not any touch: a guide's or a form's asker has their sign-up, and their page
    // opened on that alone.
    const [had] = await db.execute<{ n: number }>(sql`SELECT (SELECT count(*) FROM touches WHERE contact_id = ${c.id} AND kind = 'visit') + (SELECT count(*) FROM site_visitors WHERE contact_id = ${c.id}) AS n`);
    if (Number(had!.n)) continue;
    const visitor = createHash("sha256").update(`newest:${c.id}`).digest("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 22).padEnd(22, "A");
    const joined = new Date(Math.min(now.getTime(), new Date(c.created_at).getTime()));
    const first = new Date(joined.getTime() - story[0]!.back);
    await db.execute(sql`INSERT INTO site_visitors (id, first_seen_at, last_seen_at, said_yes_at, yes_region, yes_words, contact_id, joined_at, joined_how)
      VALUES (${visitor}, ${first.toISOString()}, ${joined.toISOString()}, ${first.toISOString()}, 'elsewhere', 'default-1', ${c.id}, ${joined.toISOString()}, 'signup') ON CONFLICT DO NOTHING`);
    for (const [i, v] of story.entries()) {
      const at = new Date(joined.getTime() - v.back - pick(`newest:${c.id}:${i}`, 50) * 60_000);
      await db.execute(sql`INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, closed_at, landing_host, landing_path, referrer_host, source, medium, campaign, pages, paths, path_secs, contact_id)
        VALUES (${visitor}, ${site.id}, ${at.toISOString()}, ${new Date(at.getTime() + 240_000).toISOString()}, ${new Date(at.getTime() + 2_040_000).toISOString()}, ${site.host}, ${v.path},
                ${v.referrer}, ${v.source}, ${v.medium}, ${v.campaign}, ${v.paths.length}, ARRAY(SELECT json_array_elements_text(${JSON.stringify(v.paths)}::json)),
                ARRAY(SELECT json_array_elements_text(${JSON.stringify(v.paths.map((_, k) => k * 60))}::json)::int), ${c.id})`);
      await recordTouch(db, { contactId: c.id, at, kind: "visit", source: v.source, medium: v.medium, campaign: v.campaign, referrerHost: v.referrer, clickKind: "", origin: `demo:newest:${c.id}:${i}` });
    }
    await backfillSiteActivity(db, visitor, c.id);
    done.push(c.id);
  }
  // As the next minute's feed would give them (a seed run alone has no worker to wait for).
  if (done.length) await scoringPass(db as Db, now);
  return done;
}

export async function seedScoring(ctx: SeedCtx): Promise<void> {
  await scoringOnce(ctx);
  await seedPeopleEverything(ctx);
}

/**
 * The import's pages are run through the worker's own function: the seed has no worker. Once each, by
 * name.
 */
export async function seedPeopleEverything(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  await seedImports(ctx);
  const segments = await listSegments(db);
  const trade = segments.find((s) => s.name === "Trade customers");
  if (trade && !segments.some((s) => s.kind === "frozen")) ok(await freezeSegment(db as Db, tamsin, trade.id, { name: "Trade customers, price book send" }), "freeze a segment");

  // Done there and then: under the bulk limit.
  const [tagged] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM contacts WHERE 'harnwick-show' = ANY(tags)`);
  if (!tagged!.n) ok(await changeMatching(db as Db, tamsin, { filter: { source: "import" }, change: { kind: "tag", tags: ["harnwick-show"] }, via: "screen" }), "tag the import's people");

  // Not published yet.
  const { live, draft } = await scoringRows(db);
  if (live && !draft) {
    const rule = { name: "Asked for a site survey", match: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/site-survey" } }, points: 20, group_id: null, repeat: { every: "once" }, from: null, until: null };
    ok(await updateScoreRules(db as Db, tamsin, { rule }), "draft version 4");
  }
}

/**
 * Run before any area numbers its people, so a first run and a second see the same contacts in the same
 * order.
 */
export async function seedImports(ctx: Pick<SeedCtx, "db" | "tamsin">): Promise<void> {
  const { db, tamsin } = ctx;
  const runToEnd = async () => {
    for (let i = 0; i < 40; i++) {
      const open = await db.select().from(imports).where(inArray(imports.state, ["queued", "running"]));
      const going = open.filter((x) => x.id !== failedId);
      if (!going.length) return;
      for (const x of going) await runImportPage(x.id, x.nextRow, db as Db);
    }
  };
  // Started, then the worker gave up on it before its first page (it stays failed, nothing read).
  let failedId: string | null = (await db.select({ id: imports.id }).from(imports).where(eq(imports.state, "failed")).limit(1))[0]?.id ?? null;
  await runToEnd();
  const had = await listImports(db);
  if (!had.some((x) => x.kind === "mailchimp")) {
    const known = await db.execute<{ email: string; first_name: string | null; last_name: string | null }>(sql`
      SELECT email, first_name, last_name FROM contacts WHERE source = 'added' AND archived_at IS NULL AND first_name IS NOT NULL ORDER BY md5(lower(email)) LIMIT 18`);
    const head = "Email Address,First Name,Last Name,MEMBER_RATING,OPTIN_TIME,CONFIRM_TIME,LAST_CHANGED,LEID,EUID";
    const rows = known.map((c, i) => `${c.email},${c.first_name ?? ""},${c.last_name ?? ""},${2 + (i % 4)},2024-03-0${1 + (i % 9)} 09:12:00,2024-03-0${1 + (i % 9)} 09:14:00,2024-11-2${i % 9} 16:40:00,${81000 + i},e${i}a7f2c`);
    rows.push("accounts@pellbrook-removals.example,,,2,2024-02-11 10:00:00,2024-02-11 10:02:00,2024-02-11 10:02:00,81090,e90b1d", "info@redmarsh-brewing.example,,,1,2024-02-12 10:00:00,2024-02-12 10:02:00,2024-02-12 10:02:00,81091,e91c2e");
    rows.push("warehouse at fenwick logistics,Pat,Fenwick,1,2024-04-01 08:00:00,,2024-04-01 08:00:00,81092,e92d3f", "j.ortega@@baymill-foods.example,Jo,Ortega,3,2024-04-02 08:00:00,2024-04-02 08:01:00,2024-04-02 08:01:00,81093,e93e4a");
    const read = readUploads([{ name: "subscribed_members_export_larkmoor_2024.csv", bytes: new TextEncoder().encode([head, ...rows].join("\n")) }]);
    if ("error" in read) throw new Error(`the demo's Mailchimp export: ${read.error}`);
    const started = await importLists(db as Db, tamsin, read, { via: "screen", topicId: null, statement: "Our Mailchimp audience from 2024, before we moved to Growth: people who signed up on the old website.", consent: true });
    if ("error" in started) throw new Error(`the demo's Mailchimp export: ${started.error}`);
  }
  if (!failedId && !had.some((x) => x.state === "failed")) {
    const read = readUploads([{ name: "old-crm-export.csv", bytes: new TextEncoder().encode(["Email,Name,Company", "buyer@crestline-pallets.example,Sam Crest,Crestline Pallets", "ops@norbury-cold.example,Lee Norbury,Norbury Cold Store"].join("\n")) }]);
    if ("error" in read) throw new Error(`the demo's failed import: ${read.error}`);
    const started = await importLists(db as Db, tamsin, read, { via: "screen", topicId: null, statement: "The customers in our old CRM, which we stopped using in 2023.", consent: true });
    if ("error" in started || !("id" in started)) throw new Error(`the demo's failed import: ${"error" in started ? started.error : "not started"}`);
    failedId = started.id;
    await failImport(started.id, db as Db);
  }
  await runToEnd();
}

async function scoringOnce(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const [made] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM score_models`);
  if (made!.n) return;
  const starter = STARTERS.find((s) => s.key === "b2b")!;

  await pricePages(ctx);

  await publish(ctx, starter.model);

  const v1 = (await liveModel(db))!.model;
  await publish(ctx, { ...v1, rules: v1.rules.map((r) => (r.match.kind === "page_view" && r.points === 10 ? { ...r, name: "Viewed a price page", match: { ...r.match, path: { op: "starts_with" as const, text: PRICES } } } : r)) });

  const v2 = (await liveModel(db))!.model;
  await publish(ctx, {
    ...v2,
    groups: [{ id: COLD, name: "Cold storage" }],
    rules: [
      ...v2.rules.map((r) => (r.match.kind === "guide" ? { ...r, group_id: COLD } : r)),
      { name: "Viewed the cold store pages", match: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/racking/cold" } }, points: 5, group_id: COLD, repeat: { every: "day" }, from: null, until: null },
    ],
  } as ScoreModel);

  const dana = await danaId(db);
  if (dana) ok(await addScorePoints(db, tamsin, { contactId: dana, points: 25, reason: "Met at the Harrogate trade show" }, "screen"), "add Dana's points");
  const [no] = await db.execute<{ id: string }>(sql`
    SELECT s.contact_id AS id FROM contact_scores s JOIN contacts c ON c.id = s.contact_id
    WHERE s.score_key = 'main' AND s.contact_id <> ${dana ?? ""} AND c.archived_at IS NULL ORDER BY c.normalized_email LIMIT 1`);
  if (no) ok(await stopScoring(db, tamsin, no.id, "manager"), "record an objection");
}
