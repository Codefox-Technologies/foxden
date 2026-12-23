import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { forms, guides, type SiteCountEvent } from "@/lib/db/schema";
import { popupOf } from "./popup-rules";
import type { SiteRow } from "./sites";
import { wallsOf } from "./walls";

/**
 * What a site's script counts: per site, per UTC day, per event and piece, one number. Nothing about a visitor is
 * kept: no address, no page, no identifier, no time finer than the day. The server adds `signup` itself.
 */

/**
 * The events a site's script may send; `signup` is the server's own. `survey_closed` is closed unanswered,
 * `survey_started` a framed survey's Start.
 */
export const SEEN_EVENTS = ["shown", "closed", "inline", "survey_shown", "survey_closed", "survey_started"] as const;
export type SeenEvent = (typeof SEEN_EVENTS)[number];

export const SITE_GUARDS = { configPerMinute: 600, seenPerMinute: 120, seenBytes: 100 } as const;

export const configAllowed = (ip: string): boolean => rateLimitInfo("growth-site-config", ip, { max: SITE_GUARDS.configPerMinute, windowMs: 60_000 }).ok;
export const seenAllowed = (ip: string): boolean => rateLimitInfo("growth-site-seen", ip, { max: SITE_GUARDS.seenPerMinute, windowMs: 60_000 }).ok;

/** Null for anything else. */
export function readSeen(text: string): { event: SeenEvent; piece: string } | null {
  if (text.length > SITE_GUARDS.seenBytes) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const { e, p } = body as { e?: unknown; p?: unknown };
  if (typeof e !== "string" || !(SEEN_EVENTS as readonly string[]).includes(e)) return null;
  if (typeof p !== "string" || !/^[a-z0-9]{6,20}$/.test(p)) return null;
  return { event: e as SeenEvent, piece: p };
}

export async function piecesByKey(dbx: DbOrTx, site: Pick<SiteRow, "formIds" | "guideIds">): Promise<Map<string, { kind: "form" | "guide"; id: string; name: string }>> {
  const out = new Map<string, { kind: "form" | "guide"; id: string; name: string }>();
  if (site.formIds.length) {
    for (const f of await dbx.select({ id: forms.id, key: forms.publicKey, name: forms.name }).from(forms).where(inArray(forms.id, site.formIds))) out.set(f.key, { kind: "form", id: f.id, name: f.name });
  }
  if (site.guideIds.length) {
    for (const g of await dbx.select({ id: guides.id, key: guides.publicKey, name: guides.name }).from(guides).where(inArray(guides.id, site.guideIds))) out.set(g.key, { kind: "guide", id: g.id, name: g.name });
  }
  return out;
}

/**
 * Whether a `seen` names a piece this site counts for that event: `inline` for any piece or wall the site lists, and
 * the pop-up's `shown` and `closed` only for the piece it offers, while it is on.
 */
export function seenCounts(site: Pick<SiteRow, "popup" | "popupOn" | "walls">, pieces: ReadonlyMap<string, { kind: "form" | "guide"; id: string }>, seen: { event: SeenEvent; piece: string }): boolean {
  if (seen.event === "inline" && wallsOf(site.walls).some((w) => w.key === seen.piece)) return true;
  // A site survey's events are counted for its own key, never a piece's.
  if (seen.event.startsWith("survey_")) return false;
  const piece = pieces.get(seen.piece);
  if (!piece) return false;
  if (seen.event === "inline") return true;
  const offers = popupOf(site.popup).piece;
  return site.popupOn && offers !== null && offers.kind === piece.kind && offers.id === piece.id;
}

export async function countSite(dbx: DbOrTx, siteId: string, event: SiteCountEvent, piece: string, now: Date = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  await dbx.execute(sql`
    INSERT INTO site_counts (site_id, day, event, piece, count) VALUES (${siteId}, ${day}, ${event}, ${piece}, 1)
    ON CONFLICT (site_id, day, event, piece) DO UPDATE SET count = site_counts.count + 1`);
}
