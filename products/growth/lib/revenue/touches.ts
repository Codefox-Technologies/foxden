import { createHash } from "node:crypto";
import { and, eq, gt, type SQL, sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { touchCursors, touches, visitObjections } from "@/lib/db/schema";
import type { TouchKind, TouchObjectKind } from "@/lib/db/schema/revenue";
import { utcDay } from "@/lib/pages/visits";

/**
 * `recordTouch` is the one way in: idempotent by `origin`, and a moment of the same source, campaign and thing on one
 * UTC day for one person is one touch. A person who stopped their visits being connected gets none. A visit that
 * began from an email click gets no touch of its own: the click's takes it.
 */

export interface TouchInput {
  contactId: string;
  at: Date;
  kind: TouchKind;
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
  referrerHost?: string;
  clickKind?: string;
  objectKind?: TouchObjectKind | null;
  objectId?: string | null;
  visitId?: number | null;
  detail?: Record<string, unknown>;
  origin: string;
}

export function sameDayKey(t: Pick<TouchInput, "kind" | "source" | "medium" | "campaign" | "content" | "referrerHost" | "clickKind" | "objectKind" | "objectId">): string {
  // A click in an email and a visit are told apart by their kind; two visits from one post that day are one.
  const group = t.kind === "visit" ? "visit" : t.kind;
  return createHash("md5")
    .update([group, t.source ?? "", t.medium ?? "", t.campaign ?? "", t.content ?? "", t.referrerHost ?? "", t.clickKind ?? "", t.objectKind ?? "", t.objectId ?? ""].join("|"))
    .digest("hex");
}

export function objectOfContent(content: string): { kind: TouchObjectKind; id: string } | null {
  const m = /^(cmp|jny|pst|pag|frm|shl|bpo)_[a-z0-9]{16}$/i.exec(content);
  if (!m) return null;
  const kind = ({ cmp: "campaign", jny: "journey", pst: "post", pag: "page", frm: "form", shl: "short_link", bpo: "blog_post" } as const)[m[1]!.toLowerCase() as "cmp"];
  return { kind, id: content };
}

/** False when it was there already, or the person stopped their visits being connected. */
export async function recordTouch(tx: DbOrTx, t: TouchInput): Promise<boolean> {
  const [stopped] = await tx.select({ id: visitObjections.contactId }).from(visitObjections).where(eq(visitObjections.contactId, t.contactId)).limit(1);
  if (stopped) return false;
  const values = {
    contactId: t.contactId,
    at: t.at,
    day: utcDay(t.at),
    kind: t.kind,
    source: (t.source ?? "").slice(0, 60),
    medium: (t.medium ?? "").slice(0, 60),
    campaign: (t.campaign ?? "").slice(0, 60),
    content: (t.content ?? "").slice(0, 60),
    term: (t.term ?? "").slice(0, 60),
    referrerHost: (t.referrerHost ?? "").slice(0, 253),
    clickKind: t.clickKind ?? "",
    objectKind: t.objectKind ?? null,
    objectId: t.objectKind ? (t.objectId ?? null) : null,
    visitId: t.visitId ?? null,
    detail: t.detail ?? {},
    origin: t.origin,
    sameDay: sameDayKey(t),
  };
  const made = await tx.insert(touches).values(values).onConflictDoNothing().returning({ id: touches.id });
  if (made.length) return true;
  // Folded into the same day's touch: that touch keeps the earliest moment (visits are read as they close, not as they
  // began), and the person's won deals are credited again when it moved.
  const moved = await tx
    .update(touches)
    .set({ at: t.at })
    .where(and(eq(touches.contactId, t.contactId), eq(touches.day, values.day), eq(touches.sameDay, values.sameDay), gt(touches.at, t.at)))
    .returning({ id: touches.id });
  if (moved.length) {
    await tx.execute(sql`INSERT INTO deal_credit_due (deal_id)
      SELECT d.id FROM contacts c JOIN fennec_deals d ON d.contact_fennec_ids @> ARRAY[c.fennec_contact_id] AND d.status = 'won'
      WHERE c.id = ${t.contactId} AND c.fennec_contact_id IS NOT NULL ON CONFLICT DO NOTHING`);
  }
  return false;
}

/**
 * The thing each visit names: a Growth id in its `utm_content`, else a short link whose code is its source, else the
 * Growth page it landed on.
 */
export async function writeVisitTouches(db: Db = getDb(), limit = 2_000): Promise<number> {
  const rows = await db.execute<{ id: number; contact_id: string; started_at: Date; source: string; medium: string; campaign: string; content: string; term: string; referrer_host: string; click_kind: string; landing_host: string; landing_path: string; pages: number; page_ids: string[]; link_id: string | null }>(sql`
    SELECT v.id, v.contact_id, v.started_at, v.source, v.medium, v.campaign, v.content, v.term, v.referrer_host, v.click_kind, v.landing_host, v.landing_path, v.pages, v.page_ids,
           (SELECT l.id FROM short_links l WHERE l.code = v.source LIMIT 1) AS link_id
    FROM site_visits v
    WHERE v.touched_at IS NULL AND v.contact_id IS NOT NULL AND v.closed_at IS NOT NULL AND v.from_click IS NULL
      AND NOT EXISTS (SELECT 1 FROM visit_objections o WHERE o.contact_id = v.contact_id)
    ORDER BY v.id LIMIT ${limit}`);
  let n = 0;
  for (const v of rows) {
    const content = objectOfContent(v.content);
    const object = content ?? (v.link_id ? { kind: "short_link" as const, id: v.link_id } : v.page_ids[0] ? { kind: "page" as const, id: v.page_ids[0] } : null);
    if (
      await recordTouch(db, {
        contactId: v.contact_id,
        at: new Date(v.started_at),
        kind: "visit",
        source: v.source,
        medium: v.medium,
        campaign: v.campaign,
        content: v.content,
        term: v.term,
        referrerHost: v.referrer_host,
        clickKind: v.click_kind,
        objectKind: object?.kind ?? null,
        objectId: object?.id ?? null,
        visitId: v.id,
        detail: { host: v.landing_host, path: v.landing_path, pages: v.pages },
        origin: `visit:${v.id}`,
      })
    )
      n += 1;
  }
  // Each visit read is done, whether it made a touch or was folded into the same day's: it is never read again.
  if (rows.length) await db.execute(sql`UPDATE site_visits SET touched_at = now() WHERE id IN (SELECT value::bigint FROM json_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::json))`);
  return n;
}

export const campaignTag = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");

/**
 * Never a click a mail scanner likely made. A journey's email names the journey, not its carrier campaign. The visit
 * a click began, when its browser was joined by the click's handle within two minutes, is folded in.
 */
export async function writeClickTouches(db: Db = getDb(), limit = 5_000): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.insert(touchCursors).values({ name: "email_clicks", lastId: 0 }).onConflictDoNothing();
    const [cursor] = await tx.select().from(touchCursors).where(eq(touchCursors.name, "email_clicks")).for("update").limit(1);
    type Click = { id: number; contact_id: string; campaign_id: string; link_id: string | null; at: Date; automatic: boolean; name: string; journey_id: string | null };
    const read = (where: SQL) =>
      tx.execute<Click>(sql`
        SELECT e.id, e.contact_id, e.campaign_id, e.link_id, e.at, e.automatic, c.name, c.journey_id
        FROM email_events e JOIN campaigns c ON c.id = e.campaign_id
        WHERE e.type = 'click' AND ${where}
        ORDER BY e.id LIMIT ${limit}`);
    // The deferred tasks commit out of id order, so a click can commit after the cursor passed its id: the last 15
    // minutes by the click's time are read again, apart from the clicks past the cursor (each read has its own limit, so
    // the cursor always moves). A click that never will have a touch is left out: a scanner's, an erased or stopped
    // person's, and one folded into that day's touch of its email.
    const late = await read(sql`e.id <= ${cursor!.lastId} AND e.at >= now() - interval '15 minutes' AND NOT e.automatic
      AND EXISTS (SELECT 1 FROM contacts p WHERE p.id = e.contact_id)
      AND NOT EXISTS (SELECT 1 FROM visit_objections o WHERE o.contact_id = e.contact_id)
      AND NOT EXISTS (SELECT 1 FROM touches t WHERE t.origin = 'click:' || e.id)
      AND NOT EXISTS (SELECT 1 FROM touches t WHERE t.contact_id = e.contact_id AND t.kind = 'email_click' AND t.at <= e.at
        AND t.day = (e.at AT TIME ZONE 'UTC')::date AND t.object_id = coalesce(c.journey_id, e.campaign_id))`);
    const rows = [...late, ...(await read(sql`e.id > ${cursor!.lastId}`))];
    let n = 0;
    let last = cursor!.lastId;
    for (const e of rows) {
      last = Math.max(last, Number(e.id));
      if (e.automatic) continue;
      const [contactExists] = await tx.execute<{ ok: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM contacts WHERE id = ${e.contact_id}) AS ok`);
      if (!contactExists?.ok) continue;
      const [visit] = await tx.execute<{ id: number; pages: number; landing_path: string }>(sql`
        SELECT id, pages, landing_path FROM site_visits
        WHERE contact_id = ${e.contact_id} AND from_click = ${`${e.campaign_id}:${e.link_id ?? ""}`}
          AND started_at BETWEEN ${new Date(e.at).toISOString()}::timestamptz - interval '1 minute' AND ${new Date(e.at).toISOString()}::timestamptz + interval '2 minutes'
        ORDER BY started_at LIMIT 1`);
      const journey = e.journey_id;
      if (
        await recordTouch(tx, {
          contactId: e.contact_id,
          at: new Date(e.at),
          kind: "email_click",
          source: "email",
          medium: "email",
          campaign: campaignTag(e.name),
          content: journey ?? e.campaign_id,
          objectKind: journey ? "journey" : "campaign",
          objectId: journey ?? e.campaign_id,
          visitId: visit?.id ?? null,
          detail: visit ? { pages: visit.pages, path: visit.landing_path } : {},
          origin: `click:${e.id}`,
        })
      )
        n += 1;
    }
    if (last !== cursor!.lastId) await tx.update(touchCursors).set({ lastId: last }).where(and(eq(touchCursors.name, "email_clicks")));
    return n;
  });
}
