import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import type { SiteWallRow } from "@/lib/db/schema";
import { quoteRefusal } from "@/lib/feedback/check";
import { testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import { newPublicKey } from "@/lib/forms/tokens";
import { PAGE_LIMITS } from "@/lib/pages/document";
import { SITE_WALL_REFUSE } from "./words";

/** Only the testimonials that may be used at that moment are drawn: a withdrawal is gone from the next page view. */

export type SiteWall = SiteWallRow;

export const WALL_LIMITS = { walls: 5, name: 80, heading: PAGE_LIMITS.wallHeading, testimonials: PAGE_LIMITS.wallTestimonials } as const;

const KEY = /^[a-z0-9]{6,20}$/;
const TESTIMONIAL = /^tsm_[0-9A-Za-z]{16}$/;
const oneLine = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");

/** A row from before walls existed has none. */
export function wallsOf(raw: unknown): SiteWall[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((w): SiteWall[] => {
    if (!w || typeof w !== "object") return [];
    const o = w as Record<string, unknown>;
    if (typeof o.key !== "string" || !KEY.test(o.key)) return [];
    const ids = Array.isArray(o.testimonialIds) ? o.testimonialIds.filter((x): x is string => typeof x === "string" && TESTIMONIAL.test(x)) : [];
    return [{ key: o.key, name: oneLine(o.name), heading: oneLine(o.heading), testimonialIds: ids, layout: o.layout === "list" ? "list" : "grid" }];
  });
}

export async function readWalls(dbx: DbOrTx, raw: unknown, current: readonly SiteWall[]): Promise<Refused | SiteWall[]> {
  if (raw === null || raw === "") return [];
  if (!Array.isArray(raw)) return { error: SITE_WALL_REFUSE.shape };
  if (raw.length > WALL_LIMITS.walls) return { error: SITE_WALL_REFUSE.tooMany };
  const out: SiteWall[] = [];
  const named = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return { error: SITE_WALL_REFUSE.shape };
    const w = item as Record<string, unknown>;
    const given = oneLine(w.key);
    // A key it already has keeps that wall; a held change carries the key made when it was asked for.
    if (given && !KEY.test(given)) return { error: SITE_WALL_REFUSE.noKey(given) };
    if (given && out.some((o) => o.key === given)) return { error: SITE_WALL_REFUSE.twice };
    const name = oneLine(w.name);
    if (!name) return { error: SITE_WALL_REFUSE.name };
    if (name.length > WALL_LIMITS.name) return { error: SITE_WALL_REFUSE.nameLong };
    const heading = oneLine(w.heading);
    if (heading.length > WALL_LIMITS.heading) return { error: SITE_WALL_REFUSE.headingLong(name) };
    const rawIds = w.testimonialIds ?? [];
    if (!Array.isArray(rawIds)) return { error: SITE_WALL_REFUSE.shape };
    const ids: string[] = [];
    for (const v of rawIds) {
      const id = oneLine(v);
      if (!TESTIMONIAL.test(id)) return { error: SITE_WALL_REFUSE.badId(name) };
      if (ids.includes(id)) return { error: SITE_WALL_REFUSE.repeat(name) };
      ids.push(id);
    }
    if (ids.length > WALL_LIMITS.testimonials) return { error: SITE_WALL_REFUSE.tooManyTestimonials(name) };
    ids.forEach((id) => named.add(id));
    const layout = w.layout === undefined || w.layout === "grid" ? "grid" : w.layout === "list" ? "list" : null;
    if (!layout) return { error: SITE_WALL_REFUSE.layout };
    let key = given;
    while (!key || out.some((o) => o.key === key) || (!given && current.some((c) => c.key === key))) key = newPublicKey();
    out.push({ key, name, heading, testimonialIds: ids, layout });
  }
  if (named.size) {
    const found = await testimonialsById(dbx, [...named]);
    const missing = [...named].find((id) => !found.has(id));
    if (missing) return { error: SITE_WALL_REFUSE.noTestimonial(missing) };
    // Only words a customer agreed to share now.
    for (const w of out)
      for (const id of w.testimonialIds) {
        const t = found.get(id)!;
        const refusal = quoteRefusal(t, { where: `The testimonial wall ${w.name}`, words: t.text, attribution: "" });
        if (refusal) return { error: refusal };
      }
  }
  return out;
}

export interface SiteWallConfig {
  key: string;
  heading: string;
  layout: "grid" | "list";
  items: Array<{ words: string; name: string }>;
}

export async function wallsConfig(dbx: DbOrTx, walls: readonly SiteWall[]): Promise<SiteWallConfig[]> {
  const ids = [...new Set(walls.flatMap((w) => w.testimonialIds))];
  if (ids.length === 0) return [];
  const byId = await testimonialsById(dbx, ids);
  return walls.flatMap((w) => {
    const items = w.testimonialIds.flatMap((id) => {
      const t = byId.get(id) ?? null;
      return testimonialUse(t).ok && t ? [{ words: t.text, name: t.shownAs }] : [];
    });
    return items.length ? [{ key: w.key, heading: w.heading, layout: w.layout, items }] : [];
  });
}

export const wallPlaceholder = (key: string): string => `<div data-signup-testimonials="${key}"></div>`;
