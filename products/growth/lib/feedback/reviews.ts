import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { APPROVED_STATES, LIVE_STATES } from "@/lib/campaigns/campaigns";
import { companyName } from "@/lib/company/name";
import type { Db, DbOrTx } from "@/lib/db/client";
import { reviewSites, surveys, type SiteKind } from "@/lib/db/schema";
import { isSafeHref } from "@/lib/design/document";
import { newId } from "@/lib/ids";
import { campaignAsking, journeyAsking } from "./uses";
import { ownPageDefaults, REVIEW_LIMITS, REVIEW_REFUSE, SITE_COPY } from "./words";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";

/**
 * A site's link, button words, question and agreement words are held while a campaign that carries it is let go or
 * asked for: what a person approved is what goes. Changed agreement words apply only to agreements made after.
 */

export type ReviewSiteRow = typeof reviewSites.$inferSelect;

const KINDS: readonly SiteKind[] = ["google", "trustpilot", "g2", "other", "own_page"];
const line = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

const onHost = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** Why a third-party site's link may not be used, or null. */
export function siteLinkRefusal(kind: SiteKind, raw: string): string | null {
  if (!raw || !isSafeHref(raw) || !/^https:\/\//i.test(raw)) return REVIEW_REFUSE.badLink;
  const host = new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
  if (host === "goo.gl" || host.endsWith(".goo.gl")) return REVIEW_REFUSE.shortLink;
  if (kind === "google" && !(onHost(host, "google.com") || host === "g.page")) return REVIEW_REFUSE.notGoogle;
  if (kind === "trustpilot" && !onHost(host, "trustpilot.com")) return REVIEW_REFUSE.notTrustpilot;
  if (kind === "g2" && !onHost(host, "g2.com")) return REVIEW_REFUSE.notG2;
  return null;
}

export interface SiteInput {
  kind?: unknown;
  name?: unknown;
  url?: unknown;
  buttonLabel?: unknown;
  prompt?: unknown;
  agreement?: unknown;
}

async function fieldsOf(dbx: DbOrTx, kind: SiteKind, input: SiteInput, current: ReviewSiteRow | null): Promise<Refused | Partial<ReviewSiteRow>> {
  const out: Partial<ReviewSiteRow> = {};
  if (input.name !== undefined || !current) {
    const name = line(input.name) || (current ? "" : SITE_COPY[kind].name);
    if (!name) return { error: REVIEW_REFUSE.nameEmpty };
    if (name.length > REVIEW_LIMITS.name) return { error: REVIEW_REFUSE.nameLong };
    out.name = name;
  }
  if (input.buttonLabel !== undefined || !current) {
    const label = line(input.buttonLabel) || (current ? "" : SITE_COPY[kind].button);
    if (!label) return { error: REVIEW_REFUSE.labelEmpty };
    if (label.length > REVIEW_LIMITS.label) return { error: REVIEW_REFUSE.labelLong };
    out.buttonLabel = label;
  }
  if (kind === "own_page") {
    const defaults = current ? null : ownPageDefaults(await companyName(dbx));
    if (input.prompt !== undefined || defaults) {
      const prompt = line(input.prompt) || defaults?.prompt || "";
      if (!prompt) return { error: REVIEW_REFUSE.wordsEmpty };
      if (prompt.length > REVIEW_LIMITS.prompt) return { error: REVIEW_REFUSE.promptLong };
      out.prompt = prompt;
    }
    if (input.agreement !== undefined || defaults) {
      const agreement = line(input.agreement) || defaults?.agreement || "";
      if (!agreement) return { error: REVIEW_REFUSE.wordsEmpty };
      if (agreement.length > REVIEW_LIMITS.agreement) return { error: REVIEW_REFUSE.agreementLong };
      out.agreement = agreement;
    }
    return out;
  }
  if (input.url !== undefined || !current) {
    const url = typeof input.url === "string" ? input.url.trim() : "";
    const refusal = siteLinkRefusal(kind, url);
    if (refusal) return { error: refusal };
    out.url = url;
  }
  return out;
}

export async function addReviewSite(db: Db, by: User, input: SiteInput): Promise<Refused | ReviewSiteRow> {
  const kind = input.kind as SiteKind;
  if (!KINDS.includes(kind)) return { error: REVIEW_REFUSE.kind };
  const fields = await fieldsOf(db, kind, input, null);
  if ("error" in fields) return fields;
  return db.transaction(async (tx) => {
    if (kind === "own_page" && (await ownPage(tx))) return { error: REVIEW_REFUSE.ownPageExists };
    const [row] = await tx
      .insert(reviewSites)
      .values({ id: newId("rvs"), kind, name: fields.name!, buttonLabel: fields.buttonLabel!, url: fields.url ?? null, prompt: fields.prompt ?? null, agreement: fields.agreement ?? null, createdBy: by.id, updatedBy: by.id })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "review_site.added", targetType: "review_site", targetId: row!.id, meta: { kind } });
    return row!;
  });
}

