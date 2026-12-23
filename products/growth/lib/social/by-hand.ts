import { composeEmail } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { and, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { readerCompany } from "@/lib/campaigns/reader";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { images, posts, postTargets, socialAccounts, users, videos } from "@/lib/db/schema";
import { imagePath } from "@/lib/design/images";
import { contentEmailBrand } from "@/lib/design/palette";
import { mailConfigured, sendMail } from "@/lib/email/transport";
import { enqueueJob } from "@/lib/jobs/service";
import { defaultSender, fromLine } from "@/lib/mail/senders";
import { growthTags } from "@/lib/mail/tags";
import { managerIds, tellManagers, tellPerson } from "@/lib/notifications/tell";
import { NETWORKS } from "./networks";
import type { NetworkId, Rendition } from "./networks/types";
import { settle } from "./publish";
import { READS_FIGURES_BY_LINK, serviceOfAccount } from "./services";
import { BY_HAND } from "./words";

/**
 * Nothing leaves Growth for it: its person is told at the post's time and marks it posted. Only a person marks it.
 * Figures are read only where the link names the network's own post and the account's posting service reads it.
 */

async function peopleFor(dbx: DbOrTx, post: { ownerId: string | null }): Promise<string[]> {
  return post.ownerId ? [post.ownerId] : managerIds(dbx);
}

export const lineHref = (postId: string, accountId: string) => `/posts/${postId}#by-hand-${accountId}`;

/** In place of a send, fenced on the attempt that claimed the line. The person is told once. */
export async function dueByHand(db: Db, post: { id: string; name: string; ownerId: string | null }, t: { postId: string; accountId: string; attempts: number; network: NetworkId }, account: { handle: string; networkLabel: string }, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [done] = await tx
      .update(postTargets)
      .set({ state: "by_hand", route: "manual", leaseUntil: null, nextAttemptAt: null, failure: null, failureDetail: null })
      .where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.state, "publishing"), eq(postTargets.attempts, t.attempts)))
      .returning({ a: postTargets.accountId });
    if (!done) return;
    const notice = { topic: "asks" as const, tone: "warning" as const, title: `${BY_HAND.due(`${account.networkLabel}, ${account.handle}`)}: ${post.name}`, body: BY_HAND.dueBody, href: lineHref(post.id, t.accountId), groupKey: `by_hand:${post.id}:${t.accountId}` };
    if (post.ownerId) await tellPerson(tx, post.ownerId, notice);
    else await tellManagers(tx, notice);
    await writeAudit(tx, { actor: { type: "system" }, action: "post.due_by_hand", targetType: "post", targetId: post.id, meta: { network: t.network } });
    await enqueueJob(tx, "social.by_hand_mail", { postId: post.id, accountId: t.accountId }, { idempotencyKey: `social.by_hand_mail:${post.id}:${t.accountId}`, runAt: now });
  });
}

export interface CopyPart {
  label: string;
  value: string;
}

/** In the order the network asks for it. Its page and its reminder mail give the same. */
export function copyParts(line: { rendition: Pick<Rendition, "text" | "title" | "comment" | "parts" | "document"> | null; text: string; network: NetworkId; place: string | null; link: string | null }): CopyPart[] {
  const title = line.rendition?.title ?? null;
  return [
    title ? { label: "Title", value: title } : null,
    line.place ? (NETWORKS[line.network].limits.place === "board" ? { label: "Board", value: line.place } : { label: "Subreddit", value: `r/${line.place}` }) : null,
    // A thread is posted as replies, one under the other.
    ...(line.rendition?.parts?.length
      ? [line.rendition.text, ...line.rendition.parts.map((x) => x.text)].map((value, i, all) => ({ label: `Part ${i + 1} of ${all.length}${i ? ", as a reply to the one before" : ""}`, value }))
      : [{ label: "Words", value: line.rendition?.text ?? line.text }]),
    line.rendition?.document ? { label: "Document title", value: line.rendition.document.title } : null,
    line.link ? { label: "Link", value: line.link } : null,
    // Nothing sends it for a line posted by hand: posted under it by hand too.
    line.rendition?.comment?.text ? { label: "First comment", value: line.rendition.comment.text } : null,
  ].filter((p): p is CopyPart => !!p);
}

