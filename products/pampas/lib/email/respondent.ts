import { and, eq, sql as dsql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { instanceSettings, outboundEmailCounters } from "@/lib/db/schema";
import { DAY_MS, DRAFT_FILE_TTL_MS } from "@/lib/retention/sweep";
import { mailConfigured, sendMail } from "./transport";
import { escapeHtml, headerLine, pampasEmailBrand, PAMPAS_BYLINE } from "./templates";
import { composeEmail, type ComposeInput } from "@codefox/shared/email/compose.ts";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";

/**
 * sendRespondentEmail() is the single door: it enforces the instance's daily send ceiling. The resume template never
 * carries respondent content, and an OTP code never appears in a subject.
 */

type RespondentEmailType = "invite" | "reminder" | "otp" | "resume" | "auto_reply";

interface Rendered {
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

/** The form's name as the heading, in the organisation's look; both parts from the same blocks. */
function mail(orgName: string, formName: string, rest: Omit<ComposeInput, "brand" | "title" | "byline">): { html: string; text: string } {
  return composeEmail({ brand: pampasEmailBrand(orgName), title: formName, byline: PAMPAS_BYLINE, ...rest });
}

export function renderInviteEmail(a: { formName: string; orgName: string; link: string }): Rendered {
  const subject = headerLine(`[${a.formName}] You're invited to respond`);
  const line = `${a.orgName} has invited you to fill in "${a.formName}".`;
  return { subject, ...mail(a.orgName, a.formName, { body: [line], action: { url: a.link, label: "Open the form" } }) };
}

/** The stop page asks for a press, so the `List-Unsubscribe` header makes no one-click promise. */
export function renderReminderEmail(a: { formName: string; orgName: string; link: string; stopUrl: string }): Rendered {
  const subject = headerLine(`[${a.formName}] A reminder to respond`);
  const line = `A reminder from ${a.orgName}: "${a.formName}" is still waiting for your response.`;
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: [line],
      action: { url: a.link, label: "Open the form" },
      footer: [{ label: "Stop these reminders", url: a.stopUrl }],
    }),
    headers: unsubscribeHeaders(a.stopUrl),
  };
}

export function renderOtpEmail(a: { formName: string; orgName: string; code: string }): Rendered {
  const subject = headerLine(`[${a.formName}] Your verification code`); // the code itself NEVER rides in a header
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: ["Your verification code:", { code: a.code }, "It expires in 10 minutes. If you didn't request this, ignore it."],
    }),
  };
}

/** No answers. Files go sooner than the draft (DRAFT_FILE_TTL_MS), so a form that takes them says so. */
export function renderResumeEmail(a: { formName: string; resumeUrl: string; orgName: string; expiresInDays?: number; takesFiles?: boolean }): Rendered {
  const subject = headerLine(`[${a.formName}] Continue your response`);
  const days = a.expiresInDays ?? 30;
  const fileDays = DRAFT_FILE_TTL_MS / DAY_MS;
  const body = [
    `Pick up "${a.formName}" where you left off.`,
    `The link works until the response has gone ${days} ${days === 1 ? "day" : "days"} without a change. After that the saved answers are deleted.`,
    ...(a.takesFiles && days > fileDays ? [`Files and signatures are kept for ${fileDays} days without a change, then deleted: after that, add them again.`] : []),
  ];
  return {
    subject,
    ...composeEmail({ brand: pampasEmailBrand(a.orgName), title: a.formName, body, action: { url: a.resumeUrl, label: "Continue your response" } }),
  };
}

/** No anchor tag anywhere in this html, so nothing a respondent typed becomes clickable. */
export function renderAutoReplyEmail(a: { formName: string; orgName: string; answers?: Array<{ label: string; text: string }>; rightsUrl?: string; testMode?: boolean }): Rendered {
  // A test-mode response still gets its reply (the preview proves it), marked so nobody takes it for a real one.
  const subject = headerLine(`${a.testMode ? "[Test] " : ""}[${a.formName}] We received your response`);
  const line = `Thank you. ${a.orgName} has received your response to "${a.formName}".`;
  const quoted = a.answers?.length ? a.answers.map((x) => `> ${x.label}: ${x.text}`).join("\n") : undefined;
  const brand = pampasEmailBrand(a.orgName);
  return {
    subject,
    ...mail(a.orgName, a.formName, {
      body: [
        line,
        ...(quoted ? [{ html: `<p style="font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;margin:0 0 12px;color:${brand.muted}">${escapeHtml(quoted)}</p>`, text: quoted }] : []),
        ...(a.rightsUrl ? [`Manage your response: ${a.rightsUrl}`] : []),
      ],
    }),
  };
}

/**
 * The first refusal of a day writes one system.email_ceiling audit, which the owner digest reads. With no mail
 * service it answers `mail_off` before counting anything.
 */
export async function sendRespondentEmail(
  msg: { to: string; emailType: RespondentEmailType; subject: string; html: string; text: string; headers?: Record<string, string> },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "email_limited" | "mail_off" }> {
  if (!mailConfigured()) return { ok: false, code: "mail_off" };
  const [settings] = await db
    .select({ ceiling: instanceSettings.emailDailyCeiling })
    .from(instanceSettings)
    .limit(1);
  const ceiling = settings?.ceiling ?? 2000;

  const day = now.toISOString().slice(0, 10);
  const [counter] = await db
    .insert(outboundEmailCounters)
    .values({ day, count: 1 })
    .onConflictDoUpdate({
      target: outboundEmailCounters.day,
      set: { count: dsql`${outboundEmailCounters.count} + 1` },
    })
    .returning({ count: outboundEmailCounters.count, ceilingNotified: outboundEmailCounters.ceilingNotified });

  if (counter.count > ceiling) {
    if (!counter.ceilingNotified) {
      // Guarded flip so racing refusals produce exactly one audit per day.
      const flipped = await db
        .update(outboundEmailCounters)
        .set({ ceilingNotified: true })
        .where(and(eq(outboundEmailCounters.day, day), eq(outboundEmailCounters.ceilingNotified, false)))
        .returning({ day: outboundEmailCounters.day });
      if (flipped.length > 0) {
        await writeAudit(db, { actor: { type: "system" }, action: "system.email_ceiling", meta: { ceiling } });
      }
    }
    return { ok: false, code: "email_limited" };
  }

  await sendMail(msg);
  return { ok: true };
}
