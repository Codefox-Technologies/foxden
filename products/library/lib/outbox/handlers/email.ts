/**
 * What must not lie readable in the job queue (a link's token, a code) arrives sealed and is opened only
 * here. A mail whose reason has gone (a share revoked, a code used, a person switched off) is not sent.
 * The job's id is Resend's idempotency key, so a retry is never a second mail.
 */
import { formatDate } from "@codefox/shared/format";
import { and, eq } from "drizzle-orm";
import { env, shareSettings, togetherSettings } from "@/lib/config/env";
import { pages, shareCodes, shares, users } from "@/lib/db/schema";
import { DIGEST_KIND, type DigestEntry } from "@/lib/notifications/digest";
import { notify } from "@/lib/notifications/notify";
import { TOPIC_SPECS } from "@/lib/notifications/topics";
import { NOTIFICATION_SETTINGS_HREF } from "@/lib/notifications/words";
import { codeMail, digestMail, noticeMail, sendMail, shareMail, type DigestGroup, type Mail } from "@/lib/outsiders/email";
import { sweepAttempts } from "@/lib/outsiders/ratelimit";
import { openFromMail } from "@/lib/outsiders/secrets";
import { sweepVisits } from "@/lib/outsiders/session";
import { sweepDoor } from "@/lib/door/session";
import { sweepCodes } from "@/lib/outsiders/verify";
import { organisationName } from "@/lib/rooms/rooms";
import { shareState } from "@/lib/shares/share";
import { shareLink } from "@/lib/shares/write";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const base = () => env().BASE_URL.replace(/\/+$/, "");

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

  const share: DeliveryJob = async (payload, { db, job, lastAttempt }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ share: shares, title: pages.title, sharer: users.name })
      .from(shares)
      .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
      .innerJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
      .where(and(eq(shares.id, str(payload.shareId)), eq(shares.organisationId, organisationId)));
    if (!row || row.share.kind !== "email" || shareState(row.share) !== "live") return;
    const failed = () =>
      notify(db, [
        {
          organisationId,
          userId: row.share.createdBy,
          kind: "share.mail-failed",
          title: `The link to ${row.title} did not reach ${row.share.email}`,
          body: "The mail could not be sent. Check the address, then share the page with them again.",
          href: `/p/${row.share.pageId}`,
          pageId: row.share.pageId,
        },
      ]);
    const token = opened(payload.sealed, "share link");
    if (!token) return void (await failed());
    try {
      await send(
        shareMail({ to: row.share.email!, sharer: row.sharer, title: row.title, organisation: await organisationName(db, organisationId), link: shareLink(token), expires: row.share.expiresAt ? formatDate(row.share.expiresAt) : null }),
        job.id,
      );
    } catch (err) {
      if (lastAttempt) await failed();
      throw err;
    }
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

  // A notice at once, one generic mail for every kind: the notice as it was written, and one link to it. A notice
  // first tried more than `LIBRARY_NOTICE_STALE_HOURS` after it happened (the lane was off) is no longer news.
  const notice: DeliveryJob = async (payload, { db, job }) => {
    if (job.attempts <= 1 && Date.now() - Date.parse(str(payload.at)) > togetherSettings().noticeStaleMs)
      return void console.info(`[deliver] email: a notice from ${str(payload.at)} was first tried too late to be news, so it is not sent`);
    const [user] = await db.select().from(users).where(eq(users.id, str(payload.userId)));
    if (!user || user.deactivatedAt || user.kind !== "person") return;
    await send(
      noticeMail({ to: user.email, title: str(payload.title), body: typeof payload.body === "string" ? payload.body : null, link: `${base()}${str(payload.href)}`, organisation: await organisationName(db, user.organisationId), settings: `${base()}${NOTIFICATION_SETTINGS_HREF}` }),
      job.id,
    );
  };

  // One person's digest (./digest.ts took what was owed and queued this, one job each): their notices by topic.
  const digest: DeliveryJob = async (payload, { db, job }) => {
    const [user] = await db.select().from(users).where(eq(users.id, str(payload.userId)));
    if (!user || user.deactivatedAt || user.kind !== "person") return;
    const groups = new Map<string, DigestGroup>();
    const entries = (Array.isArray(payload.entries) ? payload.entries : []) as DigestEntry[];
    for (const e of entries) {
      const name = TOPIC_SPECS.find((t) => t.id === e.topic)?.label ?? "Vulpes";
      const group = groups.get(name) ?? { name, entries: [] };
      group.entries.push({ title: e.title, body: e.body, link: `${base()}${e.href ?? "/"}` });
      groups.set(name, group);
    }
    if (!groups.size) return;
    const { digestHour, defaultTimeZone } = togetherSettings();
    await send(
      digestMail({ to: user.email, organisation: await organisationName(db, user.organisationId), groups: [...groups.values()], total: Number(payload.total) || entries.length, inbox: `${base()}/inbox`, settings: `${base()}${NOTIFICATION_SETTINGS_HREF}`, schedule: { digestHour, timeZone: defaultTimeZone } }),
      job.id,
    );
  };

  return {
    jobs: { "library.deliver.email.share": share, "library.deliver.email.code": code, "library.deliver.email.test": async () => {}, "library.deliver.email.notice": notice, [DIGEST_KIND]: digest },
    periodic: [
      {
        name: "outsiders-sweep",
        everyMs: 3_600_000,
        run: async (db) => {
          await sweepCodes(db);
          await sweepVisits(db);
          await sweepAttempts(db);
          await sweepDoor(db);
        },
      },
    ],
  };
}

const handlers = emailHandlers();
export const jobs: DeliveryHandlers["jobs"] = handlers.jobs;
export const periodic: DeliveryHandlers["periodic"] = handlers.periodic;