export const videoFileHref = (videoId: string) => `/api/social/videos/${videoId}/file?download=1`;

/** As its frozen rendition names it, not the library's video of the moment. */
export function byHandVideo(post: { frozen: unknown; video: { id: string; name: string } | null }, accountId: string): Array<{ href: string; name: string; alt: string }> {
  const v = ((post.frozen ?? {}) as Record<string, Rendition>)[accountId]?.video;
  if (!v) return [];
  const name = post.video?.id === v.videoId && post.video.name ? post.video.name : "video";
  return [{ href: videoFileHref(v.videoId), name: `${name}.mp4`, alt: v.alt }];
}

export const documentFileHref = (documentId: string) => `/api/social/documents/${documentId}/file`;

export function byHandDocument(post: { frozen: unknown }, accountId: string): Array<{ href: string; name: string; title: string }> {
  const d = ((post.frozen ?? {}) as Record<string, Rendition>)[accountId]?.document;
  return d ? [{ href: documentFileHref(d.documentId), name: `${d.name}.pdf`, title: d.title }] : [];
}

export const pictureFile = (i: number, name: string) => `picture-${i + 1}${name.slice(name.lastIndexOf("."))}`;

/** In the post's order; one that is gone is left out. */
async function picturesOf(dbx: DbOrTx, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await dbx.select({ id: images.id, name: images.name }).from(images).where(inArray(images.id, [...ids]));
  return ids.map((id) => rows.find((r) => r.id === id)?.name).filter((n): n is string => !!n);
}

export function byHandMail(input: { company: string; accent: string | null; logoUrl: string | null; post: string; where: string; parts: readonly CopyPart[]; pictures: ReadonlyArray<{ name: string; url: string }>; video?: { name: string; url: string } | null; document?: { name: string; url: string } | null; url: string }): { subject: string; html: string; text: string } {
  const subject = `${BY_HAND.due(input.where)}: ${input.post}`;
  const { html, text } = composeEmail({
    brand: resolveEmailBrand({ name: input.company, accent: input.accent, logoUrl: input.logoUrl }, contentEmailBrand(input.company)),
    preheader: BY_HAND.dueBody,
    title: subject,
    body: [
      BY_HAND.dueBody,
      ...input.parts.flatMap((p) => [{ heading: p.label }, { quote: p.value }]),
      ...(input.pictures.length ? [{ heading: "Pictures" }, { rows: input.pictures.map((p) => [p.name, "Download", p.url] as const) }] : []),
      ...(input.video ? [{ heading: "Video" }, { rows: [[input.video.name, "Download", input.video.url] as const] }] : []),
      ...(input.document ? [{ heading: "PDF" }, { rows: [[input.document.name, "Download", input.document.url] as const] }] : []),
    ],
    action: { url: input.url, label: "Open its page", fallbackLabel: LINK_FALLBACK },
    footer: [`You get this because a post of ${input.company} is to be posted by hand at this time, and you post it.`],
  });
  return { subject, html, text };
}

