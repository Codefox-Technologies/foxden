import { desc, eq, isNull, or } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, posts, testimonials } from "@/lib/db/schema";
import { listPages, pageView } from "@/lib/pages/pages";
import { pageTexts, type PageDocument } from "@/lib/pages/document";
import { getPost } from "@/lib/social/posts";
import { emailLinks, emailText, withoutQuotes } from "./text";
import { SOURCE_REFUSE } from "./words";
import { wordsKeyOf } from "@/lib/feedback/testimonials";

/**
 * Read by Growth directly (the team's own records, no presence). Nothing of a source is kept on a draft but its id,
 * title and time.
 */
export interface GrowthSource {
  id: string;
  kind: string;
  title: string;
  at: string | null;
  text: string;
  links: string[];
  /** The team's own words: links and figures count as given. Outside words (an idea) are screened as a customer's. */
  trusted: boolean;
  address?: string | null;
}

type Reader = (dbx: DbOrTx, viewer: User, ref: string) => Promise<GrowthSource | null>;

const READERS = new Map<string, Reader>();

export function registerSource(kind: string, reader: Reader): void {
  READERS.set(kind, reader);
}

const SOURCE_ID = /^growth:([a-z]+)\/([A-Za-z0-9_-]{1,64})$/;

export function parseSourceId(id: unknown): { kind: string; ref: string } | null {
  const m = typeof id === "string" ? SOURCE_ID.exec(id) : null;
  return m && READERS.has(m[1]!) ? { kind: m[1]!, ref: m[2]! } : null;
}

export async function readSource(dbx: DbOrTx, viewer: User, id: unknown): Promise<Refused | GrowthSource> {
  const parsed = parseSourceId(id);
  if (!parsed) return { error: SOURCE_REFUSE.notSource };
  const read = await READERS.get(parsed.kind)!(dbx, viewer, parsed.ref);
  return read ?? { error: SOURCE_REFUSE.notSource };
}

/** A testimonial's words reach a draft only as agreed, placed by code. */
export function pageWordsWithoutQuotes(doc: PageDocument): string {
  return pageTexts({ ...doc, blocks: doc.blocks.filter((b) => !(b.type === "quote" && b.testimonialId)) }).join("\n");
}

registerSource("campaign", async (dbx, _viewer, ref) => {
  const [c] = await dbx.select({ id: campaigns.id, name: campaigns.name, subject: campaigns.subject, state: campaigns.state, frozen: campaigns.frozen, finishedAt: campaigns.finishedAt }).from(campaigns).where(eq(campaigns.id, ref)).limit(1);
  if (!c || c.state !== "sent" || !c.frozen) return null;
  const doc = withoutQuotes(c.frozen.document);
  return { id: `growth:campaign/${c.id}`, kind: "campaign", title: c.name, at: c.finishedAt?.toISOString() ?? null, text: emailText(doc, c.frozen.subject ?? c.subject), links: emailLinks(doc), trusted: true };
});

registerSource("page", async (dbx, _viewer, ref) => {
  const v = await pageView(dbx, ref);
  if (!v || !v.live || v.page.archivedAt) return null;
  const doc = v.live.document;
  const links = [v.address, ...doc.blocks.flatMap((b) => (b.type === "button" && /^https:/i.test(b.href) ? [b.href] : b.type === "hero" && /^https:/i.test(b.button.href) ? [b.button.href] : []))];
  return { id: `growth:page/${v.page.id}`, kind: "page", title: v.live.name || v.page.name, at: null, text: pageWordsWithoutQuotes(doc), links, trusted: true, address: v.address };
});

registerSource("post", async (dbx, viewer, ref) => {
  const p = await getPost(dbx, viewer, ref);
  if (!p) return null;
  // A customer's words placed in the post never pass as the post's own: they reach a draft only as agreed, placed by
  // code.
  const keys = (await dbx.select({ key: testimonials.wordsKey }).from(testimonials)).map((t) => t.key).filter((k) => k.split(" ").length >= 3);
  const own = (text: string) =>
    text
      .split(/\n+/)
      .filter((line) => {
        const k = wordsKeyOf(line);
        return !keys.some((key) => k.includes(key));
      })
      .join("\n");
  const text = [p.text, ...Object.values(p.versions).map((v) => v?.text ?? "")].map(own).filter(Boolean).join("\n\n");
  return { id: `growth:post/${p.id}`, kind: "post", title: p.name, at: (p.publishAt ?? p.createdAt)?.toISOString() ?? null, text, links: p.link ? [p.link.url] : [], trusted: true };
});

export async function growthSources(dbx: DbOrTx, viewer: User, opts: { q?: string; limit?: number } = {}): Promise<Array<{ id: string; kind: "campaign" | "page" | "post"; title: string; at: string | null }>> {
  const limit = opts.limit ?? 20;
  const q = (opts.q ?? "").trim().toLowerCase();
  const [sent, live, earlier] = await Promise.all([
    dbx.select({ id: campaigns.id, name: campaigns.name, at: campaigns.finishedAt }).from(campaigns).where(eq(campaigns.state, "sent")).orderBy(desc(campaigns.finishedAt)).limit(50),
    listPages(dbx, { state: "live", limit: 50 }),
    dbx
      .select({ id: posts.id, name: posts.name, at: posts.updatedAt })
      .from(posts)
      .where(or(isNull(posts.ownerId), eq(posts.ownerId, viewer.id)))
      .orderBy(desc(posts.updatedAt))
      .limit(50),
  ]);
  const all = [
    ...sent.map((c) => ({ id: `growth:campaign/${c.id}`, kind: "campaign" as const, title: c.name, at: c.at?.toISOString() ?? null })),
    ...live.map((p) => ({ id: `growth:page/${p.page.id}`, kind: "page" as const, title: p.live?.name || p.page.name, at: null })),
    ...earlier.map((p) => ({ id: `growth:post/${p.id}`, kind: "post" as const, title: p.name, at: p.at?.toISOString() ?? null })),
  ];
  return all.filter((s) => !q || s.title.toLowerCase().includes(q)).slice(0, limit);
}

export async function livePageAddresses(dbx: DbOrTx): Promise<string[]> {
  return (await listPages(dbx, { state: "live", limit: 200 })).map((p) => p.address);
}

export async function seriesPosts(dbx: DbOrTx, seriesId: string, limit = 3): Promise<Array<{ id: string; text: string; accountIds: string[]; at: Date | null; ownerId: string | null }>> {
  return dbx
    .select({ id: posts.id, text: posts.text, accountIds: posts.accountIds, at: posts.publishAt, ownerId: posts.ownerId })
    .from(posts)
    .where(eq(posts.seriesId, seriesId))
    .orderBy(desc(posts.publishAt), desc(posts.createdAt))
    .limit(limit);
}
