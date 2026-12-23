import { inArray, sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { campaignsSideBySide } from "@/lib/campaigns/overview";
import { outcomesWhere } from "@/lib/campaigns/results";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, images, pageVersions, posts, socialAccounts } from "@/lib/db/schema";
import { calendarBetween } from "@/lib/social/calendar";
import { blogPostFaces } from "@/lib/blog/calendar";
import type { CalendarItem, WaitingItem } from "@/lib/outward/types";

const DAY_MS = 86_400_000;

/** The first picture a document holds (an email's or a page's image block, or a page's hero), or null. */
export function firstPicture(doc: unknown): string | null {
  const seen = new Set<unknown>();
  const walk = (node: unknown): string | null => {
    if (!node || typeof node !== "object" || seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const n of node) {
        const found = walk(n);
        if (found) return found;
      }
      return null;
    }
    const o = node as Record<string, unknown>;
    if (o.type === "image" && typeof o.src === "string" && o.src) return o.src;
    if (o.type === "hero" && o.image && typeof (o.image as { src?: unknown }).src === "string" && (o.image as { src: string }).src) return (o.image as { src: string }).src;
    for (const key of ["blocks", "columns"]) {
      const found = walk(o[key]);
      if (found) return found;
    }
    return null;
  };
  return walk(doc);
}

const imageAddress = (name: string) => `/api/public/images/${name}`;

export async function postPictures(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select({ id: posts.id, media: posts.media }).from(posts).where(inArray(posts.id, [...ids]));
  const first = new Map(rows.filter((r) => r.media[0]?.image_id).map((r) => [r.id, r.media[0]!.image_id]));
  if (!first.size) return new Map();
  const pics = await dbx.select({ id: images.id, name: images.name }).from(images).where(inArray(images.id, [...new Set(first.values())]));
  const names = new Map(pics.map((p) => [p.id, p.name]));
  return new Map([...first].filter(([, image]) => names.has(image)).map(([post, image]) => [post, imageAddress(names.get(image)!)]));
}

export async function campaignLooks(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, { picture: string | null; subject: string; preheader: string }>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select({ id: campaigns.id, subject: campaigns.subject, document: campaigns.document, frozen: campaigns.frozen }).from(campaigns).where(inArray(campaigns.id, [...ids]));
  return new Map(
    rows.map((r) => {
      const doc = r.frozen?.document ?? r.document;
      return [r.id, { picture: firstPicture(doc), subject: r.frozen?.subject ?? r.subject, preheader: doc.settings?.preheader ?? "" }];
    }),
  );
}

async function postNetworks(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, string[]>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select({ id: posts.id, accountIds: posts.accountIds }).from(posts).where(inArray(posts.id, [...ids]));
  const accountIds = [...new Set(rows.flatMap((r) => r.accountIds))];
  const nets = new Map(accountIds.length ? (await dbx.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(inArray(socialAccounts.id, accountIds))).map((a) => [a.id, a.network as string]) : []);
  return new Map(rows.map((r) => [r.id, [...new Set(r.accountIds.map((a) => nets.get(a)).filter((n): n is string => Boolean(n)))]]));
}

export interface BriefItem extends CalendarItem {
  picture: string | null;
}

async function withPictures(dbx: DbOrTx, items: readonly CalendarItem[]): Promise<BriefItem[]> {
  const [postPics, looks] = await Promise.all([
    postPictures(dbx, items.filter((i) => i.kind === "post").map((i) => i.id)),
    campaignLooks(dbx, items.filter((i) => i.kind === "campaign").map((i) => i.id)),
  ]);
  const out = items.map((i) => ({ ...i, picture: (i.kind === "post" ? postPics.get(i.id) : looks.get(i.id)?.picture) ?? null }));
  const covers = await blogPostFaces(dbx, items.filter((i) => i.kind === "blog_post").map((i) => i.id));
  return out.map((i) => (i.kind === "blog_post" ? { ...i, picture: covers[`blog_post:${i.id}`]?.picture ?? null } : i));
}

/**
 * The next scheduled thing in the coming month, and everything dated in the next seven days. `goingOut` counts what
 * is scheduled: an ask waiting for a person is not going out until someone says yes, so it is counted apart.
 */
