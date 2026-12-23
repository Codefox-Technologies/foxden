import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { resultsReportRecipients, resultsReports, resultsReportSends, resultsShares, users } from "@/lib/db/schema";
import { queuePost } from "@/lib/destinations/posts";
import { deliveryAvailable } from "@/lib/delivery/router";
import { mailConfigured, sendMail } from "@/lib/email/transport";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { defaultSender, fromLine, senderOf } from "@/lib/mail/senders";
import { growthTags } from "@/lib/mail/tags";
import { tellPerson } from "@/lib/notifications/tell";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { companyBrand } from "@/lib/settings/workspace";
import { shareLink } from "@/lib/results-share/shares";
import { reportFigures } from "./figures";
import { reportMail, reportPostLines, type ReportFigures } from "./mail";
import { openStop, type RecipientRow, type ReportRow } from "./reports";
import { nextSendAt, periodBefore, periodBeforePeriod, whenWords, type Period } from "./schedule";
import { REPORT_REFUSE, REPORT_SECTIONS, REPORT_WORDS } from "./words";
import { linkFor } from "@/lib/reports/links";
import { mailedReports, type MailedReport } from "@/lib/reports/mailed";
import { reportPerson } from "@/lib/reports/riders";

/**
 * Sending a Results mail. The send claims its period in `results_report_sends` first, so a retry or a second worker
 * never sends twice; each recipient's mail has its own stop link and retry key. With no mail service the period is
 * recorded "not sent", and the channels still post. After a pause or an outage a mail catches up only the one period
 * just ended.
 */

export const REPORT_DUE = { everyMs: 5 * 60_000, takeOverMs: 5 * 60_000 } as const;

export async function runReportsDue(db: Db, now = new Date()): Promise<number> {
  const due = and(eq(resultsReports.state, "on"), lte(resultsReports.nextAt, now));
  const rows = await db.select({ id: resultsReports.id }).from(resultsReports).where(due);
  let queued = 0;
  for (const { id } of rows) {
    const claimed = await db.transaction(async (tx) => {
      // Another worker or an edit may have moved the schedule since the scan.
      const [r] = await tx.select().from(resultsReports).where(and(eq(resultsReports.id, id), due)).for("update");
      if (!r?.nextAt) return false;
      // A local week or month can be shorter than a fixed number of hours.
      const at = nextSendAt(r, r.nextAt) <= now ? now : r.nextAt;
      const period = periodBefore(r, at);
      await enqueueJob(tx, "results.report_send", { reportId: r.id, periodKey: period.key, at: at.toISOString() }, { idempotencyKey: `results.report_send:${r.id}:${period.key}` });
      await tx.update(resultsReports).set({ nextAt: nextSendAt(r, now) }).where(eq(resultsReports.id, id));
      return true;
    });
    if (claimed) queued++;
  }
  return queued;
}

export async function runReportsDueJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await runReportsDue(db, now).catch((err: unknown) => console.error("results: finding due mails failed", err));
  await enqueueNextRun(db, "results.reports_due", jobId, new Date(now.getTime() + REPORT_DUE.everyMs));
}

export async function enqueueReportsDueOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "results.reports_due", `results.reports_due:boot:${new Date().toISOString().slice(0, 13)}`);
}

interface Built {
  company: string;
  accent: string | null;
  logoUrl: string | null;
  from: string;
  replyTo: string | null;
}

