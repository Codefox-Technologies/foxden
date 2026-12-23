import { eq } from "drizzle-orm";
import { liveSuppressions } from "@/lib/audience/suppressions";
import { companyName } from "@/lib/company/name";
import type { Db } from "@/lib/db/client";
import { contacts, formSignups, guideFiles, guideRequests, guides } from "@/lib/db/schema";
import { mailConfigured, sendMail } from "@/lib/email/transport";
import { topicNamesOf } from "@/lib/forms/forms";
import { confirmLinkFor } from "@/lib/forms/mail";
import { enqueueJob } from "@/lib/jobs/service";
import { takeFromConfirmationAllowance } from "@/lib/mail/allowance";
import { defaultSender, fromLine } from "@/lib/mail/senders";
import { growthTags } from "@/lib/mail/tags";
import { companyBrand } from "@/lib/settings/workspace";
import { downloadUrlOf, saidNo } from "./download";
import { guideMail } from "./mail";
import { downloadToken } from "./tokens";
import { fileWords, GUIDE_MAIL_PROBLEM } from "./words";

/**
 * Counted against the confirmations' own daily allowance, and never tracked. An address on the do-not-mail list for a
 * bounce, a complaint, a person's entry or Fennec's is not mailed; one that unsubscribed from topics still gets the
 * guide it asked for.
 */
export type DeliverOutcome = "sent" | "skipped" | "later" | "not_mailable" | "problem";

export async function deliverGuide(db: Db, requestId: string, job: { attempts: number; maxAttempts: number } | null = null, now: Date = new Date()): Promise<DeliverOutcome> {
  const [row] = await db
    .select({ r: guideRequests, email: contacts.email, normalized: contacts.normalizedEmail, guide: guides, file: { type: guideFiles.type, bytes: guideFiles.bytes } })
    .from(guideRequests)
    .innerJoin(contacts, eq(contacts.id, guideRequests.contactId))
    .innerJoin(guides, eq(guides.id, guideRequests.guideId))
    .innerJoin(guideFiles, eq(guideFiles.id, guides.fileId))
    .where(eq(guideRequests.id, requestId))
    .limit(1);
  if (!row || row.r.state !== "queued") return "skipped";
  const problem = async (why: string, state: "queued" | "failed" = "failed") => {
    await db.update(guideRequests).set({ state, mailProblem: why.slice(0, 300) }).where(eq(guideRequests.id, requestId));
    return "problem" as const;
  };
  const reason = (await liveSuppressions(db, [row.normalized])).get(row.normalized) ?? null;
  if (reason && reason !== "unsubscribed") {
    await db.update(guideRequests).set({ state: "not_mailable", notMailable: reason }).where(eq(guideRequests.id, requestId));
    return "not_mailable";
  }
  if (row.guide.archivedAt) return problem(GUIDE_MAIL_PROBLEM.archived);
  if (!(await mailConfigured())) return problem(GUIDE_MAIL_PROBLEM.mailOff);
  const sender = await defaultSender(db);
  if (!sender || sender.archivedAt) return problem(GUIDE_MAIL_PROBLEM.noSender);
  // A flood of requests never takes a campaign's day.
  const taken = await takeFromConfirmationAllowance(db, 1, now);
  if (taken.granted === 0) {
    await enqueueJob(db, "guides.deliver", { requestId }, { runAt: taken.resetsAt, idempotencyKey: `guides.deliver:${requestId}:later:${taken.day}` });
    return "later";
  }

  // Only when the sign-up counted this request's email as one of its own, so a guide asked for again does not mail the
  // link past the form's limits.
  const [counted] = row.r.signupId ? await db.select({ at: formSignups.lastMailedAt }).from(formSignups).where(eq(formSignups.id, row.r.signupId)).limit(1) : [];
  const confirm = row.r.signupId && counted?.at && counted.at.getTime() >= row.r.createdAt.getTime() - 1000 ? await confirmLinkFor(db, row.r.signupId, now) : null;
  const [signup] = confirm && row.r.signupId ? await db.select({ topicIds: formSignups.topicIds }).from(formSignups).where(eq(formSignups.id, row.r.signupId)).limit(1) : [];
  // The download from this email confirms the sign-up, so the line says so whenever one waits. A person who had said no
  // gets the button instead, and only it says yes. Not drawn for a sign-up that has run out or cannot be confirmed: it
  // never promises what a download cannot do.
  const [waiting] = row.r.signupId
    ? await db.select({ state: formSignups.state, topicIds: formSignups.topicIds, expiresAt: formSignups.expiresAt, notMailable: formSignups.notMailable }).from(formSignups).where(eq(formSignups.id, row.r.signupId)).limit(1)
    : [];
  const no = row.r.signupId ? await saidNo(db, row.r.signupId) : false;
  const left = waiting?.expiresAt ? waiting.expiresAt.getTime() - now.getTime() : 0;
  const joined = row.guide.newsletterAsk !== "box" && waiting?.state === "pending" && !waiting.notMailable && left > 0 && !no;
  const joinedNames = joined ? await topicNamesOf(db, waiting!.topicIds) : new Map<string, string>();
  const names = signup ? await topicNamesOf(db, signup.topicIds) : new Map<string, string>();
  const brand = await companyBrand();
  const mail = guideMail({
    company: await companyName(db),
    accent: brand?.accent ?? null,
    logoUrl: brand?.logoUrl && /^https:\/\//i.test(brand.logoUrl) ? brand.logoUrl : null,
    title: row.guide.title,
    emailLine: row.guide.emailLine,
    file: fileWords(row.file.type, row.file.bytes),
    downloadUrl: downloadUrlOf(row.r.via, downloadToken(requestId)),
    host: row.r.via.host,
    topic: confirm && signup && !joined ? { topics: signup.topicIds.map((t) => names.get(t)).filter((n): n is string => Boolean(n)), url: confirm } : null,
    joined: joined ? waiting!.topicIds.map((t) => joinedNames.get(t)).filter((n): n is string => Boolean(n)) : null,
    joinedDays: Math.ceil(left / 86_400_000),
  });
  try {
    await sendMail({
      ...mail,
      to: row.email,
      from: fromLine(sender),
      ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
      emailType: "guide_delivery",
      tags: growthTags("guide_delivery", { guide_request_id: requestId }),
      idempotencyKey: `growth:guide:${requestId}:${row.r.mailsSent + 1}`,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.warn(`[guides] delivery for ${requestId} was not taken:`, detail);
    if (!job || job.attempts >= job.maxAttempts) return problem(GUIDE_MAIL_PROBLEM.refused(detail));
    await problem(GUIDE_MAIL_PROBLEM.refused(detail), "queued");
    throw err;
  }
  await db.update(guideRequests).set({ state: "mailed", mailsSent: row.r.mailsSent + 1, lastMailedAt: now, mailProblem: null }).where(eq(guideRequests.id, requestId));
  return "sent";
}
