import { escapeHtml } from "@codefox/shared/email/html.ts";
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, formSignups, guideFiles, guideRequests, guides, pageDomains, pages, type GuideVia } from "@/lib/db/schema";
import { confirmSignup } from "@/lib/forms/signup";
import { confirmToken } from "@/lib/forms/tokens";
import { livePostAddress } from "@/lib/blog/showing";
import { OWN_IMAGE } from "@/lib/design/document";
import { nudgeFennec } from "@/lib/fennec/report";
import { pageSite } from "@/lib/pages/context";
import { growthHost } from "@/lib/pages/domains";
import type { PageDocument } from "@/lib/pages/document";
import { pageAddress } from "@/lib/pages/pages";
import { headerHtml, pageShell, renderNotice, type PageContext } from "@/lib/pages/render";
import type { GuideFileRow } from "./files";
import { readDownloadToken } from "./tokens";
import { fileWords, GUIDE_DOWNLOAD_COPY, GUIDE_REQUEST_LIMITS } from "./words";

/**
 * `GET` counts nothing, so a mail scanner that opens the link is not a download; the button `POST`s, which counts
 * one. A link never works for an archived guide, and leads back only to a live page, never to an address from the
 * request itself.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export function downloadUrlOf(via: Pick<GuideVia, "kind" | "host">, token: string): string {
  // From the company's site or Growth's own address, Growth's.
  const own = via.host !== growthHost() && (via.kind === "page" || via.kind === "post") && /^[a-z0-9.-]+$/.test(via.host);
  return own ? `https://${via.host}/d/${token}` : `${env().BASE_URL.replace(/\/+$/, "")}/d/${token}`;
}

export type DownloadView =
  | { state: "ready"; requestId: string; by: "email" | "page"; guide: { id: string; title: string; cover: string }; file: Pick<GuideFileRow, "id" | "name" | "type" | "bytes" | "objectKey"> }
  | { state: "expired" | "too_often"; back: string | null };

/** Only while that page or post is live. */
async function backOf(dbx: DbOrTx, via: GuideVia): Promise<string | null> {
  if (via.kind === "post" && via.id) return livePostAddress(dbx, via.id);
  if (via.kind !== "page" || !via.id) return null;
  const [row] = await dbx
    .select({ page: { slug: pages.slug, isHome: pages.isHome }, host: pageDomains.host })
    .from(pages)
    .leftJoin(pageDomains, and(eq(pageDomains.id, pages.domainId), isNull(pageDomains.removedAt)))
    .where(and(eq(pages.id, via.id), isNull(pages.archivedAt), isNotNull(pages.liveVersionId)))
    .limit(1);
  return row ? pageAddress(row.page, row.host ? { host: row.host } : null) : null;
}

/** Reading it changes nothing. */
export async function readDownload(dbx: DbOrTx, token: string, now: Date = new Date()): Promise<DownloadView> {
  const read = readDownloadToken(token);
  if (!read) return { state: "expired", back: null };
  const { requestId, by } = read;
  const [row] = await dbx
    .select({ r: guideRequests, guide: { id: guides.id, title: guides.title, cover: guides.cover, archivedAt: guides.archivedAt }, file: { id: guideFiles.id, name: guideFiles.name, type: guideFiles.type, bytes: guideFiles.bytes, objectKey: guideFiles.objectKey } })
    .from(guideRequests)
    .innerJoin(guides, eq(guides.id, guideRequests.guideId))
    .innerJoin(guideFiles, eq(guideFiles.id, guides.fileId))
    .where(eq(guideRequests.id, requestId))
    .limit(1);
  if (!row) return { state: "expired", back: null };
  const from = row.r.lastMailedAt ?? row.r.createdAt;
  if (row.guide.archivedAt || now.getTime() - from.getTime() > GUIDE_REQUEST_LIMITS.linkDays * DAY_MS) return { state: "expired", back: await backOf(dbx, row.r.via) };
  if (by === "page" ? row.r.pageDownloads >= GUIDE_REQUEST_LIMITS.pageDownloads : row.r.downloads >= GUIDE_REQUEST_LIMITS.downloads) return { state: "too_often", back: await backOf(dbx, row.r.via) };
  return { state: "ready", requestId, by, guide: { id: row.guide.id, title: row.guide.title, cover: row.guide.cover }, file: row.file };
}