async function building(db: Db, r: ReportRow): Promise<Built | null> {
  const chosen = r.senderId ? await senderOf(db, r.senderId) : null;
  const sender = chosen && !chosen.archivedAt ? chosen : await defaultSender(db);
  if (!sender || sender.archivedAt) return null;
  const brand = await companyBrand();
  return { company: await companyName(db), accent: brand?.accent ?? null, logoUrl: brand?.logoUrl && /^https:\/\//i.test(brand.logoUrl) ? brand.logoUrl : null, from: fromLine(sender), replyTo: sender.replyTo ?? null };
}

/** The saved reports a mail carries this period, each with its CSV link (one a report and period, the same on a retry). */
type Riders = { reports: Array<MailedReport & { csvUrl: string }>; notes: string[] };
async function ridersFor(db: Db, r: ReportRow, period: Period, now: Date): Promise<Riders> {
  const got = await mailedReports(db, r, period, now);
  const base = env().BASE_URL;
  const reports: Riders["reports"] = [];
  for (const m of got.reports) reports.push({ ...m, csvUrl: `${base}/r/csv/${await linkFor(db, r.id, m.id, period, now, r.parts[m.id]!.fp)}` });
  return { reports, notes: got.notes };
}

/** One reader's mail: its variant (revenue only for a member who may see it), its button and its stop link. */
async function mailFor(db: Db, r: ReportRow, rcpt: RecipientRow, figures: ReportFigures, built: Built, addedBy: string, riders: Riders = { reports: [], notes: [] }) {
  const stop = openStop(rcpt);
  if (!stop) return null;
  const base = env().BASE_URL;
  const member = rcpt.kind === "member" ? await reportPerson(db, rcpt.userId) : null;
  if (rcpt.kind === "member" && !member) return null;
  const revenue = !!member && (await mayReadRevenue(db, member));
  const [share] = r.shareId ? await db.select().from(resultsShares).where(and(eq(resultsShares.id, r.shareId), eq(resultsShares.state, "live"))) : [];
  const shareUrl = share ? shareLink(base, share) : null;
  const button = member ? { url: `${base}/results/website`, label: REPORT_WORDS.open } : shareUrl ? { url: shareUrl, label: REPORT_WORDS.openShare } : null;
  const to = member ? member.email : rcpt.address;
  if (!to) return null;
  // A saved report over revenue or ads goes only to a member who may see revenue, as the revenue section does.
  const reports = riders.reports.filter((m) => !m.manager || revenue);
  const mail = reportMail({ company: built.company, accent: built.accent, logoUrl: built.logoUrl, name: r.name, figures, revenue, when: whenWords(r), addedBy, button, stopUrl: `${base}/r/stop/${stop}`, reports, reportNotes: riders.notes });
  return { to, mail };
}

/** Send one mail for one period, once. */
export async function runReportSend(payload: Record<string, unknown>, db: Db = getDb(), now = new Date()): Promise<void> {
  const reportId = String(payload.reportId ?? "");
  const periodKey = String(payload.periodKey ?? "");
  const [r] = await db.select().from(resultsReports).where(eq(resultsReports.id, reportId));
  if (!r || r.state !== "on") return;
  const at = typeof payload.at === "string" ? new Date(payload.at) : now;
  const period: Period = periodBefore(r, at);
  // A change of frequency supersedes a job queued for the old schedule.
  if (period.key !== periodKey) return;
  // Claim the period. A claim still "sending" after REPORT_DUE.takeOverMs belongs to a run that failed or died: take it
  // over (each mail's own key and each post's period ref keep a second try from sending twice). A fresh one may still be
  // sending: throw, so the job is tried again later rather than marked done with the period unsent.
  const claimed = await db
    .insert(resultsReportSends)
    .values({ reportId, periodKey, state: "sending", at: now })
    .onConflictDoUpdate({
      target: [resultsReportSends.reportId, resultsReportSends.periodKey],
      set: { at: now },
      setWhere: sql`${resultsReportSends.state} = 'sending' AND ${resultsReportSends.at} < ${new Date(now.getTime() - REPORT_DUE.takeOverMs).toISOString()}::timestamptz`,
    })
    .returning({ key: resultsReportSends.periodKey });
  if (!claimed.length) {
    const [held] = await db.select({ state: resultsReportSends.state }).from(resultsReportSends).where(and(eq(resultsReportSends.reportId, reportId), eq(resultsReportSends.periodKey, periodKey)));
    if (held?.state === "sending") throw new Error(`results: the ${periodKey} mail of ${reportId} is being sent by another run; try again later`);
    return;
  }
  // Funnels are retired: such a mail says so on its page, and nothing is sent.
  if (!r.reportIds.length && !r.sections.some((s) => (REPORT_SECTIONS as readonly string[]).includes(s))) {
    await db.update(resultsReportSends).set({ state: "not_sent", reason: "nothing_left" }).where(and(eq(resultsReportSends.reportId, reportId), eq(resultsReportSends.periodKey, periodKey)));
    return;
  }
  const figures = await reportFigures(db, r, period, periodBeforePeriod(r, period), now);
  // Only the released recipients: those a tool added wait with its change.
  const rcpts = await db.select().from(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, reportId), isNull(resultsReportRecipients.removedAt), eq(resultsReportRecipients.pending, false)));
  const makers = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
  let sent = 0;
  let failed = 0;
  let posts = 0;
  // The channels post whatever the mail service is.
  const post = reportPostLines(r.name, figures);
  const company = await companyName(db);
  for (const c of rcpts.filter((x) => x.kind === "destination")) {
    const message = { lines: [post.summary, ...post.lines], footer: `${company}, Results by email`, data: { report: r.name, period: periodKey, lines: post.lines } };
    const queued = await queuePost(db, { destinationId: c.destinationId!, source: "report", eventType: "growth.results.report", summary: post.summary, message, by: r.createdBy, eventRef: `results_report:${reportId}:${periodKey}` }, now);
    // A post an earlier try of this period queued counts as this period's.
    if ("postId" in queued || queued.skipped === "repeat") posts++;
  }
  const people = rcpts.filter((x) => x.kind !== "destination");
  const built = await building(db, r);
  const configured = await mailConfigured();
  if (!configured || !built) {
    await db.update(resultsReportSends).set({ state: "not_sent", reason: !configured ? "no_mail_service" : "no_sender", posts }).where(and(eq(resultsReportSends.reportId, reportId), eq(resultsReportSends.periodKey, periodKey)));
    return;
  }
  const riders = await ridersFor(db, r, period, now);
  for (const rcpt of people) {
    const one = await mailFor(db, r, rcpt, figures, built, makers.get(rcpt.addedBy ?? r.createdBy ?? "") ?? "a colleague", riders);
    if (!one) continue;
    try {
      await sendMail({
        ...one.mail,
        to: one.to,
        from: built.from,
        ...(built.replyTo ? { replyTo: built.replyTo } : {}),
        emailType: "results_report",
        tags: growthTags("results_report"),
        idempotencyKey: `growth:results_report:${reportId}:${periodKey}:${rcpt.id}`,
      });
      sent++;
    } catch (err) {
      failed++;
      console.warn(`[results] the ${periodKey} mail of ${reportId} was not taken for one recipient:`, err instanceof Error ? err.message : err);
    }
  }
  await db.update(resultsReportSends).set({ state: "sent", recipients: sent, failed, posts }).where(and(eq(resultsReportSends.reportId, reportId), eq(resultsReportSends.periodKey, periodKey)));
  await db.update(resultsReports).set({ lastSentAt: now }).where(eq(resultsReports.id, reportId));
  await writeAudit(db, { actor: { type: "system" }, action: "report.sent", targetType: "results_report", targetId: reportId, meta: { period: periodKey, sent, failed } });
}