const HELD_FIELDS = ["url", "buttonLabel", "prompt", "agreement"] as const;

export async function updateReviewSite(db: Db, by: User, id: string, input: SiteInput): Promise<Refused | ReviewSiteRow> {
  const current = await getReviewSite(db, id);
  if (!current) return { error: REVIEW_REFUSE.notFound };
  if (current.removedAt) return { error: REVIEW_REFUSE.removed };
  if (input.kind !== undefined && input.kind !== current.kind) return { error: REVIEW_REFUSE.kind };
  const fields = await fieldsOf(db, current.kind, input, current);
  if ("error" in fields) return fields;
  const changed = (Object.keys(fields) as Array<keyof ReviewSiteRow>).filter((k) => fields[k] !== current[k]);
  if (changed.length === 0) return current;
  return db.transaction(async (tx) => {
    if (changed.some((k) => (HELD_FIELDS as readonly string[]).includes(k))) {
      const holding = await campaignAsking(tx, { site: id }, APPROVED_STATES);
      if (holding) return { error: REVIEW_REFUSE.held(holding.name) };
      const journey = await journeyAsking(tx, { site: id });
      if (journey) return { error: REVIEW_REFUSE.journey(journey.name) };
    }
    const [row] = await tx
      .update(reviewSites)
      .set({ ...Object.fromEntries(changed.map((k) => [k, fields[k]])), updatedBy: by.id, updatedAt: new Date() })
      .where(eq(reviewSites.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "review_site.updated", targetType: "review_site", targetId: id, meta: { fields: changed.join(",") } });
    return row!;
  });
}

/**
 * Refused while a campaign that carries it is let go or asked for. The own page is a manager's to remove; every
 * testimonial already given keeps its own page and its Withdraw.
 */
export async function removeReviewSite(db: Db, by: User, id: string): Promise<Refused | ReviewSiteRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(reviewSites).where(eq(reviewSites.id, id)).for("update").limit(1);
    if (!current) return { error: REVIEW_REFUSE.notFound };
    if (current.kind === "own_page" && !canManage(by)) return { error: MANAGE_REFUSAL };
    if (current.removedAt) return current;
    const holding = await campaignAsking(tx, { site: id }, LIVE_STATES);
    if (holding) return { error: REVIEW_REFUSE.inUse(holding.name) };
    const journey = await journeyAsking(tx, { site: id });
    if (journey) return { error: REVIEW_REFUSE.journeyInUse(journey.name) };
    const [row] = await tx.update(reviewSites).set({ removedAt: new Date(), updatedBy: by.id, updatedAt: new Date() }).where(eq(reviewSites.id, id)).returning();
    await tx.update(surveys).set({ reviewSiteId: null }).where(eq(surveys.reviewSiteId, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "review_site.removed", targetType: "review_site", targetId: id, meta: { kind: current.kind } });
    return row!;
  });
}

