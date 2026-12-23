import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import type { DbOrTx } from "@/lib/db/client";
import { archiveEntries, campaigns, emailArchives, forms, mentions, topics } from "@/lib/db/schema";
import { versionOf } from "@/lib/campaigns/versions";
import type { Frozen } from "@/lib/campaigns/freeze";
import { publicBase } from "@/lib/campaigns/tokens";
import type { EmailDocument } from "@/lib/design/document";
import { compileHtml, wordsText } from "@/lib/design/html";
import { renderEmail, type MergeValues } from "@/lib/design/render";
import { testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import type { Variant } from "@/lib/db/schema";

/**
 * The public archive as a visitor reads it. Every copy is drawn from the campaign's frozen design as the page is
 * asked for, with no reader: merge fields draw their fallback, links go where they were written, and the reader's
 * asks, the email-only blocks and the blocks shown by a condition are left out. Nothing personal is ever stored or
 * drawn.
 */

export const ARCHIVE_LIMITS = { segmentFloor: 50, page: 20, feed: 20, pages: 500 } as const;

const NOBODY: MergeValues = { first_name: null, last_name: null, company: null, email: null, attributes: {} };

export const archiveDay = (at: Date): string => at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const archiveUrl = (slug: string, baseUrl?: string): string => `${publicBase(baseUrl)}/e/${slug}`;
export const entryUrl = (archiveSlug: string, entrySlug: string, baseUrl?: string): string => `${archiveUrl(archiveSlug, baseUrl)}/${entrySlug}`;
export const bareAddress = (url: string): string => url.replace(/^https?:\/\//, "");

/** Fixed when it first shows. */
export function entrySlugOf(subject: string, finishedAt: Date): string {
  const day = finishedAt.toISOString().slice(0, 10);
  const words = subject
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return words ? `${day}-${words}` : day;
}

export interface ArchivedCampaign {
  id: string;
  frozen: Frozen;
  testWinner: Variant | null;
  finishedAt: Date;
}

/** The version that went to the rest: the winner of a test, or A (every campaign with no test). */
export const shownVersion = (c: Pick<ArchivedCampaign, "frozen" | "testWinner">) => versionOf(c.frozen, c.frozen.subjectTest ? (c.testWinner ?? "a") : null);

/**
 * The document with every quote that may not be shown now left out: a customer's who may not be quoted now, and a
 * mention's whose words listening no longer keeps. A sent email stays as sent for the people it reached; the archive
 * goes on showing to new people, so it shows only what Growth still keeps.
 */
export async function quotableNow(dbx: DbOrTx, doc: EmailDocument): Promise<EmailDocument> {
  const ids = [...new Set(doc.blocks.flatMap((b) => (b.type === "quote" && b.testimonialId ? [b.testimonialId] : [])))];
  const mentionIds = [...new Set(doc.blocks.flatMap((b) => (b.type === "quote" && b.mentionId ? [b.mentionId] : [])))];
  if (!ids.length && !mentionIds.length) return doc;
  const byId = ids.length ? await testimonialsById(dbx, ids) : new Map();
  const kept = new Set(
    mentionIds.length ? (await dbx.select({ id: mentions.id }).from(mentions).where(and(inArray(mentions.id, mentionIds), isNotNull(mentions.words)))).map((m) => m.id) : [],
  );
  return {
    ...doc,
    blocks: doc.blocks.filter(
      (b) => !(b.type === "quote" && ((b.testimonialId && !testimonialUse(byId.get(b.testimonialId) ?? null).ok) || (b.mentionId && !kept.has(b.mentionId)))),
    ),
  };
}

export interface ArchivePlace {
  topic: string;
  archiveSlug: string;
  signUpUrl: string | null;
}

export async function renderArchiveCopy(dbx: DbOrTx, c: ArchivedCampaign, place: ArchivePlace, baseUrl?: string): Promise<{ html: string; text: string; subject: string }> {
  const version = shownVersion(c);
  return renderArchiveDocument(dbx, version.document, version.subject, c.frozen.company, place, c.finishedAt, baseUrl);
}

/** Drawn for nobody. */
export async function renderArchiveDocument(
  dbx: DbOrTx,
  document: EmailDocument,
  subject: string,
  company: { name: string; address: string | null; logoUrl: string | null; accent: string | null },
  place: ArchivePlace,
  sentOn: Date,
  baseUrl?: string,
): Promise<{ html: string; text: string; subject: string }> {
  const doc = await quotableNow(dbx, document);
  const { html, text } = renderEmail(doc, {
    companyAccent: company.accent,
    company: { name: company.name, address: company.address, logoUrl: company.logoUrl },
    baseUrl: publicBase(baseUrl),
    unsubscribeUrl: "",
    values: NOBODY,
    subject,
    place: "archive",
    archive: { topic: place.topic, sentOn: archiveDay(sentOn), indexUrl: archiveUrl(place.archiveSlug, baseUrl), signUpUrl: place.signUpUrl },
  });
  return { html, text, subject };
}

/** A merge field's fallback stands for its value. */
function textsOf(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { type?: string; text?: string; attrs?: { fallback?: string }; content?: unknown[] };
  if (n.type === "text") return [n.text ?? ""];
  if (n.type === "mergeField") return [n.attrs?.fallback ?? ""];
  return (n.content ?? []).flatMap(textsOf);
}

export function previewLine(c: Pick<ArchivedCampaign, "frozen" | "testWinner">): string {
  const doc = shownVersion(c).document;
  if (doc.settings.preheader) return doc.settings.preheader;
  for (const b of doc.blocks) {
    if (b.show) continue;
    // Each merge field drawn as its fallback, never its token.
    const words = b.type === "text" ? textsOf(b.content).join(" ") : b.type === "html" ? wordsText(compileHtml(b.html).nodes, { merge: (f) => f.fallback, alts: false }) : "";
    if (words?.trim()) return words.trim().replace(/\s+/g, " ").slice(0, 160);
  }
  return "";
}

/** A block with no condition. */
export function firstPicture(c: Pick<ArchivedCampaign, "frozen" | "testWinner">): { src: string; alt: string } | null {
  for (const b of shownVersion(c).document.blocks) {
    if (b.show || b.type !== "image") continue;
    if (/^(https:\/\/|\/(?!\/))/.test(b.src)) return { src: b.src, alt: b.alt };
  }
  return null;
}

/** None when it is off, or its topic is archived. */
export async function liveArchive(dbx: DbOrTx, slug: string) {
  const [row] = await dbx
    .select({ archive: emailArchives, topic: { id: topics.id, name: topics.name, description: topics.description } })
    .from(emailArchives)
    .innerJoin(topics, eq(topics.id, emailArchives.topicId))
    .where(and(eq(emailArchives.slug, slug), eq(emailArchives.isOn, true), isNull(topics.archivedAt)))
    .limit(1);
  return row ?? null;
}

/** One that takes sign-ups and offers its topic, or none. */
export async function signUpUrlOf(dbx: DbOrTx, archive: { formId: string | null; topicId: string }, baseUrl?: string): Promise<string | null> {
  if (!archive.formId) return null;
  const [f] = await dbx
    .select({ key: forms.publicKey })
    .from(forms)
    .where(and(eq(forms.id, archive.formId), isNull(forms.archivedAt), isNull(forms.switchedOffAt), sql`${archive.topicId} = ANY(${forms.topicIds})`))
    .limit(1);
  return f ? `${publicBase(baseUrl)}/s/${f.key}` : null;
}

async function shownEntries(dbx: DbOrTx, topicId: string, limit: number, offset: number) {
  return dbx
    .select({ slug: archiveEntries.slug, shownAt: archiveEntries.shownAt, id: campaigns.id, frozen: campaigns.frozen, testWinner: campaigns.testWinner, finishedAt: campaigns.finishedAt })
    .from(archiveEntries)
    .innerJoin(campaigns, eq(campaigns.id, archiveEntries.campaignId))
    .where(and(eq(archiveEntries.topicId, topicId), eq(archiveEntries.state, "shown")))
    .orderBy(desc(campaigns.finishedAt), desc(archiveEntries.campaignId))
    .limit(limit)
    .offset(offset);
}

export interface ArchiveIndex {
  topic: { id: string; name: string; description: string | null };
  slug: string;
  searchEngines: boolean;
  signUpUrl: string | null;
  feedUrl: string;
  entries: Array<{ subject: string; day: string; preview: string; href: string; picture: { src: string; alt: string } | null }>;
  page: number;
  more: boolean;
}

export async function archiveIndex(dbx: DbOrTx, slug: string, page = 1, baseUrl?: string): Promise<ArchiveIndex | null> {
  const live = await liveArchive(dbx, slug);
  if (!live) return null;
  const p = Math.min(ARCHIVE_LIMITS.pages, Math.max(1, Math.floor(page) || 1));
  const rows = await shownEntries(dbx, live.topic.id, ARCHIVE_LIMITS.page + 1, (p - 1) * ARCHIVE_LIMITS.page);
  return {
    topic: live.topic,
    slug,
    searchEngines: live.archive.searchEngines,
    signUpUrl: await signUpUrlOf(dbx, live.archive, baseUrl),
    feedUrl: `${archiveUrl(slug, baseUrl)}/feed.xml`,
    entries: rows.slice(0, ARCHIVE_LIMITS.page).flatMap((r) =>
      r.frozen && r.finishedAt ? [{ subject: shownVersion({ frozen: r.frozen, testWinner: r.testWinner }).subject, day: archiveDay(r.finishedAt), preview: previewLine({ frozen: r.frozen, testWinner: r.testWinner }), href: `/e/${slug}/${r.slug}`, picture: firstPicture({ frozen: r.frozen, testWinner: r.testWinner }) }] : [],
    ),
    page: p,
    more: rows.length > ARCHIVE_LIMITS.page,
  };
}

/** None when it does not show. */
export async function archivePage(dbx: DbOrTx, slug: string, entrySlug: string, baseUrl?: string): Promise<{ html: string; searchEngines: boolean } | null> {
  const live = await liveArchive(dbx, slug);
  if (!live) return null;
  const [row] = await dbx
    .select({ id: campaigns.id, frozen: campaigns.frozen, testWinner: campaigns.testWinner, finishedAt: campaigns.finishedAt })
    .from(archiveEntries)
    .innerJoin(campaigns, eq(campaigns.id, archiveEntries.campaignId))
    .where(and(eq(archiveEntries.topicId, live.topic.id), eq(archiveEntries.slug, entrySlug), eq(archiveEntries.state, "shown")))
    .limit(1);
  if (!row?.frozen || !row.finishedAt) return null;
  const copy = await renderArchiveCopy(dbx, { id: row.id, frozen: row.frozen, testWinner: row.testWinner, finishedAt: row.finishedAt }, { topic: live.topic.name, archiveSlug: slug, signUpUrl: await signUpUrlOf(dbx, live.archive, baseUrl) }, baseUrl);
  return { html: copy.html, searchEngines: live.archive.searchEngines };
}

const xml = (s: string) => escapeHtml(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

export async function archiveFeed(dbx: DbOrTx, slug: string, companyName: string, baseUrl?: string): Promise<{ body: string; etag: string; lastModified: Date | null; searchEngines: boolean } | null> {
  const live = await liveArchive(dbx, slug);
  if (!live) return null;
  const rows = await shownEntries(dbx, live.topic.id, ARCHIVE_LIMITS.feed, 0);
  const link = archiveUrl(slug, baseUrl);
  const items = rows.flatMap((r) => {
    if (!r.frozen || !r.finishedAt) return [];
    const c = { frozen: r.frozen, testWinner: r.testWinner };
    return [
      `<item><title>${xml(shownVersion(c).subject)}</title><link>${xml(`${link}/${r.slug}`)}</link><guid isPermaLink="false">urn:growth-email:${xml(r.id)}</guid><pubDate>${r.finishedAt.toUTCString()}</pubDate><description>${xml(previewLine(c))}</description></item>`,
    ];
  });
  const lastModified = rows.reduce<Date | null>((m, r) => (r.finishedAt && (!m || r.finishedAt > m) ? r.finishedAt : m), live.archive.updatedAt);
  const description = live.topic.description?.trim() || `Emails ${companyName} sent to ${live.topic.name}`;
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>` +
    `<title>${xml(`${live.topic.name}: ${companyName}`)}</title><link>${xml(link)}</link><description>${xml(description)}</description><language>en</language>` +
    `<atom:link href="${xml(`${link}/feed.xml`)}" rel="self" type="application/rss+xml"/>` +
    (lastModified ? `<lastBuildDate>${lastModified.toUTCString()}</lastBuildDate>` : "") +
    `${items.join("")}</channel></rss>\n`;
  return { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`, lastModified, searchEngines: live.archive.searchEngines };
}

/** Only archives that let search engines in. */
export async function archiveSitemapEntries(dbx: DbOrTx, baseUrl?: string): Promise<Array<{ loc: string; lastmod: Date | null }>> {
  const rows = await dbx
    .select({ archiveSlug: emailArchives.slug, entrySlug: archiveEntries.slug, finishedAt: campaigns.finishedAt })
    .from(emailArchives)
    .innerJoin(topics, eq(topics.id, emailArchives.topicId))
    .leftJoin(archiveEntries, and(eq(archiveEntries.topicId, emailArchives.topicId), eq(archiveEntries.state, "shown")))
    .leftJoin(campaigns, eq(campaigns.id, archiveEntries.campaignId))
    .where(and(eq(emailArchives.isOn, true), eq(emailArchives.searchEngines, true), isNull(topics.archivedAt)))
    .limit(5000);
  const out = new Map<string, Date | null>();
  for (const r of rows) {
    const index = archiveUrl(r.archiveSlug, baseUrl);
    if (!out.has(index)) out.set(index, null);
    if (r.entrySlug) {
      out.set(`${index}/${r.entrySlug}`, r.finishedAt);
      const latest = out.get(index);
      if (r.finishedAt && (!latest || r.finishedAt > latest)) out.set(index, r.finishedAt);
    }
  }
  return [...out].map(([loc, lastmod]) => ({ loc, lastmod }));
}