/** True when it was this request's first; null once its downloads are used (two at once never make one too many). */
export async function countDownload(db: Db, requestId: string, now: Date = new Date(), by: "email" | "page" = "email"): Promise<{ first: boolean } | null> {
  const counted = await db.transaction(async (tx) => {
    const [before] = await tx.select({ first: guideRequests.firstDownloadAt }).from(guideRequests).where(eq(guideRequests.id, requestId)).for("update").limit(1);
    if (!before) return null;
    // The page's link proves nothing: only the emailed link's first download is the person's own, which fills their
    // contact and tells Fennec.
    const proves = by === "email";
    // Each link on a counter of its own: the page's five never use the emailed link's fifty.
    const [row] = await tx
      .update(guideRequests)
      .set(
        proves
          ? { downloads: sql`${guideRequests.downloads} + 1`, lastDownloadAt: now, firstDownloadAt: sql`coalesce(${guideRequests.firstDownloadAt}, ${now.toISOString()}::timestamptz)` }
          : { pageDownloads: sql`${guideRequests.pageDownloads} + 1`, lastDownloadAt: now },
      )
      .where(and(eq(guideRequests.id, requestId), proves ? lt(guideRequests.downloads, GUIDE_REQUEST_LIMITS.downloads) : lt(guideRequests.pageDownloads, GUIDE_REQUEST_LIMITS.pageDownloads)))
      .returning({ downloads: guideRequests.downloads, contactId: guideRequests.contactId, answers: guideRequests.answers });
    if (!row) return null;
    const first = proves && before.first === null;
    if (first) {
      await fillFromRequest(tx, row.contactId, row.answers);
      await tx.update(guideRequests).set({ answers: {} }).where(eq(guideRequests.id, requestId));
      const [c] = await tx.select({ fennec: contacts.fennecContactId }).from(contacts).where(eq(contacts.id, row.contactId)).limit(1);
      if (c?.fennec) await nudgeFennec(tx, `download:${requestId}`);
    }
    return { first };
  });
  if (counted?.first) await joinByDownload(db, requestId, now);
  return counted;
}

/**
 * The first download from the guide's own email proves the address, so it confirms the sign-up the request made.
 * Never for the page's own link, for a guide that asks separately, or for a person who had said no.
 */
/** An unsubscribe on the do-not-mail list, or any of the sign-up's topics left. Read at the moment it matters. */
export async function saidNo(dbx: DbOrTx, signupId: string): Promise<boolean> {
  const rows = (await dbx.execute(sql`
    SELECT EXISTS (SELECT 1 FROM suppressions x WHERE x.normalized_email = c.normalized_email AND x.reason = 'unsubscribed' AND x.removed_at IS NULL)
        OR EXISTS (SELECT 1 FROM subscriptions u WHERE u.contact_id = c.id AND u.state = 'unsubscribed' AND u.topic_id = ANY (s.topic_ids)) AS no
    FROM form_signups s JOIN contacts c ON c.id = s.contact_id WHERE s.id = ${signupId}`)) as unknown as Array<{ no: boolean }>;
  return Boolean(rows[0]?.no);
}

async function joinByDownload(db: Db, requestId: string, now: Date): Promise<void> {
  const [row] = await db
    .select({ signupId: guideRequests.signupId, ask: guides.newsletterAsk, state: formSignups.state, expiresAt: formSignups.expiresAt })
    .from(guideRequests)
    .innerJoin(guides, eq(guides.id, guideRequests.guideId))
    .innerJoin(formSignups, eq(formSignups.id, guideRequests.signupId))
    .where(eq(guideRequests.id, requestId))
    .limit(1);
  if (!row?.signupId || row.ask === "box" || row.state !== "pending" || !row.expiresAt) return;
  // They say yes only with the email's own button, never by downloading.
  if (await saidNo(db, row.signupId)) return;
  await confirmSignup(db, confirmToken(row.signupId, row.expiresAt.getTime()), now, { via: "guide_download" });
}