/** Nothing when no mail is set up. */
export async function runByHandMail(db: Db, postId: string, accountId: string): Promise<"sent" | "skipped"> {
  const [row] = await db.select({ p: posts, t: postTargets, a: socialAccounts }).from(postTargets).innerJoin(posts, eq(posts.id, postTargets.postId)).innerJoin(socialAccounts, eq(socialAccounts.id, postTargets.accountId)).where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId))).limit(1);
  if (!row || row.t.state !== "by_hand") return "skipped";
  const sender = await defaultSender(db);
  if (!(await mailConfigured()) || !sender || sender.archivedAt) return "skipped";
  const to = await peopleFor(db, row.p);
  const people = to.length ? await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, to)) : [];
  const company = await readerCompany(db);
  const label = row.a.network === "other" && typeof row.a.config.networkName === "string" ? row.a.config.networkName : NETWORKS[row.a.network].label;
  const base = env().BASE_URL.replace(/\/$/, "");
  const rendition = ((row.p.frozen ?? {}) as Record<string, Rendition>)[accountId] ?? null;
  const parts = copyParts({ rendition, text: row.p.text, network: row.a.network, place: typeof row.a.config.place === "string" && row.a.config.place ? row.a.config.place : null, link: row.p.link?.url ?? null });
  const names = await picturesOf(db, [...row.p.media, ...row.p.thread.flatMap((x) => x.media)].map((m) => m.image_id));
  const pictures = names.map((name, i) => ({ name: pictureFile(i, name), url: `${base}${imagePath(name)}` }));
  const frozenVideo = rendition?.video ?? null;
  const [lib] = frozenVideo ? await db.select({ id: videos.id, name: videos.name }).from(videos).where(eq(videos.id, frozenVideo.videoId)).limit(1) : [];
  const [video] = byHandVideo({ frozen: row.p.frozen, video: lib ?? null }, accountId).map((v) => ({ name: v.name, url: `${base}${v.href}` }));
  const [document] = byHandDocument(row.p, accountId).map((d) => ({ name: d.name, url: `${base}${d.href}` }));
  const mail = byHandMail({ company: company.name, accent: company.accent, logoUrl: company.logoUrl, post: row.p.name, where: `${label}, ${row.a.handle}`, parts, pictures, video: video ?? null, document: document ?? null, url: `${base}${lineHref(postId, accountId)}` });
  for (const p of people) {
    if (!p.email) continue;
    await sendMail({ ...mail, to: p.email, from: fromLine(sender), emailType: "post_by_hand", tags: growthTags("post_by_hand", { post_id: postId }), idempotencyKey: `growth:by-hand:${postId}:${accountId}:${p.id}` });
  }
  return "sent";
}

/**
 * Null where it cannot be read from the address (Instagram's, Facebook's and Threads' links name no id the services
 * read figures by).
 */
export function remoteIdFromUrl(network: NetworkId, url: string): string | null {
  const m = (re: RegExp) => re.exec(url)?.[1] ?? null;
  if (network === "x") return m(/(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/);
  if (network === "youtube") return m(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{6,})/);
  if (network === "tiktok") return m(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d+)/);
  if (network === "pinterest") return m(/pinterest\.[a-z.]+\/pin\/(\d+)/);
  if (network === "reddit") return m(/reddit\.com\/(?:r\/[^/]+\/)?comments\/(\w+)/);
  if (network === "linkedin") return m(/(urn:li:(?:share|ugcPost|activity):\d+)/);
  return null;
}

/** Never an assistant. */
export async function markPostedByHand(db: Db, by: User, postId: string, accountId: string, input: { url?: unknown; via: "screen" | "tool" }, now: Date = new Date()): Promise<Refused | { figures: boolean }> {
  if (by.kind === "agent") return { error: BY_HAND.refuse.agent };
  // A tool call may be the person's own assistant, so it is refused whoever's connection it is.
  if (input.via === "tool") return { error: BY_HAND.refuse.tool(lineHref(postId, accountId)) };
  const [row] = await db.select({ p: posts, t: postTargets, a: socialAccounts }).from(postTargets).innerJoin(posts, eq(posts.id, postTargets.postId)).innerJoin(socialAccounts, eq(socialAccounts.id, postTargets.accountId)).where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId))).limit(1);
  if (!row || row.t.state !== "by_hand") return { error: BY_HAND.refuse.notDue };
  if (row.p.ownerId ? row.p.ownerId !== by.id : !canManage(by)) return { error: BY_HAND.refuse.who };
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (url && !/^https:\/\/\S+$/.test(url)) return { error: BY_HAND.refuse.link };
  const remoteId = url ? remoteIdFromUrl(row.t.network, url) : null;
  const figures = !!remoteId && row.a.route === "service" && READS_FIGURES_BY_LINK[serviceOfAccount(row.a)] && NETWORKS[row.t.network].limits.figures.length > 0;
  await db.transaction(async (tx) => {
    const [done] = await tx
      .update(postTargets)
      .set({ state: "published", remoteUrl: url || null, remoteId, publishedAt: now, markedBy: by.id, markedAt: now, figuresNextAt: figures ? new Date(now.getTime() + 3_600_000) : null, failure: null, failureDetail: null })
      .where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId), eq(postTargets.state, "by_hand")))
      .returning({ a: postTargets.accountId });
    if (!done) return;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.posted_by_hand", targetType: "post", targetId: postId, meta: { network: row.t.network, link: !!url } });
    await settle(tx, postId, now);
  });
  return { figures };
}
