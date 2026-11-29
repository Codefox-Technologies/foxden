/**
 * Mail to a person (design §9, §11.3): a share's link to the address it is bound to, a
 * verification code, Settings' test message, a member's notice at once (`notice`: a
 * mention, a suggestion to review...) and their daily digest (`digest`: built by
 * lib/notifications/digest.ts), through Resend while `email()` (lib/config/env.ts) is set
 * (lib/outsiders/email.ts). Kinds `library.deliver.email.*`. A room's own mail (invitations, alerts) is
 * ./rooms.ts's.
 *
 * - What must not lie readable in the job queue (a link's token, a code) arrives sealed and is opened
 *   only here (`share-mail`, lib/outsiders/secrets.ts). One that no longer opens (the app's secret
 *   changed) is given up on at once: the share is made again, the code asked for again.
 * - A mail whose reason has gone is not sent: a share revoked or withdrawn before its mail left, a code
 *   used, replaced or expired; a notice whose person was switched off, no longer wants its topic at once,
 *   or can no longer read its page (or reach it through its share), and one first tried more than
 *   `LIBRARY_NOTICE_STALE_HOURS` after it happened (the lane was off: it is no longer news); an entry in a
 *   digest that its person can no longer reach (lib/notifications/digest.ts). The summary of what waits
 *   (`waiting.summary`, lib/waiting/summary.ts) is written when it is sent, from what its person may open then, and
 *   not sent when nothing waits any more.
 * - The job's id is Resend's idempotency key, so a retry is never a second mail; a digest's is
 *   `digest:<person>:<local date>`.
 *
 * Its periodic task sweeps what is a day past its end: codes, visits, rate-limit attempts.
 */