export async function getReviewSite(dbx: DbOrTx, id: string): Promise<ReviewSiteRow | null> {
  if (typeof id !== "string" || !id) return null;
  const [row] = await dbx.select().from(reviewSites).where(eq(reviewSites.id, id)).limit(1);
  return row ?? null;
}

export async function listReviewSites(dbx: DbOrTx): Promise<ReviewSiteRow[]> {
  return dbx.select().from(reviewSites).where(isNull(reviewSites.removedAt)).orderBy(asc(reviewSites.createdAt), asc(reviewSites.id));
}

export async function ownPage(dbx: DbOrTx): Promise<ReviewSiteRow | null> {
  const [row] = await dbx.select().from(reviewSites).where(and(eq(reviewSites.kind, "own_page"), isNull(reviewSites.removedAt))).limit(1);
  return row ?? null;
}

export interface ReviewRequest {
  campaignId: string;
  name: string;
  wentAt: Date | null;
  asked: number;
  /** How many went through (its tracked link's count), or how many wrote on the own page. */
  sites: Array<{ siteId: string; name: string; kind: SiteKind; people: number | null; wrote: number | null }>;
}

/** A link's count may include a mail scanner's click. Journeys' carriers are included on purpose. */
export async function reviewRequests(dbx: DbOrTx, limit = 50): Promise<ReviewRequest[]> {
  const rows = (await dbx.execute(sql`
    SELECT cmp.id, cmp.name, cmp.started_at, cmp.frozen,
      (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = cmp.id AND r.state IN ('sent', 'delivered', 'complained')) AS asked
    FROM campaigns cmp
    WHERE cmp.frozen IS NOT NULL AND jsonb_path_exists(cmp.frozen -> 'document', '$.blocks[*] ? (@.type == "review")')
    ORDER BY cmp.started_at DESC NULLS LAST, cmp.id DESC
    LIMIT ${limit}`)) as unknown as Array<{ id: string; name: string; started_at: string | Date | null; frozen: { document: { blocks: Array<{ type: string; siteIds?: string[] }> }; asks?: { sites: Record<string, { name: string; kind: SiteKind; url: string | null }> } }; asked: number }>;
  const out: ReviewRequest[] = [];
  for (const r of rows) {
    const links = (await dbx.execute(sql`SELECT destination, people FROM campaign_links WHERE campaign_id = ${r.id}`)) as unknown as Array<{ destination: string; people: number }>;
    const ids = [...new Set(r.frozen.document.blocks.flatMap((b) => (b.type === "review" ? (b.siteIds ?? []) : [])))];
    const sites = [];
    for (const id of ids) {
      const site = r.frozen.asks?.sites[id];
      if (!site) continue;
      if (site.kind === "own_page") {
        const [w] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM testimonials WHERE campaign_id = ${r.id} AND source = 'review_page'`)) as unknown as Array<{ n: number }>;
        sites.push({ siteId: id, name: site.name, kind: site.kind, people: null, wrote: w?.n ?? 0 });
      } else {
        const link = links.find((l) => l.destination === site.url);
        sites.push({ siteId: id, name: site.name, kind: site.kind, people: link ? link.people : null, wrote: null });
      }
    }
    out.push({ campaignId: r.id, name: r.name, wentAt: r.started_at ? new Date(r.started_at) : null, asked: r.asked, sites });
  }
  return out;
}

export async function sitesInUse(dbx: DbOrTx): Promise<Map<string, string[]>> {
  const rows = (await dbx.execute(sql`
    SELECT cmp.name, b ->> 'siteIds' AS ids FROM campaigns cmp, jsonb_array_elements(coalesce(cmp.frozen -> 'document', cmp.document) -> 'blocks') b
    WHERE cmp.state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused') AND b ->> 'type' = 'review'`)) as unknown as Array<{ name: string; ids: string }>;
  const out = new Map<string, string[]>();
  for (const r of rows) for (const id of JSON.parse(r.ids ?? "[]") as string[]) out.set(id, [...(out.get(id) ?? []), r.name]);
  return out;
}
