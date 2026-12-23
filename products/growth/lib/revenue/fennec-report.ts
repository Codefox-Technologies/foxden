import { createHash } from "node:crypto";
import { type GrowthTimelineEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { sql } from "drizzle-orm";
import { utcStart } from "@/lib/db/utc";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { tellFennec, askFennec } from "@/lib/fennec/client";
import { contactsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { utcDay } from "@/lib/pages/visits";
import { classify, loadChannels } from "./channels";
import { networkOfTouch } from "./touch-words";

/**
 * Only to a Fennec whose contacts answer lists the new kinds (`timelineKinds`): an older one would refuse the batch.
 * The last 30 days only, so a browser joined today brings nothing older.
 */

export const REPORT_EVERY_MS = 5 * 60_000;
const DAYS_BACK = 30;
const BATCH = 200;

let takes: { at: number; yes: boolean } | null = null;
export const forgetFennecKinds = (): void => {
  takes = null;
};

async function fennecTakesSiteKinds(): Promise<boolean> {
  if (takes && Date.now() - takes.at < 10 * 60_000) return takes.yes;
  // Asked of an id no contact has, so the answer carries the kinds and nobody's data.
  const asked = await askFennec(contactsChanged, { ids: ["timeline-kinds-check"] });
  if (!asked.ok) return false;
  const kinds = asked.data.timelineKinds ?? [];
  takes = { at: Date.now(), yes: kinds.includes("visited") && kinds.includes("signed_up") };
  return takes.yes;
}

const SOURCE_WORDS: Record<string, string> = { linkedin: "LinkedIn", bluesky: "Bluesky", mastodon: "Mastodon", facebook: "Facebook", instagram: "Instagram" };

export interface ReportResult {
  state: "done" | "off" | "older_fennec" | "trouble";
  visited: number;
  signedUp: number;
}

export async function reportTouches(db: Db = getDb(), now = new Date()): Promise<ReportResult> {
  const result: ReportResult = { state: "done", visited: 0, signedUp: 0 };
  if (!(await fennecTakesSiteKinds())) return { ...result, state: takes ? "older_fennec" : "off" };
  const base = env().BASE_URL.replace(/\/+$/, "");
  const today = utcDay(now);
  const since = utcDay(new Date(now.getTime() - DAYS_BACK * 86_400_000));
  const set = await loadChannels(db);
  const visits = await db.execute<{ id: number; contact_id: string; fennec_id: string; day: string; started_at: Date; pages: number; source: string; medium: string; campaign: string; referrer_host: string; click_kind: string; site: string }>(sql`
    SELECT v.id, v.contact_id, c.fennec_contact_id AS fennec_id, (v.started_at AT TIME ZONE 'UTC')::date::text AS day, v.started_at, v.pages,
           v.source, v.medium, v.campaign, v.referrer_host, v.click_kind, s.hosts[1] AS site
    FROM site_visits v JOIN contacts c ON c.id = v.contact_id JOIN tracked_sites s ON s.id = v.site_id
    WHERE v.fennec_reported_at IS NULL AND v.contact_id IS NOT NULL AND c.fennec_contact_id IS NOT NULL AND v.closed_at IS NOT NULL
      AND v.started_at >= ${utcStart(since)} AND v.started_at < ${utcStart(today)}
      AND NOT EXISTS (SELECT 1 FROM visit_objections o WHERE o.contact_id = v.contact_id)
    ORDER BY v.started_at LIMIT 5000`);
  const days = new Map<string, { fennec: string; contact: string; day: string; at: Date; visits: number; pages: number; sources: Map<string, number>; site: string; ids: number[] }>();
  for (const v of visits) {
    const k = `${v.contact_id}|${v.day}`;
    const d = days.get(k) ?? { fennec: v.fennec_id, contact: v.contact_id, day: v.day, at: new Date(v.started_at), visits: 0, pages: 0, sources: new Map<string, number>(), site: v.site, ids: [] as number[] };
    d.visits += 1;
    d.pages += v.pages;
    const net = networkOfTouch({ source: v.source, referrerHost: v.referrer_host, clickKind: v.click_kind });
    const word = net ? SOURCE_WORDS[net]! : v.campaign ? v.campaign.replace(/-/g, " ") : classify(set, { source: v.source, medium: v.medium, campaign: v.campaign, referrer: v.referrer_host, click: v.click_kind }).name;
    d.sources.set(word, (d.sources.get(word) ?? 0) + 1);
    d.ids.push(v.id);
    days.set(k, d);
  }
  const visitEvents = [...days.values()].map((d) => ({
    event: {
      kind: "visited" as const,
      contactId: d.fennec,
      day: d.day,
      at: d.at.toISOString(),
      visits: d.visits,
      pages: d.pages,
      sources: [...d.sources.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w.slice(0, 80)),
      site: d.site.slice(0, 120),
      url: `${base}/contacts/${encodeURIComponent(d.contact)}?show=touches#activity`,
    },
    ids: d.ids,
  }));
  const signups = await db.execute<{ id: number; origin: string; contact_id: string; fennec_id: string; at: Date; form: string | null; page: string | null }>(sql`
    SELECT t.id, t.origin, t.contact_id, c.fennec_contact_id AS fennec_id, t.at, t.detail->>'form' AS form,
           (SELECT p.name FROM pages p WHERE p.id = t.detail->>'page') AS page
    FROM touches t JOIN contacts c ON c.id = t.contact_id
    WHERE t.fennec_reported_at IS NULL AND t.kind IN ('signup', 'referral') AND c.fennec_contact_id IS NOT NULL AND t.at >= ${utcStart(since)}
    ORDER BY t.at LIMIT 5000`);
  const signupEvents = [...signups].map((s) => ({
    event: {
      kind: "signed_up" as const,
      contactId: s.fennec_id,
      signupId: s.origin.replace(/^signup:/, "").slice(0, 120),
      at: new Date(s.at).toISOString(),
      formName: (s.form ?? "A form").slice(0, 300),
      ...(s.page ? { pageName: s.page.slice(0, 300) } : {}),
      url: `${base}/contacts/${encodeURIComponent(s.contact_id)}?show=touches#activity`,
    },
    id: s.id,
  }));
  const all: Array<{ event: GrowthTimelineEvent; mark: () => Promise<void> }> = [
    ...visitEvents.map((v) => ({ event: v.event, mark: async () => void (await db.execute(sql`UPDATE site_visits SET fennec_reported_at = ${now.toISOString()}::timestamptz WHERE id IN (SELECT value::bigint FROM json_array_elements_text(${JSON.stringify(v.ids)}::json))`)) })),
    ...signupEvents.map((s) => ({ event: s.event, mark: async () => void (await db.execute(sql`UPDATE touches SET fennec_reported_at = ${now.toISOString()}::timestamptz WHERE id = ${s.id}`)) })),
  ];
  for (let i = 0; i < all.length; i += BATCH) {
    const chunk = all.slice(i, i + BATCH);
    const events = chunk.map((c) => c.event);
    const batchId = `grv_${createHash("sha256").update(events.map((e) => JSON.stringify(e)).join("\n")).digest("hex").slice(0, 40)}`;
    const asked = await tellFennec({ batchId, events });
    if (!asked.ok) return { ...result, state: asked.why === "off" ? "off" : "trouble" };
    for (const c of chunk) await c.mark();
    result.visited += events.filter((e) => e.kind === "visited").length;
    result.signedUp += events.filter((e) => e.kind === "signed_up").length;
  }
  return result;
}

export async function runReportTouches(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await enqueueNextRun(db, "revenue.report_touches", jobId, new Date(now.getTime() + REPORT_EVERY_MS));
  await reportTouches(db, now);
}

export async function enqueueReportTouchesOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "revenue.report_touches", `revenue.report_touches:boot:${new Date().toISOString().slice(0, 16)}`);
}