export async function weekAhead(dbx: DbOrTx, viewer: User, now: Date = new Date()): Promise<{ next: BriefItem | null; week: BriefItem[]; goingOut: number }> {
  const weekEnd = new Date(now.getTime() + 7 * DAY_MS);
  const { items } = await calendarBetween(dbx, now, weekEnd, viewer);
  const scheduled = (list: readonly CalendarItem[]) => list.filter((i) => i.state === "scheduled" && i.at.getTime() >= now.getTime());
  let next = scheduled(items)[0] ?? null;
  if (!next) next = scheduled((await calendarBetween(dbx, weekEnd, new Date(now.getTime() + 30 * DAY_MS), viewer)).items)[0] ?? null;
  const [withPics, nextPic] = await Promise.all([withPictures(dbx, items), next ? withPictures(dbx, [next]) : Promise.resolve([])]);
  return { next: nextPic[0] ?? null, week: withPics, goingOut: scheduled(items).length };
}

export interface WaitingLook {
  picture: string | null;
  networks: string[];
  subject: string | null;
  preheader: string | null;
}

export async function waitingLooks(dbx: DbOrTx, items: readonly WaitingItem[]): Promise<Map<string, WaitingLook>> {
  const postIds = items.filter((i) => i.kind === "post").map((i) => i.id);
  const campaignIds = items.filter((i) => i.kind === "campaign").map((i) => i.id);
  const pageIds = items.filter((i) => i.kind === "page").map((i) => i.id);
  const [pics, nets, looks, pagePics] = await Promise.all([postPictures(dbx, postIds), postNetworks(dbx, postIds), campaignLooks(dbx, campaignIds), pagePictures(dbx, pageIds)]);
  const out = new Map<string, WaitingLook>();
  for (const i of items) {
    const look = looks.get(i.id);
    out.set(`${i.kind}:${i.id}`, {
      picture: i.kind === "post" ? pics.get(i.id) ?? null : i.kind === "page" ? pagePics.get(i.id) ?? null : i.kind === "campaign" ? look?.picture ?? null : null,
      networks: i.kind === "post" ? nets.get(i.id) ?? [] : i.kind === "campaign" ? ["email"] : [],
      subject: i.kind === "campaign" ? look?.subject ?? null : null,
      preheader: i.kind === "campaign" ? look?.preheader || null : null,
    });
  }
  // The cover of the version it asked for.
  const covers = await blogPostFaces(dbx, items.filter((i) => i.kind === "blog_post" && i.id !== "settings").map((i) => i.id));
  for (const [key, face] of Object.entries(covers)) if (face.picture && out.has(key)) out.set(key, { ...out.get(key)!, picture: face.picture });
  return out;
}

async function pagePictures(dbx: DbOrTx, pageIds: readonly string[]): Promise<Map<string, string>> {
  if (!pageIds.length) return new Map();
  const rows = await dbx.select({ pageId: pageVersions.pageId, number: pageVersions.number, document: pageVersions.document }).from(pageVersions).where(inArray(pageVersions.pageId, [...pageIds]));
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if ((newest.get(r.pageId)?.number ?? -1) < r.number) newest.set(r.pageId, r);
  const out = new Map<string, string>();
  for (const [id, r] of newest) {
    const picture = firstPicture(r.document) ?? (r.document.settings?.image || null);
    if (picture) out.set(id, picture);
  }
  return out;
}

/** Opens are "at least"; shares are of what was delivered. */
export interface SendCard {
  campaignId: string;
  name: string;
  startedAt: Date | null;
  tracked: boolean;
  delivered: number;
  clicked: { n: number; share: number | null };
  opened: { n: number; share: number | null };
}

export async function lastSends(dbx: DbOrTx, limit = 3): Promise<SendCard[]> {
  const lines = await campaignsSideBySide(dbx, limit);
  return Promise.all(
    lines.map(async (l) => {
      const o = await outcomesWhere(dbx, sql`campaign_id = ${l.campaignId}`);
      return {
        campaignId: l.campaignId,
        name: l.name,
        startedAt: l.startedAt,
        tracked: l.tracked,
        delivered: o.delivered.n,
        clicked: { n: o.clicked.n, share: o.clicked.share },
        opened: { n: o.opened.n, share: o.opened.share },
      };
    }),
  );
}