/**
 * Only into what the contact has empty (a visitor never overwrites what the company holds), and never into a contact
 * Fennec manages.
 */
async function fillFromRequest(tx: DbOrTx, contactId: string, answers: Record<string, string>): Promise<void> {
  if (Object.keys(answers).length === 0) return;
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
  if (!c || c.managedBy === "fennec") return;
  const fill = {
    ...(c.firstName?.trim() || !answers.first_name ? {} : { firstName: answers.first_name }),
    ...(c.lastName?.trim() || !answers.last_name ? {} : { lastName: answers.last_name }),
    ...(c.company?.trim() || !answers.company ? {} : { company: answers.company }),
  };
  if (Object.keys(fill).length) await tx.update(contacts).set({ ...fill, updatedAt: new Date() }).where(eq(contacts.id, contactId));
}

const LOOK: PageDocument = {
  version: 1,
  blocks: [],
  settings: { title: "", description: "", image: "", icon: "", index: false, language: "en", width: "standard", background: "white", accent: "brand", type: "sans", header: { show: true }, footer: { words: "", privacyUrl: "", address: false } },
};

const STYLE =
  ".gp-download{padding-top:48px;padding-bottom:80px}.gp-download .gp-form-card{display:grid;gap:20px;align-items:center}" +
  ".gp-download .gp-figure img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px}" +
  ".gp-download .gp-fine{margin-top:6px}.gp-download form{margin-top:18px}" +
  "@media (min-width:640px){.gp-download .gp-form-card.gp-has-cover{grid-template-columns:220px 1fr}}" +
  ".gp-download>.gp-fine{margin-top:12px}.gp-download a{color:var(--gp-link)}";

async function contextFor(db: Db, address: string, title: string): Promise<PageContext> {
  const site = await pageSite(db);
  return { name: title, company: site.company, companyAccent: site.companyAccent, baseUrl: site.baseUrl, address, pageId: "", forms: {}, pampasOrigin: null };
}

function documentOf(page: PageContext, title: string, inner: string): string {
  return pageShell({
    doc: LOOK,
    page,
    title: page.company.name ? `${title}, ${page.company.name}` : title,
    description: "",
    image: null,
    index: false,
    body: `${headerHtml(LOOK, page)}\n<main class="gp-main"><div class="gp-wrap gp-download">${inner}</div></main>`,
    script: false,
    frames: false,
    captchaScript: null,
    extraStyle: STYLE,
  }).html;
}

export async function downloadPageHtml(db: Db, view: Extract<DownloadView, { state: "ready" }>, address: string, token: string): Promise<string> {
  const e = escapeHtml;
  const page = await contextFor(db, address, view.guide.title);
  const cover = view.guide.cover && OWN_IMAGE.test(view.guide.cover) ? `<div class="gp-figure"><img src="${e(view.guide.cover)}" alt="" decoding="async"></div>` : "";
  return documentOf(
    page,
    view.guide.title,
    `<div class="gp-form-card${cover ? " gp-has-cover" : ""}">${cover}<div><h1 class="gp-h2">${e(view.guide.title)}</h1><p class="gp-fine">${e(fileWords(view.file.type, view.file.bytes))}</p>` +
      `<form method="post" action="/d/${e(token)}"><button class="gp-button" type="submit">${e(GUIDE_DOWNLOAD_COPY.button)}</button></form></div></div>`,
  );
}

export async function downloadNoticeHtml(db: Db, address: string, words: { title: string; body: string }, back: string | null = null): Promise<string> {
  const page = await contextFor(db, address, words.title);
  if (!back || !/^https?:\/\//i.test(back)) return renderNotice(page, words).html;
  return renderNotice(page, { title: words.title, body: GUIDE_DOWNLOAD_COPY.askAgainAt }, { link: { href: back, words: back.replace(/^https?:\/\//i, "") } }).html;
}
