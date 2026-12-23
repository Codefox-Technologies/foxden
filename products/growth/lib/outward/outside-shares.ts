import { and, desc, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import type { Stopper } from "@/lib/audit/write";
import { unpublishPost, unschedulePost } from "@/lib/blog/publish";
import { getDb } from "@/lib/db/client";
import { blogPosts, emailArchives, pages, posts, postShareLinks, resultsShares, sites, siteSurveys, surveys, topics, users } from "@/lib/db/schema";
import { turnOffArchive } from "@/lib/emails/archive";
import { turnOffSurveyLink } from "@/lib/feedback/link";
import { turnOffSiteSurvey } from "@/lib/feedback/site-surveys";
import { unpublishPage } from "@/lib/pages/publish";
import { revokeShare } from "@/lib/results-share/shares";
import { turnOffLink } from "@/lib/social/share-links";

/**
 * What Swift has open to people outside, for Foxden Admin's "Shared outside" page. A sign-up form is not here: Pampas
 * lists and closes it. Nor is anything sent to one person (a preferences page, a download, a testimonial's page):
 * those are theirs, not a share.
 */

const total = sql<number>`count(*) over ()::int`;
const iso = (at: Date | null) => at?.toISOString() ?? null;
const name = (words: string) => words.trim().slice(0, 300) || null;

export async function readOutsideShares(limit: number): Promise<OutsideSharesRead> {
  const db = getDb();
  const now = new Date();
  const lists = await Promise.all([
    db.select({ id: pages.id, title: pages.name, by: users.name, since: pages.publishedAt, total }).from(pages).leftJoin(users, eq(users.id, pages.publishedBy))
      .where(and(isNotNull(pages.liveVersionId), isNull(pages.archivedAt))).orderBy(desc(pages.publishedAt), desc(pages.id)).limit(limit)
      .then((rows) => rows.map((r) => ({ ...r, kind: "public_page" as const, until: null, manage: `/pages/${r.id}` }))),
    db.select({ id: blogPosts.id, title: blogPosts.headline, by: users.name, since: blogPosts.publishedAt, total }).from(blogPosts).leftJoin(users, eq(users.id, blogPosts.publishedBy))
      .where(and(isNotNull(blogPosts.liveVersionId), isNull(blogPosts.archivedAt))).orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id)).limit(limit)
      .then((rows) => rows.map((r) => ({ ...r, kind: "public_page" as const, until: null, manage: `/blog/${r.id}` }))),
    // An archive keeps who changed it last, not who turned it on, so nobody is named.
    db.select({ id: topics.id, title: topics.name, since: emailArchives.turnedOnAt, total }).from(emailArchives).innerJoin(topics, eq(topics.id, emailArchives.topicId))
      .where(and(eq(emailArchives.isOn, true), isNull(topics.archivedAt))).orderBy(desc(emailArchives.turnedOnAt), desc(topics.id)).limit(limit)
      .then((rows) => rows.map((r) => ({ ...r, title: `${r.title}: past emails`, by: null, kind: "public_page" as const, until: null, manage: "/campaigns?archive=1" }))),
    db.select({ id: surveys.id, title: surveys.name, by: users.name, since: surveys.linkOnAt, total }).from(surveys).leftJoin(users, eq(users.id, surveys.linkOnBy))
      .where(and(isNotNull(surveys.linkOnAt), isNull(surveys.archivedAt), ne(surveys.kind, "pampas"))).orderBy(desc(surveys.linkOnAt), desc(surveys.id)).limit(limit)
      .then((rows) => rows.map((r) => ({ ...r, kind: "public_form" as const, until: null, manage: "/reviews" }))),
    db.select({ id: siteSurveys.id, survey: surveys.name, site: sites.name, siteId: sites.id, by: users.name, since: siteSurveys.onAt, until: siteSurveys.endsAt, total }).from(siteSurveys).innerJoin(surveys, eq(surveys.id, siteSurveys.surveyId)).innerJoin(sites, eq(sites.id, siteSurveys.siteId)).leftJoin(users, eq(users.id, siteSurveys.onBy))
      .where(and(isNotNull(siteSurveys.onAt), or(isNull(siteSurveys.endsAt), gt(siteSurveys.endsAt, now)), isNull(siteSurveys.archivedAt), isNull(surveys.archivedAt), ne(surveys.kind, "pampas"), isNull(sites.archivedAt), isNull(sites.switchedOffAt)))
      .orderBy(desc(siteSurveys.onAt), desc(siteSurveys.id)).limit(limit)
      .then((rows) => rows.map(({ survey, site, siteId, ...r }) => ({ ...r, title: `${survey} on ${site}`, kind: "public_form" as const, manage: `/sites/${siteId}` }))),
    db.select({ id: resultsShares.id, title: resultsShares.name, by: users.name, since: resultsShares.releasedAt, until: resultsShares.endsAt, total }).from(resultsShares).leftJoin(users, eq(users.id, resultsShares.createdBy))
      .where(and(eq(resultsShares.state, "live"), or(isNull(resultsShares.endsAt), gt(resultsShares.endsAt, now)))).orderBy(desc(resultsShares.releasedAt), desc(resultsShares.id)).limit(limit)
      .then((rows) => rows.map((r) => ({ ...r, kind: "page_link" as const, manage: "/results/reports" }))),
    // A post on a person's own account is theirs, so it has no name here.
    db.select({ id: postShareLinks.id, title: sql<string>`case when ${posts.ownerId} is null then ${posts.name} else '' end`, by: users.name, since: postShareLinks.releasedAt, until: postShareLinks.endsAt, postId: posts.id, total }).from(postShareLinks).innerJoin(posts, eq(posts.id, postShareLinks.postId)).leftJoin(users, eq(users.id, postShareLinks.createdBy))
      .where(and(eq(postShareLinks.state, "live"), gt(postShareLinks.endsAt, now))).orderBy(desc(postShareLinks.releasedAt), desc(postShareLinks.id)).limit(limit)
      .then((rows) => rows.map(({ postId, ...r }) => ({ ...r, kind: "page_link" as const, manage: `/posts/${postId}#share` }))),
  ]);
  const entries = lists.flat().sort((a, b) => (b.since?.getTime() ?? 0) - (a.since?.getTime() ?? 0)).slice(0, limit)
    .map((r): OutsideShare => ({ id: r.id, kind: r.kind, title: name(r.title), sharedBy: r.by, people: null, since: iso(r.since), until: iso(r.until), manage: r.manage }));
  return { entries, total: lists.reduce((n, list) => n + (list[0]?.total ?? 0), 0) };
}