import { formatDate } from "@codefox/shared/format";
import { and, eq } from "drizzle-orm";
import { env, shareSettings, togetherSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { pages, shareCodes, shares, users } from "@/lib/db/schema";
import { choicesFor } from "@/lib/notifications/choices";
import { composeDigest, DIGEST_KIND } from "@/lib/notifications/digest";
import { shareReaches } from "@/lib/notifications/notify";
import { topicOf } from "@/lib/notifications/topics";
import { getPage } from "@/lib/pages/queries";
import { liveSummary } from "@/lib/waiting/words";
import { codeMail, noticeMail, sendMail, shareMail, testMail, type Mail } from "@/lib/outsiders/email";
import { sweepAttempts } from "@/lib/outsiders/ratelimit";
import { openFromMail } from "@/lib/outsiders/secrets";
import { sweepVisits } from "@/lib/outsiders/session";
import { sweepCodes } from "@/lib/outsiders/verify";
import { organisationName } from "@/lib/rooms/rooms";
import { shareState } from "@/lib/shares/share";
import { shareLink } from "@/lib/shares/write";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

function opened(sealed: unknown, what: string): string | null {
  try {
    return openFromMail(str(sealed));
  } catch {
    console.error(`[deliver] email: a sealed ${what} did not open (the app's secret changed?), so it is not sent`);
    return null;
  }
}

/** The kinds this module delivers, sending through `apiUrl` (Resend's own unless a test names a stand-in). */
export function emailHandlers(opts: { apiUrl?: string } = {}): DeliveryHandlers {
  const send = (mail: Mail, jobId: string) => sendMail(mail, { apiUrl: opts.apiUrl, idempotencyKey: jobId });

  const share: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ share: shares, title: pages.title, sharer: users.name })
      .from(shares)
      .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
      .innerJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
      .where(and(eq(shares.id, str(payload.shareId)), eq(shares.organisationId, organisationId)));
    if (!row || row.share.kind !== "email" || shareState(row.share) !== "live") return;
    const token = opened(payload.sealed, "share link");
    if (!token) return;
    await send(
      shareMail({ to: row.share.email!, sharer: row.sharer, title: row.title, organisation: await organisationName(db, organisationId), link: shareLink(token), expires: row.share.expiresAt ? formatDate(row.share.expiresAt) : null }),
      job.id,
    );
  };

  const code: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ email: shareCodes.email, usedAt: shareCodes.usedAt, expiresAt: shareCodes.expiresAt, title: pages.title })
      .from(shareCodes)
      .innerJoin(shares, and(eq(shares.organisationId, shareCodes.organisationId), eq(shares.id, shareCodes.shareId)))
      .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
      .where(and(eq(shareCodes.id, str(payload.codeId)), eq(shareCodes.organisationId, organisationId)));
    if (!row || row.usedAt || row.expiresAt <= new Date()) return;
    const value = opened(payload.sealed, "code");
    if (!value) return;
    await send(codeMail({ to: row.email, code: value, title: row.title, organisation: await organisationName(db, organisationId), minutes: Math.round(shareSettings().codeTtlMs / 60_000) }), job.id);
  };

  const test: DeliveryJob = async (payload, { db, job }) => {
    const to = str(payload.to);
    if (!to) return;
    await send(testMail({ to, organisation: await organisationName(db, str(payload.organisationId)) }), job.id);
  };

  const notice: DeliveryJob = async (payload, { db, job }) => {
    if (job.attempts <= 1 && Date.now() - Date.parse(str(payload.at)) > togetherSettings().noticeStaleMs)
      return void console.info(`[deliver] email: a notice from ${str(payload.at)} was first tried too late to be news, so it is not sent`);
    const organisationId = str(payload.organisationId);
    const [user] = await db.select().from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, str(payload.userId))));
    if (!user || user.deactivatedAt || user.kind !== "person") return;
    // §7.5 again, at sending: the page, or the share it was reached through, may have gone since.
    const viewer = { id: user.id, organisationId, role: user.role };
    const pageId = str(payload.pageId) || undefined;
    const shareId = str(payload.shareId);
    if (shareId ? !(await shareReaches(db, viewer, shareId, pageId)) : pageId && !(await getPage(db, viewer, pageId))) return;
    // Their choice again: someone who switched this topic's mail off since does not get it.
    const topic = topicOf(str(payload.kind));
    if (topic && (await choicesFor(db, user, topic)).email === "off") return;
    const base = env().BASE_URL.replace(/\/+$/, "");
    if (str(payload.kind) === "waiting.summary") {
      const live = await liveSummary(db, viewer);
      if (!live) return;
      const body = [...live.spaces.map((s) => s.line), ...(live.oldest.length ? ["", "Waiting longest:", ...live.oldest.map((o) => `- ${o.line}`)] : [])].join("\n");
      return void (await send(noticeMail({ to: user.email, title: live.title, body, link: `${base}${str(payload.href)}`, organisation: await organisationName(db, organisationId), settings: `${base}/settings#settings-notifications` }), job.id));
    }
    await send(
      noticeMail({ to: user.email, title: str(payload.title), body: typeof payload.body === "string" ? payload.body : null, link: `${base}${str(payload.href)}`, organisation: await organisationName(db, organisationId), settings: `${base}/settings#settings-notifications` }),
      job.id,
    );
  };

  const digest: DeliveryJob = async (payload, { db }) => {
    const made = await composeDigest(db, { organisationId: str(payload.organisationId), userId: str(payload.userId), date: str(payload.date) });
    if (made.mail) await sendMail(made.mail, { apiUrl: opts.apiUrl, idempotencyKey: `digest:${str(payload.userId)}:${str(payload.date)}` });
    await made.done();
  };

  return {
    jobs: { "library.deliver.email.share": share, "library.deliver.email.code": code, "library.deliver.email.test": test, "library.deliver.email.notice": notice, [DIGEST_KIND]: digest },
    periodic: [
      {
        name: "outsiders-sweep",
        everyMs: 3_600_000,
        run: async (db) => {
          await sweepCodes(db);
          await sweepVisits(db);
          await sweepAttempts(db);
        },
      },
    ],
  };
}

const handlers = emailHandlers();
export const jobs: DeliveryHandlers["jobs"] = handlers.jobs;
export const periodic: DeliveryHandlers["periodic"] = handlers.periodic;
