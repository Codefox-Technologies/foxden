import { eq, sql } from "drizzle-orm";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { contacts, formSignups, forms, topics } from "@/lib/db/schema";
import { mailConfigured, sendMail } from "@/lib/email/transport";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { takeFromConfirmationAllowance } from "@/lib/mail/allowance";
import { defaultSender, fromLine } from "@/lib/mail/senders";
import { growthTags } from "@/lib/mail/tags";
import { companyBrand } from "@/lib/settings/workspace";
import { sweepSignups } from "./signup";
import { confirmationMail } from "./confirmation-mail";
import { signupMailLines } from "./hooks";
import { confirmToken } from "./tokens";

/**
 * Counted against the confirmations' own daily allowance, never the campaigns', and never tracked: its link is the
 * confirm page itself and it carries no open image.
 */

const mayConfirm = (s: Pick<typeof formSignups.$inferSelect, "state" | "notMailable" | "expiresAt">, now: Date): s is typeof s & { expiresAt: Date } =>
  s.state === "pending" && !s.notMailable && s.expiresAt !== null && s.expiresAt.getTime() > now.getTime();

const confirmUrlOf = (signupId: string, expiresAt: Date): string => `${env().BASE_URL}/confirm/${confirmToken(signupId, expiresAt.getTime())}`;

/**
 * The same token this job mails, under the same rule: null once the sign-up is confirmed, expired or not mailable.
 * The sign-up's record already counted the mail, so reading the link changes nothing.
 */
export async function confirmLinkFor(dbx: DbOrTx, signupId: string, now: Date = new Date()): Promise<string | null> {
  const [s] = await dbx.select({ state: formSignups.state, notMailable: formSignups.notMailable, expiresAt: formSignups.expiresAt }).from(formSignups).where(eq(formSignups.id, signupId)).limit(1);
  return s && mayConfirm(s, now) ? confirmUrlOf(signupId, s.expiresAt) : null;
}

async function throughWords(db: Db, formId: string, page: string | undefined): Promise<string> {
  const [f] = await db.select({ name: forms.name }).from(forms).where(eq(forms.id, formId)).limit(1);
  const where = page === "hosted" ? "on its own page" : page === "page" ? "on one of our pages" : page === "post" ? "on our blog" : page === "pampas" ? "on one of our forms" : "on our website";
  return `the form ${f?.name ?? "on our website"}, ${where}`;
}

/**
 * No mail service or no sender: the sign-up says so (`mail_problem`) and nothing is retried. Today's allowance used
 * up: the same job again when it resets.
 */
export async function runConfirmMail(db: Db, signupId: string, now: Date = new Date()): Promise<"sent" | "skipped" | "later" | "problem"> {
  const [row] = await db
    .select({ s: formSignups, email: contacts.email })
    .from(formSignups)
    .innerJoin(contacts, eq(contacts.id, formSignups.contactId))
    .where(eq(formSignups.id, signupId))
    .limit(1);
  const proof = row?.s.state === "confirmed" && !row.s.provenAt && row.s.tokenDigest !== null;
  if (!row || (row.s.state !== "pending" && !proof) || row.s.notMailable || !row.s.expiresAt || row.s.expiresAt.getTime() <= now.getTime()) return "skipped";
  const expiresAt = row.s.expiresAt;
  const problem = async (why: string) => {
    await db.update(formSignups).set({ mailProblem: why }).where(eq(formSignups.id, signupId));
    return "problem" as const;
  };
  if (!(await mailConfigured())) return problem("mail_off");
  const sender = await defaultSender(db);
  if (!sender || sender.archivedAt) return problem("no_sender");
  // Their own allowance: a flood of sign-ups never takes a campaign's day.
  const taken = await takeFromConfirmationAllowance(db, 1, now);
  if (taken.granted === 0) {
    await enqueueJob(db, "forms.confirm_mail", { signupId }, { runAt: taken.resetsAt, idempotencyKey: `forms.confirm_mail:${signupId}:later:${taken.day}:${row.s.mailsSent}` });
    return "later";
  }
  const names = (await db.select({ id: topics.id, name: topics.name }).from(topics).where(sql`${topics.id} IN ${row.s.topicIds}`)).sort((a, b) => row.s.topicIds.indexOf(a.id) - row.s.topicIds.indexOf(b.id)).map((t) => t.name);
  const brand = await companyBrand();
  const mail = confirmationMail({
    company: await companyName(db),
    accent: brand?.accent ?? null,
    logoUrl: brand?.logoUrl && /^https:\/\//i.test(brand.logoUrl) ? brand.logoUrl : null,
    topics: names,
    email: row.email,
    url: confirmUrlOf(signupId, expiresAt),
    extra: await signupMailLines(db, signupId),
    ...(proof ? { proof: { fills: row.s.fillWaits, madeAt: row.s.createdAt, through: await throughWords(db, row.s.formId, row.s.evidence.page) } } : {}),
  });
  try {
    await sendMail({
      ...mail,
      to: row.email,
      from: fromLine(sender),
      ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
      emailType: "form_confirm",
      tags: growthTags("form_confirm", { form_signup_id: signupId }),
      idempotencyKey: `growth:confirm:${signupId}:${row.s.mailsSent}`,
    });
  } catch (err) {
    console.warn(`[forms] confirmation for ${signupId} was not taken:`, err instanceof Error ? err.message : err);
    return problem("refused");
  }
  await db.update(formSignups).set({ mailProblem: null }).where(eq(formSignups.id, signupId));
  return "sent";
}

export const SIGNUP_SWEEP_MS = 60 * 60 * 1000;

export async function enqueueSignupSweepOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "forms.sweep", "forms.sweep:boot");
}

export async function runSignupSweep(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "forms.sweep", jobId, new Date(now.getTime() + SIGNUP_SWEEP_MS));
  return sweepSignups(db, now);
}