/**
 * Stop one thing because an Owner pressed Stop in Admin; stopping is never held. Admin has checked that they are an
 * Owner, so their level here is not asked. Logged as their Swift account, or as Swift itself when they have none.
 */
export async function stopOutsideShare(stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  const db = getDb();
  const [owner] = await db.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${stop.by.email}`, eq(users.kind, "person"))).limit(1);
  const by: Stopper = owner ?? null;
  const changed = (done: { error: string } | { changed: boolean }) => "changed" in done && done.changed;
  const did = (stopped: boolean): OutsideShareOutcome => (stopped ? "stopped" : "already");
  switch (`${stop.kind}:${stop.id.split("_")[0]}`) {
    case "public_page:pag": return did(changed(await unpublishPage(db, by, stop.id)));
    case "public_page:bpo": {
      // An update waiting for its time would put the post back up by itself.
      const stopped = changed(await unpublishPost(db, by, stop.id));
      if (stopped) await unschedulePost(db, by, stop.id);
      return did(stopped);
    }
    case "public_page:top": return did(await turnOffArchive(db, by, stop.id));
    case "public_form:svy": return did(changed(await turnOffSurveyLink(db, by, stop.id)));
    case "public_form:ssv": return did(changed(await turnOffSiteSurvey(db, by, stop.id)));
    case "page_link:rsh": {
      const [live] = await db.select({ id: resultsShares.id }).from(resultsShares).where(and(eq(resultsShares.id, stop.id), eq(resultsShares.state, "live"))).limit(1);
      if (live) await revokeShare(db, by, stop.id);
      return did(!!live);
    }
    case "page_link:psl": {
      const [found] = await db.select({ link: postShareLinks, post: { id: posts.id, name: posts.name } }).from(postShareLinks).innerJoin(posts, eq(posts.id, postShareLinks.postId))
        .where(and(eq(postShareLinks.id, stop.id), eq(postShareLinks.state, "live"))).limit(1);
      return did(!!found && (await turnOffLink(db, by, found.link, found.post)));
    }
    default: return "refused";
  }
}