export const PREVIEW_LIMIT = { perHour: 5 } as const;
const PREVIEWS = new Map<string, number[]>();

/** The next mail now, to the person asking alone: never held, never to anyone else, never a period's send. */
export async function sendPreview(db: Db, by: User, reportId: string, now = new Date()): Promise<{ error: string } | { sent: boolean; said: string }> {
  const [r] = await db.select().from(resultsReports).where(eq(resultsReports.id, reportId));
  if (!r) return { error: `There is no Results mail ${reportId}. list_results_reports names each one.` };
  if (by.kind === "agent") return { error: "A preview goes to a person's own address: an assistant has none." };
  // Five an hour a person, so a loop of calls cannot fill their own inbox.
  const recent = (PREVIEWS.get(by.id) ?? []).filter((t) => now.getTime() - t < 3_600_000);
  if (recent.length >= PREVIEW_LIMIT.perHour) return { error: "You have had five previews in the last hour: try again later." };
  const built = await building(db, r);
  if (!(await deliveryAvailable(db, built?.from))) return { sent: false, said: "Set up a working mail service in Settings, Sending before sending a preview." };
  if (!built) return { sent: false, said: REPORT_REFUSE.noSender };
  const period = periodBefore(r, r.nextAt ?? now);
  const figures = await reportFigures(db, r, period, periodBeforePeriod(r, period), now);
  const base = env().BASE_URL;
  const revenue = await mayReadRevenue(db, by);
  // Answered with the previewer's own rights: a waiting mail's reports are in it, and nobody reads another's. A preview
  // makes no CSV link.
  const riders = await mailedReports(db, r, period, now, by);
  const reports = riders.reports.filter((m) => !m.manager || revenue).map((m) => ({ ...m, csvUrl: `${base}/results/reports/${m.id}` }));
  const mail = reportMail({ company: built.company, accent: built.accent, logoUrl: built.logoUrl, name: r.name, figures, revenue, when: whenWords(r), addedBy: by.name, button: { url: `${base}/results/website`, label: REPORT_WORDS.open }, stopUrl: `${base}/results/reports/mails/${r.id}`, reports, reportNotes: riders.notes });
  await sendMail({ ...mail, headers: {}, to: by.email, from: built.from, emailType: "results_preview", tags: growthTags("results_preview"), idempotencyKey: `growth:results_report:preview:${reportId}:${by.id}:${now.getTime()}` });
  PREVIEWS.set(by.id, [...recent, now.getTime()]);
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "report.preview_sent", targetType: "results_report", targetId: reportId });
  return { sent: true, said: `The next mail went to ${by.email} alone.` };
}

/** A mail whose every recipient has stopped pauses itself and tells its maker. */
export async function pauseIfNobody(db: Db, reportId: string, now = new Date()): Promise<boolean> {
  const left = await db.select({ n: sql<number>`count(*)::int` }).from(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, reportId), isNull(resultsReportRecipients.removedAt)));
  if (Number(left[0]?.n ?? 0) > 0) return false;
  const [r] = await db.update(resultsReports).set({ state: "paused", nextAt: null, updatedAt: now }).where(and(eq(resultsReports.id, reportId), eq(resultsReports.state, "on"))).returning();
  if (!r) return false;
  if (r.createdBy) await tellPerson(db, r.createdBy, { topic: "trouble", tone: "warning", title: REPORT_WORDS.paused(r.name), body: "Add someone to send it to, then resume it.", href: `/results/reports/mails/${r.id}`, groupKey: `results_report_paused:${r.id}` });
  return true;
}
